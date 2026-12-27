import { Router, Response } from 'express';
import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import sharp from 'sharp';
import { uploadToR2 } from '../utils/r2';

const router = Router();

// FSC_AUTH_API puede venir con o sin el sufijo /api (según el .env de cada app).
// Normalizamos para que este helper funcione en los dos casos (bug real: el doble /api
// hacía POST a /fscauth/api/api/assets/register → 404 HTML, y el error se tragaba).
const FSCAUTH_BASE = (process.env.FSC_AUTH_API || 'http://localhost:3027/fscauth/api')
  .replace(/\/+$/, '')
  .replace(/\/api$/, '');
const FSCAUTH_URL = `${FSCAUTH_BASE}/api`;

function getSubfolder(req: any): string {
  const referer = req.headers.referer || '';
  if (referer.includes('profile')) return 'profiles';
  if (referer.includes('recurso')) return 'recursos';
  if (referer.includes('evento')) return 'eventos';
  if (referer.includes('create') || referer.includes('post') || referer.includes('obras') || referer.includes('concurso')) return 'posts';
  return 'general';
}

// Usar memoryStorage para guardar en R2 en lugar de disco local
const storage = multer.memoryStorage();

const upload = multer({ 
  storage: storage, 
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

// ── SVG (logos vectoriales) ────────────────────────────────────────────────
// Un SVG no pasa por sharp: si se rasterizara perdería la condición de vector.
// Se guarda tal cual pero saneado: fuera scripts, atributos on*, foreignObject y
// URLs ejecutables (el archivo después se sirve desde el dominio público de R2).
const MAX_SVG_BYTES = 2 * 1024 * 1024;

function esSvg(file: Express.Multer.File): boolean {
  const mime = (file.mimetype || '').toLowerCase();
  const name = (file.originalname || '').toLowerCase();
  return mime === 'image/svg+xml' || name.endsWith('.svg');
}

function sanearSvg(texto: string): string | null {
  let s = texto.replace(/^\uFEFF/, '');
  if (!/<svg[\s>]/i.test(s)) return null;
  s = s.replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  s = s.replace(/<!ENTITY[\s\S]*?>/gi, '');
  s = s.replace(/<\?xml-stylesheet[\s\S]*?\?>/gi, '');
  s = s.replace(/<script[\s\S]*?<\/script\s*>/gi, '');
  s = s.replace(/<script\b[^>]*\/?>/gi, '');
  s = s.replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '');
  s = s.replace(/<foreignObject\b[^>]*\/>/gi, '');
  s = s.replace(/<(iframe|embed|object)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, '');
  // atributos de evento (onload=, onclick=, ...)
  s = s.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // href con esquemas ejecutables / embebidos
  s = s.replace(/\b(xlink:href|href)\s*=\s*(["'])\s*(javascript|vbscript|data):[\s\S]*?\2/gi, '$1="#"');
  s = s.replace(/@import[^;]+;/gi, '');
  return s;
}

async function registrarAssetFscauth(req: AuthRequest, datos: {
  publicId: string;
  url: string;
  originalName: string;
  mimetype: string;
  size: number;
}) {
  try {
    const authHeader = req.headers.authorization;
    const internalKey = process.env.FSC_INTERNAL_KEY || process.env.JWT_SECRET || '';
    const registerRes = await fetch(`${FSCAUTH_URL}/assets/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fsc-internal': internalKey,
        ...(authHeader ? { Authorization: authHeader } : {})
      },
      body: JSON.stringify({
        application: 'artedigitaldata',
        publicId: datos.publicId,
        url: datos.url,
        originalName: datos.originalName,
        mimetype: datos.mimetype,
        size: datos.size,
        username: req.user && (req.user as any).username
      })
    });
    if (!registerRes.ok) {
      const body = await registerRes.text();
      console.warn(`[UPLOAD] FSCAUTH register HTTP ${registerRes.status} en ${FSCAUTH_URL}/assets/register: ${body.slice(0, 160)}`);
    } else {
      const registerData: any = await registerRes.json();
      console.log(`[UPLOAD] Asset registrado en FSCAUTH: ${registerData.success ? 'OK' : 'FAILED'} (${datos.publicId})`);
    }
  } catch (regErr) {
    console.warn('[UPLOAD] Error registrando en FSCAUTH (no crítico):', regErr);
  }
}

router.post('/', authMiddleware, upload.single('file'), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se envió ningún archivo' });

    // Determinar la subcarpeta
    const subfolder = getSubfolder(req);

    if (esSvg(req.file)) {
      if (req.file.size > MAX_SVG_BYTES) {
        return res.status(400).json({ error: 'El SVG es demasiado grande. Máximo 2MB.' });
      }
      const limpio = sanearSvg(req.file.buffer.toString('utf8'));
      if (!limpio) {
        return res.status(400).json({ error: 'El archivo no es un SVG válido.' });
      }

      const filename = `${uuidv4()}.svg`;
      const result = await uploadToR2(
        Buffer.from(limpio, 'utf8'),
        filename,
        'image/svg+xml',
        'artedigitaldata',
        subfolder
      );

      await registrarAssetFscauth(req, {
        publicId: result.id,
        url: result.url,
        originalName: req.file.originalname,
        mimetype: 'image/svg+xml',
        size: Buffer.byteLength(limpio, 'utf8')
      });

      return res.json({ url: result.url, public_id: result.id });
    }

    const { rotate, crop } = req.body;
    let image = sharp(req.file.buffer);

    if (rotate) {
      const angle = parseInt(rotate, 10);
      if (!isNaN(angle)) {
        image = image.rotate(angle);
      }
    }

    if (crop) {
      try {
        const cropOptions = JSON.parse(crop);
        if (cropOptions.left !== undefined && cropOptions.top !== undefined && cropOptions.width !== undefined && cropOptions.height !== undefined) {
          image = image.extract({ 
            left: parseInt(cropOptions.left, 10), 
            top: parseInt(cropOptions.top, 10), 
            width: parseInt(cropOptions.width, 10), 
            height: parseInt(cropOptions.height, 10) 
          });
        }
      } catch (e) {
        console.warn('Invalid crop JSON:', e);
      }
    }

    // Procesar la imagen con sharp
    const processedBuffer = await image.toBuffer();
    
    const ext = path.extname(req.file.originalname) || '.jpg';
    const filename = `${uuidv4()}${ext}`;

    // Subir a R2
    const result = await uploadToR2(
      processedBuffer,
      filename,
      req.file.mimetype || 'image/jpeg',
      'artedigitaldata',
      subfolder
    );

    // Registrar imagen en FSCAUTH para el panel central
    await registrarAssetFscauth(req, {
      publicId: result.id,
      url: result.url,
      originalName: req.file.originalname,
      mimetype: req.file.mimetype,
      size: processedBuffer.length
    });

    return res.json({ url: result.url, public_id: result.id });
  } catch (err: any) {
    console.error('[Upload Error]', err);
    return res.status(500).json({ error: 'Error interno en el servidor de carga: ' + err.message });
  }
});

// Middleware para capturar errores de Multer
router.use((err: any, req: any, res: any, next: any) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'La imagen es demasiado grande. Máximo 10MB.' });
    }
    return res.status(400).json({ error: 'Error de Multer: ' + err.message });
  }
  if (err) {
    return res.status(400).json({ error: err.message });
  }
  next();
});

export default router;

import { Router, Request, Response } from 'express';
import Post from '../models/Post';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { hydrate, hydrateComments, hydrateLikes } from '../utils/userHydration';
import Notification from '../models/Notification';
import User from '../models/User';
import { notifyUser } from '../../server';
import { normalizeCocreadores } from '../utils/cocreadores';
import { CONCURSO_ACTUAL, estadoConcurso } from '../config/concurso';

const router = Router();

// Fondo animado por obra: nombre de la composición del JP Shader Editor que el
// autor elige como fondo de la página de su obra. '' = fondo del sitio.
// El valor viaja tal cual al atributo data-comp del include, así que sólo se
// acepta un nombre de composición válido ([A-Za-z0-9._-], hasta 120 chars):
// cualquier otra cosa (incluido un intento de inyectar atributos) queda ''.
function normalizarFondoShader(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9._-]{1,120}$/.test(raw) ? raw : '';
}

router.get('/', async (req: Request, res: Response) => {
  try {
    const filter: any = { isContest: { $ne: true }, visibility: 'public' };
    if (req.query.source === 'ia') filter.source = 'ia';
    else if (req.query.source === 'human') filter.source = 'human';
    const posts = await Post.find(filter).sort({ createdAt: -1 });
    const hydratedPosts = await hydrate(posts);
    const withCocreadores = await hydrate(hydratedPosts, 'cocreadores');
    return res.json(withCocreadores);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /mis-obras: devuelve todas las obras publicadas por el usuario logueado
router.get('/mis-obras', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const user = await User.findById(req.user!.id);
    let allUserIds: any[] = [req.user!.id];
    if (user && user.username) {
      const escaped = user.username.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = await User.find({
        $or: [
          { username: new RegExp(`^${escaped}$`, 'i') },
          { _id: user._id }
        ]
      }).select('_id');
      allUserIds = matches.map(m => m._id);
    }
    const posts = await Post.find({ author: { $in: allUserIds } }).sort({ createdAt: -1 });
    const hydratedPosts = await hydrate(posts);
    const withCocreadores = await hydrate(hydratedPosts, 'cocreadores');
    return res.json(withCocreadores);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });
    
    let hydrated = await hydrate([post]);
    hydrated = await hydrate(hydrated, 'cocreadores');
    let final = await hydrateComments(hydrated[0]);
    final = await hydrateLikes(final);
    return res.json(final);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/:id/likes', async (req: Request, res: Response) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });
    const postWithLikes = await hydrateLikes(post);
    return res.json({ likes: postWithLikes.likesUsers || [] });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { title, description, imageUrl, youtube_video, tags, isContest, contestMonth, visibility, fondoShader } = req.body;

    // El concurso tiene ventana de fechas real (src/config/concurso.ts):
    // fuera de rango no se aceptan obras, y la edición la manda el servidor
    // (el front no puede inventarse un contestMonth).
    if (isContest) {
      const { abierto, estado, fechasLabel } = estadoConcurso();
      if (!abierto) {
        return res.status(403).json({
          error:
            estado === 'proximo'
              ? `El concurso todavía no arrancó. Abre el ${fechasLabel}.`
              : `El concurso cerró el ${fechasLabel}. ¡Gracias por participar!`,
          estado,
        });
      }
    }

    const post = await Post.create({
      author: req.user!.id,
      cocreadores: normalizeCocreadores(req.body.cocreadores, req.user!.id),
      title,
      description,
      imageUrl,
      youtube_video: youtube_video || '',
      tags: tags || [],
      isContest: isContest || false,
      contestMonth: isContest ? CONCURSO_ACTUAL.edicion : contestMonth || '',
      visibility: visibility || 'public',
      fondoShader: normalizarFondoShader(fondoShader),
    });
    const [populated] = await hydrate([post]);
    return res.status(201).json(populated);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /contest/config — edición vigente del concurso (tema, fechas, estado).
// Va ANTES de /:id para que nunca lo capture el router de posts por id.
router.get('/contest/config', (_req: Request, res: Response) => {
  return res.json(estadoConcurso());
});

// GET /contest/months — devuelve todos los meses con concursos
router.get('/contest/months', async (_req: Request, res: Response) => {
  try {
    const months = await Post.distinct('contestMonth', { isContest: true, contestMonth: { $ne: '' } });
    const sorted = months.sort().reverse(); // más reciente primero
    // La edición vigente aparece SIEMPRE, aunque todavía no tenga obras.
    if (!sorted.includes(CONCURSO_ACTUAL.edicion)) sorted.unshift(CONCURSO_ACTUAL.edicion);
    return res.json(sorted);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/contest/:month', async (req: Request, res: Response) => {
  try {
    const posts = await Post.find({ 
      isContest: true, 
      contestMonth: req.params.month 
    }).sort({ createdAt: -1 });
    const hydratedPosts = await hydrate(posts);
    const withCocreadores = await hydrate(hydratedPosts, 'cocreadores');
    return res.json(withCocreadores);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/user/:userId', async (req: Request, res: Response) => {
  try {
    const posts = await Post.find({ author: req.params.userId }).sort({ createdAt: -1 });
    const hydratedPosts = await hydrate(posts);
    const withCocreadores = await hydrate(hydratedPosts, 'cocreadores');
    return res.json(withCocreadores);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/:id/like', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });

    const userId = req.user!.id;
    const idx = post.likes.findIndex((id: any) => id.toString() === userId);
    let isAdding = false;
    if (idx === -1) {
      post.likes.push(userId as any);
      isAdding = true;
    } else {
      post.likes.splice(idx, 1);
    }
    await post.save();

    if (isAdding && post.author.toString() !== userId) {
      const actor = await User.findById(userId).select('username displayName avatar');
      Notification.create({
        recipient: post.author,
        type: 'like_post',
        actor: userId,
        actorName: actor?.displayName || actor?.username || '',
        actorAvatar: actor?.avatar || '',
        resourceId: post._id.toString(),
        resourceTitle: post.title,
        resourceType: 'post',
        message: `${actor?.displayName || actor?.username || 'Alguien'} le dio like a tu obra "${post.title}"`,
      }).then(notif => {
        notifyUser(post.author.toString(), 'newNotification', notif);
      }).catch(() => {});
    }

    let hydrated = await hydrate([post]);
    let final = await hydrateLikes(hydrated[0]);
    return res.json(final);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/:id/comment', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { text } = req.body;
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });

    post.comments.push({ user: req.user!.id as any, text, createdAt: new Date() });
    await post.save();

    if (post.author.toString() !== req.user!.id) {
      const actor = await User.findById(req.user!.id).select('username displayName avatar');
      Notification.create({
        recipient: post.author,
        type: 'comment_post',
        actor: req.user!.id as any,
        actorName: actor?.displayName || actor?.username || '',
        actorAvatar: actor?.avatar || '',
        resourceId: post._id.toString(),
        resourceTitle: post.title,
        resourceType: 'post',
        message: `${actor?.displayName || actor?.username || 'Alguien'} comentó tu obra "${post.title}"`,
      }).then(notif => {
        notifyUser(post.author.toString(), 'newNotification', notif);
      }).catch(() => {});
    }
    
    const final = await hydrateComments(post);
    return res.json(final);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch('/:id', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { title, description, tags, imageUrl, youtube_video, visibility, fondoShader } = req.body;
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });

    if (post.author.toString() !== req.user!.id && req.user!.role !== 'ADMINISTRADOR' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'No autorizado' });
    }

    if (title) post.title = title;
    if (description !== undefined) post.description = description;
    if (tags !== undefined) post.tags = tags;
    if (imageUrl !== undefined) post.imageUrl = imageUrl;
    if (youtube_video !== undefined) post.youtube_video = youtube_video;
    if (visibility !== undefined) post.visibility = visibility;
    if (fondoShader !== undefined) post.fondoShader = normalizarFondoShader(fondoShader);
    if (req.body.cocreadores !== undefined) post.cocreadores = normalizeCocreadores(req.body.cocreadores, post.author) as any;

    await post.save();
    return res.json(post);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });
    if (post.author.toString() !== req.user!.id && req.user!.role !== 'ADMINISTRADOR' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'No autorizado' });
    }
    await post.deleteOne();
    return res.json({ message: 'Post eliminado' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/:id/comment/:commentId', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post no encontrado' });
    
    const comment = (post.comments as any).id(req.params.commentId);
    if (!comment) return res.status(404).json({ error: 'Comentario no encontrado' });

    if (comment.user.toString() !== req.user!.id && req.user!.role !== 'ADMINISTRADOR' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'No autorizado' });
    }

    (post.comments as any).pull(req.params.commentId);
    await post.save();
    
    const final = await hydrateComments(post);
    return res.json(final);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;

// Edición vigente del CONCURSO MENSUAL de Arte Digital Data.
//
// Fuente ÚNICA de verdad de las fechas: el backend las expone en
// GET /api/posts/contest/config y public/concurso.html las consume para
// mostrar el estado / la cuenta regresiva y para bloquear el formulario.
// El POST /api/posts valida la ventana cuando isContest = true.
//
// Para la próxima edición alcanza con cambiar este objeto (edicion, tema,
// consigna, premio, desde y hasta).

export type EstadoConcurso = 'proximo' | 'abierto' | 'cerrado';

export interface ConcursoEdicion {
  /** Clave que se guarda en Post.contestMonth (formato YYYY-MM). */
  edicion: string;
  tema: string;
  titulo: string;
  consigna: string;
  premio: string;
  /** ISO en UTC. */
  desde: string;
  /** ISO en UTC. */
  hasta: string;
  zona: string;
  fechasLabel: string;
}

// 27/12/2026 00:00 y 27/01/2027 23:59:59 en hora de Argentina (UTC-3).
export const CONCURSO_ACTUAL: ConcursoEdicion = {
  edicion: '2026-12',
  tema: 'Logo',
  titulo: 'Concurso Mensual del Logo',
  consigna:
    'Diseñá el logo de Arte Digital Data: isotipo, logotipo o ambos. Vale todo lo digital ' +
    '(vector, 3D, IA, pixel, glitch, animación en still). El logo ganador reemplaza al de la ' +
    'plataforma durante el mes siguiente, en la home y en las redes.',
  premio:
    'Tu logo como logo oficial de Arte Digital Data durante el mes siguiente + insignia ' +
    'exclusiva en el perfil + la obra destacada en la home.',
  desde: '2026-12-27T03:00:00.000Z',
  hasta: '2027-01-28T02:59:59.999Z',
  zona: 'hora de Argentina (UTC-3)',
  fechasLabel: '27 de diciembre de 2026 al 27 de enero de 2027',
};

export function estadoConcurso(now: Date = new Date()) {
  const desde = new Date(CONCURSO_ACTUAL.desde);
  const hasta = new Date(CONCURSO_ACTUAL.hasta);
  const estado: EstadoConcurso =
    now.getTime() < desde.getTime() ? 'proximo' : now.getTime() > hasta.getTime() ? 'cerrado' : 'abierto';
  return {
    ...CONCURSO_ACTUAL,
    estado,
    abierto: estado === 'abierto',
    desdeMs: desde.getTime(),
    hastaMs: hasta.getTime(),
    msRestantes: Math.max(0, hasta.getTime() - now.getTime()),
    ahora: now.toISOString(),
  };
}

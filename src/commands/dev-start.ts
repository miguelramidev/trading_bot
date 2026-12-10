// Arranque del modo papel con la base (TB-38): foto y hash de la configuración que decide, apertura o retoma de la corrida con su turno
// (`--new-run`, `--take-over` con confirmación en la terminal) y espera con reintentos cuando la base no responde.
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import type { PaperConfig } from '../config/paper.js';
import { classifyDbError } from '../db/client.js';
import { PaperStartError, startPaperRun, type StartedPaperRun } from '../tracking/lease.js';
import { buildPaperRun, nextFullHour } from '../tracking/paper-runner.js';
import type { PaperRun } from '../tracking/replay.js';
import type { LeaseRequest, OpenRunPeek, Store } from '../tracking/store.js';
import type { DevArgs } from './dev-args.js';

/** Logger mínimo. */
export interface StartLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

/** JSON con las claves ordenadas en todos los niveles: el mismo contenido da siempre el mismo texto. */
export function canonicalJson(value: unknown): string {
  const sorted = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sorted);
    if (typeof node === 'object' && node !== null) {
      return Object.fromEntries(Object.entries(node).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, sorted(item)]));
    }
    return node;
  };
  return JSON.stringify(sorted(value));
}

/**
 * Foto de lo que decide el resultado de la corrida: pares, estrategias, parámetros de DCA, grid y riesgo, costos, capital, régimen y
 * tendencia, y los parámetros del papel que cambian lo que se registra (`capitalMode`, `lateAfterMs`). Sin el inicio de la corrida, sin
 * logs ni tiempos de red. Ya pasada por JSON, así que es igual a lo que guarda y devuelve la base.
 */
export function paperConfigSnapshot(run: PaperRun, paper: PaperConfig): unknown {
  // `startedAt: undefined` lo saca del JSON.
  return JSON.parse(canonicalJson({ ...run, startedAt: undefined, paper: { capitalMode: paper.capitalMode, lateAfterMs: paper.lateAfterMs } })) as unknown;
}

/** Hash (sha256 en hex) del JSON canónico de la foto. */
export function configHashOf(snapshot: unknown): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

/** Entrada y salida de la pregunta de `--take-over`. */
export interface ConfirmIo {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream;
}

const asuncionTime = (date: Date) =>
  new Intl.DateTimeFormat('es-PY', { timeZone: 'America/Asuncion', dateStyle: 'short', timeStyle: 'short' }).format(date);

/**
 * Pregunta en la terminal si se toma el turno. Solo `s` o `si` confirman; cualquier otra cosa (o Enter) es que no.
 * @throws Error si la entrada no es una terminal (no se puede confirmar) o si se corta con Ctrl+C.
 */
export async function confirmTakeOver(host: string, until: Date, io: ConfirmIo): Promise<boolean> {
  if (io.input.isTTY !== true) {
    throw new Error('--take-over necesita confirmación y la entrada no es una terminal; corré `pnpm dev --take-over` desde una terminal interactiva.');
  }
  const rl = createInterface({ input: io.input, output: io.output });
  // Ctrl+C en la pregunta: con este listener readline no manda SIGINT al proceso; se rechaza la pregunta y el arranque termina en 1.
  const interrupted = new Promise<never>((_, reject) => {
    rl.once('SIGINT', () => reject(new Error('Cancelado: no se tomó el turno.')));
  });
  try {
    const question = rl.question(`La máquina ${host} tiene el turno hasta ${asuncionTime(until)} (America/Asuncion). ¿Tomarlo igual? (s/N) `);
    const answer = await Promise.race([question, interrupted]);
    return ['s', 'si', 'sí'].includes(answer.trim().toLowerCase());
  } finally {
    rl.close();
  }
}

/** Dependencias de la espera con reintentos (el reloj y el sueño se reemplazan en los tests). */
export interface RetryDeps {
  logger: StartLogger;
  config: Pick<PaperConfig, 'dbStartRetries' | 'dbStartBaseDelayMs' | 'dbStartMaxDelayMs'>;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Repite `action` mientras la base no responda (cortes de conexión), con espera creciente (se duplica hasta un tope) y un log por intento.
 * Cualquier otro error (cuota, credenciales, `PaperStartError`) se propaga sin reintentar. Pasado el tope, tira el último error.
 */
export async function withDbWait<T>(action: () => Promise<T>, { logger, config, sleep }: RetryDeps): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (classifyDbError(error) !== 'connection' || attempt > config.dbStartRetries) throw error;
      const delayMs = Math.min(config.dbStartBaseDelayMs * 2 ** (attempt - 1), config.dbStartMaxDelayMs);
      logger.warn({ attempt, maxAttempts: config.dbStartRetries, retryInMs: delayMs }, 'paper_waiting_db');
      await sleep(delayMs);
    }
  }
}

/** Dependencias de `openPaperRun`. */
export interface OpenRunDeps extends RetryDeps {
  store: Pick<Store, 'openOrResumeRun' | 'acquireLease' | 'loadRecorded' | 'releaseLease' | 'peekOpenRun' | 'closeRun'>;
  lease: LeaseRequest;
  symbols: readonly string[];
  paper: PaperConfig;
  now: () => number;
  confirm: (host: string, until: Date) => Promise<boolean>;
}

/** Corrida lista para evaluar: la que devuelve el registro y su `PaperRun` (con el `startedAt` original si se retomó). */
export interface OpenedPaperRun {
  started: StartedPaperRun;
  run: PaperRun;
}

function heldMessage(host: string, until: Date): string {
  return `La máquina ${host} tiene el turno hasta ${until.toISOString()} (UTC). Detené ese bot o esperá a que venza; con --take-over se toma a la fuerza.`;
}

/**
 * Abre o retoma la corrida de papel con su turno. Con `takeOver`, si otra máquina tiene el turno vivo, pregunta antes de tomarlo; con
 * `newRun`, cierra la corrida abierta y abre otra (si otra máquina la tiene viva, hace falta `takeOver` y confirmarlo, porque la deja sin corrida).
 * Espera a la base con reintentos y no arranca sin turno.
 * @throws PaperStartError (`lease_held`, `config_changed`) o Error si se cancela la confirmación o la base no responde pasado el tope.
 */
export async function openPaperRun(args: DevArgs, deps: OpenRunDeps): Promise<OpenedPaperRun> {
  const { store, lease, symbols, paper, now, confirm } = deps;
  const provisional = buildPaperRun(nextFullHour(now()), symbols);
  const config = paperConfigSnapshot(provisional, paper);
  const configHash = configHashOf(config);
  const base = { lease, configHash, config, startedAt: provisional.startedAt };

  const takeTurn = async (host: string, until: Date): Promise<void> => {
    if (!args.takeOver) throw new PaperStartError('lease_held', heldMessage(host, until));
    if (!(await confirm(host, until))) throw new Error('Cancelado: no se tomó el turno.');
  };
  /** `true` si la corrida abierta tiene el turno vivo de otra máquina (según el reloj de Postgres, no el local). */
  const heldByOther = ({ run, leaseAlive }: OpenRunPeek): boolean => leaseAlive && run.leaseHolder !== null && run.leaseHolder !== lease.holder;
  const closeOpen = async (): Promise<void> => {
    const open = await store.peekOpenRun();
    if (open === undefined) return; // no hay abierta: `startPaperRun` crea la nueva
    if (heldByOther(open) && open.run.leaseUntil !== null) await takeTurn(open.run.leaseHost ?? 'desconocida', open.run.leaseUntil);
    await store.closeRun(open.run.id, new Date(now()));
  };
  // Solo mira: tomar el turno es cosa de `startPaperRun`, después de comprobar la configuración (si no, un `config_changed` lo dejaría colgado).
  const peekTurn = async (): Promise<void> => {
    const open = await store.peekOpenRun();
    if (open === undefined || open.run.configHash !== configHash || !heldByOther(open) || open.run.leaseUntil === null) return;
    await takeTurn(open.run.leaseHost ?? 'desconocida', open.run.leaseUntil);
  };

  if (args.newRun) await withDbWait(closeOpen, deps);
  else if (args.takeOver) await withDbWait(peekTurn, deps);
  const started = await withDbWait(() => startPaperRun(store, { ...base, takeOver: args.takeOver }), deps);
  // El inicio es el de la base: el original si se retomó, el nuevo si se creó.
  return { started, run: buildPaperRun(started.run.startedAt.getTime(), symbols) };
}

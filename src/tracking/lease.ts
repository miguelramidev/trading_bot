// Arranque de la corrida de papel con turno (TB-38, docs/design/TB-35-modo-papel.md sección 5): abre o retoma la corrida y toma el turno
// (una sola máquina escribe a la vez). Falla con un error claro si otra máquina lo tiene vivo o si la configuración cambió.
import type { LeaseRequest, RecordedRun, RunRow, Store } from './store.js';

/** Por qué no se pudo arrancar la corrida. */
export type PaperStartErrorCode = 'lease_held' | 'config_changed';

/** Error de arranque con un mensaje pensado para leerse en la terminal. */
export class PaperStartError extends Error {
  constructor(
    readonly code: PaperStartErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PaperStartError';
  }
}

/** Qué hace falta de `Store` para arrancar. */
export type StartStore = Pick<Store, 'openOrResumeRun' | 'acquireLease' | 'loadRecorded' | 'releaseLease'>;

/** Datos del arranque. */
export interface StartPaperRunInput {
  lease: LeaseRequest;
  /** Toma el turno aunque otra máquina lo tenga vivo (`--take-over`, llega en la parte 3). */
  takeOver: boolean;
  configHash: string;
  /** Foto de la configuración que decide (se guarda en `runs.config` y se compara al retomar). */
  config: unknown;
  /** Inicio de la corrida si hay que crear una (ms UTC, hora en punto). */
  startedAt: number;
}

/** Corrida lista para evaluar, con su turno tomado. */
export interface StartedPaperRun {
  run: RunRow;
  /** `true` si se retomó una corrida abierta; `false` si se creó una nueva. */
  resumed: boolean;
  recorded: RecordedRun;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rutas (`costs.takerFee`) de los valores que difieren entre dos fotos de configuración, en orden. Vacío si son iguales. */
export function changedConfigPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((key) => changedConfigPaths(before[key], after[key], prefix === '' ? key : `${prefix}.${key}`));
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix === '' ? '(raíz)' : prefix];
}

/**
 * Abre o retoma la corrida de papel y toma el turno. Una corrida nueva nace con el turno en el mismo insert; una abierta se retoma
 * pidiendo el turno (`takeOver` lo toma a la fuerza). Después carga lo ya registrado.
 * @throws PaperStartError `config_changed` (dice qué parámetros cambiaron) o `lease_held` (dice qué host lo tiene y hasta cuándo).
 */
export async function startPaperRun(store: StartStore, input: StartPaperRunInput): Promise<StartedPaperRun> {
  const open = () =>
    store.openOrResumeRun({
      mode: 'paper',
      configHash: input.configHash,
      config: input.config,
      startedAt: new Date(input.startedAt),
      lease: input.lease,
    });
  let result = await open();
  // Hasta 3 vueltas: la corrida puede cerrarse (otra máquina con --new-run) entre abrir y pedir el turno.
  for (let attempt = 0; attempt < 3 && result.kind === 'resumed'; attempt++) {
    const acquired = await store.acquireLease(result.run.id, { ...input.lease, takeOver: input.takeOver });
    if (acquired.kind === 'acquired') break;
    if (acquired.kind === 'held_by') {
      throw new PaperStartError(
        'lease_held',
        `La corrida ${result.run.id} la tiene la máquina ${acquired.host} hasta ${acquired.until.toISOString()} (UTC). ` +
          'Detené ese bot o esperá a que venza el turno; con --take-over se toma a la fuerza.',
      );
    }
    result = await open();
  }
  if (result.kind === 'config_changed') {
    const changed = changedConfigPaths(result.run.config, input.config);
    throw new PaperStartError(
      'config_changed',
      `La configuración cambió desde que empezó la corrida ${result.run.id} (${changed.join(', ') || 'hash distinto'}). ` +
        'Para empezar otra corrida, usá `pnpm dev --new-run`.',
    );
  }
  const resumed = result.kind === 'resumed';
  const runId = result.run.id;
  try {
    return { run: result.run, resumed, recorded: await store.loadRecorded(runId) };
  } catch (error) {
    // Ya tiene el turno y no va a arrancar: se devuelve para que otra máquina no espere dos horas.
    await store.releaseLease(runId, input.lease.holder).catch(() => false);
    throw error;
  }
}

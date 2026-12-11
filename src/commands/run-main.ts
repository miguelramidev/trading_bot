// Lógica de `pnpm dev` (TB-38) sin tocar el proceso: valida el entorno, abre la corrida con su turno en la base y arranca el modo papel.
// Todo lo del proceso (argumentos, entorno, señales, salida, `exit`) y los servicios (Binance, base) entran por `MainDeps`, así los tests
// la corren en el mismo proceso con un adaptador falso y PGlite. `src/index.ts` solo la conecta con el proceso real.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { pino, type Logger } from 'pino';
import { startApp, type App } from '../app.js';
import { parseEnv } from '../config/env.js';
import { defaultMarketConfig, type MarketConfig } from '../config/market.js';
import { defaultPaperConfig } from '../config/paper.js';
import type { DbHandle, DbLogger } from '../db/client.js';
import type { ExchangeAdapter, ExchangeLogger } from '../exchange/index.js';
import type { FeedClock } from '../market/index.js';
import type { Notify } from '../tracking/paper-runner.js';
import { bindStore } from '../tracking/store.js';
import { parseDevArgs } from './dev-args.js';
import { confirmTakeOver, openPaperRun, type ConfirmIo } from './dev-start.js';

/** Todo lo que `runMain` toma de afuera. */
export interface MainDeps {
  /** Argumentos de la línea de comandos (sin `node` ni el script). */
  argv: string[];
  /** Variables de entorno sin validar. */
  env: Record<string, string | undefined>;
  /** Destino de los logs JSON (stdout en el proceso real). */
  logOutput: { write(line: string): unknown };
  /** Entrada y salida de la pregunta de `--take-over`. */
  confirmIo: ConfirmIo;
  /** Muestra un error de arranque (stderr en el proceso real). */
  printError: (message: string) => void;
  /** Termina el proceso (`process.exit` en el real). */
  exit: (code: number) => void;
  /** Registra el manejador de una señal de apagado (una sola vez). */
  onSignal: (signal: 'SIGINT' | 'SIGTERM', handler: () => void) => void;
  createAdapter: (config: MarketConfig, logger: ExchangeLogger) => ExchangeAdapter & { clock?: FeedClock };
  createDb: (url: string, logger: DbLogger) => DbHandle;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** Hasta que llegue Telegram (TB-13 parte 2): solo registra el aviso y no hay id de mensaje. */
const logOnlyNotify =
  (logger: Pick<Logger, 'info'>): Notify =>
  (event) => {
    const { signal } = event;
    logger.info({ kind: event.kind, symbol: signal.symbol, strategy: signal.strategy, decidedAt: signal.decidedAt.toISOString(), signalId: signal.id }, 'paper_notify');
    return Promise.resolve({ messageId: null });
  };

/**
 * Arranca el modo papel. Con SIGINT o SIGTERM libera el turno, cierra todo y termina con `exit(0)`; si otra máquina toma el turno,
 * `exit(1)` sin liberarlo; si el arranque falla, muestra el error y `exit(1)`. Devuelve cuando el arranque terminó (el bot sigue vivo).
 */
export async function runMain(deps: MainDeps): Promise<void> {
  const { exit } = deps;
  let shutdown: (code: number, release: boolean, reason: string) => void = () => exit(1);

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    deps.onSignal(signal, () => shutdown(0, true, signal));
  }

  try {
    const args = parseDevArgs(deps.argv);
    const env = parseEnv(deps.env);
    const logger = pino({ level: env.LOG_LEVEL }, deps.logOutput);
    const adapter = deps.createAdapter(defaultMarketConfig, logger);
    const handle = deps.createDb(env.DATABASE_URL, logger);
    const store = bindStore(handle);
    const lease = { holder: randomUUID(), host: hostname(), ttlMs: defaultPaperConfig.leaseTtlMs };
    let app: App | null = null;
    let closing = false;
    /** Corrida cuyo turno tomó este proceso (se sabe al terminar el arranque). */
    let runId: number | null = null;
    /** El arranque en curso: el apagado lo espera para devolver el turno que quede a nombre de este proceso. */
    let starting: Promise<void> = Promise.resolve();

    shutdown = (code, release, reason) => {
      if (closing) return;
      closing = true;
      logger.info({ reason, code }, 'shutdown');
      void (async () => {
        let exitCode = code;
        try {
          await starting;
          // Sin app todavía (se cortó el arranque): solo se devuelve el turno si ya se había tomado.
          if (app === null) {
            if (runId !== null) await store.releaseLease(runId, lease.holder);
          }
          else await app.stop({ release });
          await handle.close();
        } catch (error) {
          logger.error({ error: error instanceof Error ? error.message : String(error) }, 'shutdown_failed');
          exitCode = 1;
        }
        exit(exitCode);
      })();
    };

    const opening = openPaperRun(args, {
      store,
      lease,
      symbols: defaultMarketConfig.symbols,
      paper: defaultPaperConfig,
      now: deps.now,
      sleep: deps.sleep,
      logger,
      config: defaultPaperConfig,
      confirm: (host, until) => confirmTakeOver(host, until, deps.confirmIo),
    });
    starting = opening.then(
      ({ started }) => {
        runId = started.run.id;
      },
      () => undefined, // el error lo informa el `catch` de más abajo
    );
    const { started, run } = await opening;
    if (closing) await new Promise<never>(() => undefined); // el apagado libera el turno y termina el proceso
    try {
      app = await startApp({
        env,
        logger,
        adapter,
        ...(adapter.clock === undefined ? {} : { clock: adapter.clock }),
        paper: {
          run,
          config: defaultPaperConfig,
          registry: {
            store,
            notify: logOnlyNotify(logger),
            runId: started.run.id,
            lease,
            recorded: started.recorded,
            onLeaseLost: () => {
              logger.error({ runId: started.run.id, host: lease.host }, 'otra máquina tomó el turno: este bot deja de escribir y se cierra');
              shutdown(1, false, 'lease_lost');
            },
          },
        },
      });
    } catch (error) {
      // El turno ya estaba tomado: se devuelve para que otra máquina no espere dos horas.
      await store.releaseLease(started.run.id, lease.holder).catch(() => false);
      await handle.close();
      throw error;
    }
    logger.info({ runId: started.run.id, resumed: started.resumed, host: lease.host }, 'paper_run_started');
  } catch (error) {
    deps.printError(error instanceof Error ? error.message : String(error));
    exit(1);
  }
}

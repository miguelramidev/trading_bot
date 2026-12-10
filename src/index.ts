// Punto de entrada: valida el entorno, conecta a Binance (solo lectura, sin key) y arranca el modo papel con registro en la base (TB-38).
// Flags: --new-run y --take-over (ver `src/commands/dev-args.ts`). Con SIGINT o SIGTERM libera el turno, cierra todo y termina en 0;
// si otra máquina toma el turno termina en 1 sin liberarlo; si el arranque falla, termina en 1.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { pino } from 'pino';
import { startApp, type App } from './app.js';
import { parseDevArgs } from './commands/dev-args.js';
import { confirmTakeOver, openPaperRun } from './commands/dev-start.js';
import { parseEnv } from './config/env.js';
import { defaultMarketConfig } from './config/market.js';
import { defaultPaperConfig } from './config/paper.js';
import { createDb } from './db/client.js';
import { createBinanceAdapter } from './exchange/index.js';
import type { Notify } from './tracking/paper-runner.js';
import { bindStore } from './tracking/store.js';

/** Hasta que llegue Telegram (TB-13 parte 2): solo registra el aviso y no hay id de mensaje. */
const logOnlyNotify =
  (logger: { info(obj: object, msg: string): void }): Notify =>
  (event) => {
    const { signal } = event;
    logger.info({ kind: event.kind, symbol: signal.symbol, strategy: signal.strategy, decidedAt: signal.decidedAt.toISOString(), signalId: signal.id }, 'paper_notify');
    return Promise.resolve({ messageId: null });
  };

let shutdown: (code: number, release: boolean, reason: string) => void = () => process.exit(1);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => shutdown(0, true, signal));
}

try {
  const args = parseDevArgs(process.argv.slice(2));
  const env = parseEnv(process.env);
  const logger = pino({ level: env.LOG_LEVEL });
  const adapter = createBinanceAdapter(defaultMarketConfig, logger);
  const db = createDb(env.DATABASE_URL, logger);
  const store = bindStore(db);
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
        await db.close();
      } catch (error) {
        logger.error({ error: error instanceof Error ? error.message : String(error) }, 'shutdown_failed');
        exitCode = 1;
      }
      process.exit(exitCode);
    })();
  };

  const opening = openPaperRun(args, {
    store,
    lease,
    symbols: defaultMarketConfig.symbols,
    paper: defaultPaperConfig,
    now: Date.now,
    sleep: (ms) => sleep(ms),
    logger,
    config: defaultPaperConfig,
    confirm: (host, until) => confirmTakeOver(host, until, { input: process.stdin, output: process.stdout }),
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
      clock: adapter.clock,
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
    await db.close();
    throw error;
  }
  logger.info({ runId: started.run.id, resumed: started.resumed, host: lease.host }, 'paper_run_started');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

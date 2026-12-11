// Punto de entrada de `pnpm dev`: conecta la lógica de `src/commands/run-main.ts` con el proceso real (argumentos, entorno, señales,
// Binance de verdad y la base de `DATABASE_URL`). Flags: --new-run y --take-over (ver `src/commands/dev-args.ts`).
import { setTimeout as sleep } from 'node:timers/promises';
import { runMain } from './commands/run-main.js';
import { createDb } from './db/client.js';
import { createBinanceAdapter } from './exchange/index.js';

await runMain({
  argv: process.argv.slice(2),
  env: process.env,
  logOutput: process.stdout,
  confirmIo: { input: process.stdin, output: process.stdout },
  printError: (message) => console.error(message),
  exit: (code) => process.exit(code),
  onSignal: (signal, handler) => process.once(signal, handler),
  createAdapter: createBinanceAdapter,
  createDb,
  now: Date.now,
  sleep: (ms) => sleep(ms),
});

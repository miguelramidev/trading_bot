// CLI de `pnpm backtest`: lee los argumentos, carga de la caché local las velas, el funding y los filtros, corre el estudio (o una
// corrida suelta), imprime las tablas y guarda el JSON en `data/backtest/`. Sin red ni base de datos. El reloj (`Date.now`) se usa solo
// acá, para el nombre del archivo y el tope de `--to`. Termina en 0; con un argumento inválido, datos que faltan o una falla, imprime
// el motivo y termina en 1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  costsOf,
  loadBacktestData,
  renderSingle,
  renderStudy,
  runSingle,
  runStudy,
  singleJson,
  studyJson,
  type JsonReport,
  type ReportMeta,
  type StudyConfigs,
} from '../backtest/index.js';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultMarketConfig } from '../config/market.js';
import { defaultRegimeConfig } from '../config/regime.js';
import { defaultRiskConfig } from '../config/risk.js';
import { MissingCandlesError, openCandleCache } from '../market/candle-cache.js';
import { MissingFiltersError, MissingFundingError } from '../market/funding-cache.js';
import { BACKTEST_USAGE, BacktestArgsError, parseBacktestArgs, type BacktestRequest } from './backtest-args.js';

/** `AAAAMMDD-HHmmss` en UTC. */
function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

/** Corre lo pedido y devuelve el texto de las tablas y el JSON. */
function run(request: BacktestRequest, now: number): { text: string; json: JsonReport } {
  const cache = openCandleCache(defaultCandleCacheConfig.dbPath);
  try {
    const data = loadBacktestData(cache, { symbols: request.symbols, from: request.from, to: request.to });
    const configs: StudyConfigs = {
      grid: { ...defaultGridConfig, ...(request.gridRangeCandles === undefined ? {} : { rangeCandles: request.gridRangeCandles }) },
      dca: { ...defaultDcaConfig, ...(request.dcaTakeProfitPct === undefined ? {} : { takeProfitPct: request.dcaTakeProfitPct }) },
      risk: defaultRiskConfig,
      backtest: defaultBacktestConfig,
    };
    const meta: ReportMeta = {
      createdAt: now,
      command: request.command,
      data,
      configs: { ...configs, regime: defaultRegimeConfig },
      costs: costsOf(configs),
    };
    const study = { strategies: request.strategies, symbols: request.symbols, from: request.from, to: request.to };
    if (request.mode === 'single') {
      const summary = runSingle(data, study, configs, request.capital);
      return { text: renderSingle(summary), json: singleJson(summary, meta) };
    }
    const result = runStudy(data, study, configs);
    return { text: renderStudy(result), json: studyJson(result, meta) };
  } finally {
    cache.close();
  }
}

/** Mensaje para los errores esperados (argumentos, datos que faltan, período corto); `undefined` si es una falla inesperada. */
function expectedMessage(error: unknown): string | undefined {
  if (error instanceof BacktestArgsError) return error.message;
  const isMissing = error instanceof MissingCandlesError || error instanceof MissingFundingError || error instanceof MissingFiltersError;
  return isMissing || error instanceof RangeError ? error.message : undefined;
}

try {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(BACKTEST_USAGE);
    process.exit(0);
  }
  const now = Date.now();
  const request = parseBacktestArgs(argv, defaultMarketConfig.symbols, now);
  const { text, json } = run(request, now);
  mkdirSync(defaultBacktestConfig.outputDir, { recursive: true });
  const file = join(defaultBacktestConfig.outputDir, `${stamp(now)}-${request.command.strategy}-${request.command.symbol.toLowerCase()}.json`);
  writeFileSync(file, `${JSON.stringify(json)}\n`);
  console.log(text);
  console.log(`\nJSON: ${file}`);
  process.exit(0);
} catch (error) {
  const message = expectedMessage(error);
  console.error(message ?? `backtest falló: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

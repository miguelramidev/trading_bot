// CLI de `pnpm backtest`: lee los argumentos, carga de la caché local las velas, el funding y los filtros, corre el estudio (o una
// corrida suelta), imprime las tablas y guarda el JSON en `data/backtest/`. Sin red ni base de datos. El reloj (`Date.now`) se usa solo
// acá, para el nombre del archivo y el tope de `--to`. Termina en 0; con un argumento inválido, datos que faltan o una falla, imprime
// el motivo y termina en 1.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  costsOf,
  countVariants,
  loadBacktestData,
  parseVariantLines,
  renderSingle,
  renderStudy,
  runSingle,
  runStudy,
  singleJson,
  studyJson,
  variantLine,
  variantRecordOf,
  type JsonReport,
  type ReportMeta,
  type StudyConfigs,
  type VariantCount,
  type VariantRecord,
} from '../backtest/index.js';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultCandleCacheConfig } from '../config/candle-cache.js';
import { defaultBreakoutConfig } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultMarketConfig } from '../config/market.js';
import { defaultRegimeConfig } from '../config/regime.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultValidationConfig } from '../config/validation.js';
import { MissingCandlesError, openCandleCache } from '../market/candle-cache.js';
import { MissingFiltersError, MissingFundingError } from '../market/funding-cache.js';
import { BACKTEST_USAGE, BacktestArgsError, parseBacktestArgs, type BacktestRequest } from './backtest-args.js';

/** `AAAAMMDD-HHmmss` en UTC. */
function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

/** Nombre del registro de variantes dentro de `outputDir` (una línea JSON por corrida; ver `docs/backtest.md`). */
const VARIANTS_FILE = 'variants.jsonl';

/** Los parámetros que se prueban en esta corrida: los por defecto con lo que pidió el comando. */
function configsOf(request: BacktestRequest): StudyConfigs {
  return {
    grid: { ...defaultGridConfig, ...(request.gridRangeCandles === undefined ? {} : { rangeCandles: request.gridRangeCandles }) },
    dca: {
      ...defaultDcaConfig,
      ...(request.dcaTakeProfitPct === undefined ? {} : { takeProfitPct: request.dcaTakeProfitPct }),
      ...(request.dcaOrders === undefined ? {} : { minDcaOrders: request.dcaOrders.min, maxDcaOrders: request.dcaOrders.max }),
      ...(request.dcaMinStopPct === undefined ? {} : { minStopDistancePct: request.dcaMinStopPct }),
      ...(request.dailyTrendFilter === undefined ? {} : { dailyTrendFilter: request.dailyTrendFilter }),
    },
    breakout: { ...defaultBreakoutConfig, ...(request.breakoutTimeframe === undefined ? {} : { timeframe: request.breakoutTimeframe }) },
    risk: defaultRiskConfig,
    backtest: defaultBacktestConfig,
  };
}

/** Variantes ya registradas (archivo ausente = ninguna). */
function readVariants(file: string): VariantRecord[] {
  return existsSync(file) ? parseVariantLines(readFileSync(file, 'utf8'), file) : [];
}

/** Corre lo pedido y devuelve el texto de las tablas y el JSON. `variants` ya incluye esta corrida. */
function run(request: BacktestRequest, now: number, variants: VariantCount): { text: string; json: JsonReport } {
  const cache = openCandleCache(defaultCandleCacheConfig.dbPath);
  try {
    const protocol = { validation: defaultValidationConfig, minTrades: defaultBacktestConfig.minTradesForSignificance, variants };
    const data = loadBacktestData(cache, { symbols: request.symbols, from: request.from, to: request.to });
    const configs = configsOf(request);
    const meta: ReportMeta = {
      createdAt: now,
      command: request.command,
      data,
      configs: { ...configs, regime: defaultRegimeConfig },
      costs: costsOf(configs),
      protocol,
    };
    const study = { strategies: request.strategies, symbols: request.symbols, from: request.from, to: request.to };
    if (request.mode === 'single') {
      const summary = runSingle(data, study, configs, request.capital);
      return { text: renderSingle(summary, protocol), json: singleJson(summary, meta) };
    }
    const result = runStudy(data, study, configs);
    return { text: renderStudy(result, protocol), json: studyJson(result, meta) };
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
  const variantsFile = join(defaultBacktestConfig.outputDir, VARIANTS_FILE);
  const record = variantRecordOf(
    { strategies: request.strategies, mode: request.mode, symbols: request.symbols, from: request.command.from, to: request.command.to, capital: request.capital },
    configsOf(request),
    now,
  );
  const variants = countVariants([...readVariants(variantsFile), record], { strategies: request.strategies, from: request.command.from, to: request.command.to });
  const { text, json } = run(request, now, variants);
  mkdirSync(defaultBacktestConfig.outputDir, { recursive: true });
  const lacksFinalNewline = existsSync(variantsFile) && readFileSync(variantsFile, 'utf8').length > 0 && !readFileSync(variantsFile, 'utf8').endsWith('\n');
  appendFileSync(variantsFile, `${lacksFinalNewline ? '\n' : ''}${variantLine(record)}\n`);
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

<!-- map-commit: 7a6a430e09909297143ad91340abccdca59ef033 -->
# Mapa del proyecto

Qué hay en cada carpeta y dónde vive cada cosa. Para buscar un nombre puntual, el índice: Grep en `.office/index/files.tsv`.

## Áreas que existen hoy
| Carpeta | Qué hay | Por dónde entrar |
| --- | --- | --- |
| `src/` | Código del bot (TypeScript, ESM) | `src/index.ts` |
| `src/app.ts` | `startApp`: arranca el feed de mercado, registra `candle_closed` y, con `paper`, el modo papel (datos en vivo y runner); recibe el adaptador por parámetro | `src/app.ts` |
| `src/config/` | Configuración validada con Zod | `src/config/env.ts` |
| `src/config/regime.ts` | Umbrales y períodos del detector de régimen (ADX, EMA50/200, Bollinger, confirmación y calentamiento), validados con Zod y con su valor por defecto | `src/config/regime.ts` |
| `src/config/trend.ts` | Filtro de tendencia diaria (período del canal Donchian `donchianPeriod` y `historyDays` de calentamiento del backtest), validado con Zod y con su valor por defecto | `src/config/trend.ts` |
| `src/config/paper.ts` | Parámetros del modo papel (barrera del cierre, espera del funding, señal atrasada, aviso de recálculo lento, capital fijo), validados con Zod y con su valor por defecto | `src/config/paper.ts` |
| `src/config/strategies.ts` | `enabledStrategies`: qué estrategias están habilitadas (hoy solo DCA); la usan `--strategy all` y el modo papel | `src/config/strategies.ts` |
| `src/config/market.ts` | Parámetros de Binance y de las velas (pares, temporalidades 1h, 4h y 1d, historia, URLs, tiempos, límites de peso, reloj), validados con Zod y con su valor por defecto | `src/config/market.ts` |
| `src/config/candle-cache.ts` | Ruta de la caché de velas (`dbPath`), velas y filas de funding por pedido al descargar (`pageSize`, `fundingPageSize`) y separación máxima entre cobros de funding (`maxFundingGapMs`), validadas con Zod | `src/config/candle-cache.ts` |
| `src/config/backtest.ts` | Parámetros del backtest (corte 70/30, candidatos de TP del DCA y de rango del Grid, capital, escalera, costos ×2, mínimos y drawdown de aprobación, carpeta de salida), validados con Zod y con su valor por defecto | `src/config/backtest.ts` |
| `src/config/validation.ts` | Protocolo de validación (umbral t `minTStatistic`, z de potencia `powerZ` y `negligibleSpreadFactor`), validado con Zod y con su valor por defecto | `src/config/validation.ts` |
| `src/config/risk.ts` | Parámetros de riesgo (tamaño y apalancamiento; reglas de rechazo, límites diarios, deslizamiento y comisión maker), validados con Zod, con topes duros | `src/config/risk.ts` |
| `src/config/dca.ts` | Parámetros del asesor de Futures DCA (RSI, zona de EMA, órdenes DCA de 1 a 5 (por defecto 1 a 2), multiplicador de margen, stop con distancia mínima de 3%, take profit, presupuesto del peor caso, cierre por ADX, decimales de los campos), validados con Zod y con su valor por defecto | `src/config/dca.ts` |
| `src/config/grid.ts` | Parámetros del Futures Grid neutral (rango, grillas, separación mínima, funding máximo, stops, presupuesto del peor caso, comisión maker, ADX de cierre), validados con Zod y con su valor por defecto | `src/config/grid.ts` |
| `src/commands/` | Comandos de consola: `candles-sync.ts` (`pnpm candles:sync`) y `candles-sync-args.ts` (lectura de sus argumentos; `--interval` acepta `15m`, `1h`, `4h` y `1d`; que también usa `funding:sync`); `funding-sync.ts` (`pnpm funding:sync`); `backtest.ts` (`pnpm backtest`), `backtest-args.ts` (sus argumentos y la derivación de `--strategy trend`), `backtest-trend-args.ts` (argumentos de la tendencia de 1h) y `backtest-common.ts` (error y fecha que comparten); `dev-args.ts` (flags de `pnpm dev`: `--new-run`, `--take-over`) y `run-main.ts` (`runMain`: la lógica de `pnpm dev` con todo lo del proceso inyectado; `src/index.ts` solo la conecta) y `dev-start.ts` (arranque del papel: foto y hash de la configuración, abrir o retomar la corrida con su turno, confirmación de `--take-over`, espera de la base) | `src/commands/backtest.ts` |
| `src/exchange/` | Adaptador de Binance detrás de `ExchangeAdapter`: `rest.ts` (REST con el SDK, reintentos), `weight-gate.ts` (control de peso y bans), `clock.ts` (reloj del servidor), `kline-stream.ts` (websocket con `ws`), `binance-adapter.ts` (arma todo), `types.ts`; el adaptador también baja el funding histórico (`getFundingRateHistory`) | `src/exchange/index.ts` |
| `src/market/` | Velas en memoria (`candle-store.ts`) y feed de mercado (`feed.ts`: arranque, relleno de huecos, reconexión); caché local en SQLite (`candle-cache.ts`: esquema, `loadCandles`) y su descarga de velas (`candle-sync.ts`); funding histórico y filtros de los pares en la misma caché (`funding-cache.ts`: guardar, leer con huecos, `MissingFundingError`, `MissingFiltersError`) y su descarga (`funding-sync.ts`); datos en vivo de la corrida de papel (`live-data.ts`: historia con las fechas del backtest, funding liquidado y la barrera que espera a los pares de cada cierre de 1h) | `src/market/index.ts` |
| `src/indicators/` | Indicadores como funciones puras: `ema.ts`, `atr.ts`, `adx.ts`, `rsi.ts`, `bollinger.ts`; devuelven NaN donde no hay datos. `guards.ts`: `at` y `assertPeriod`. Se importan desde `index.ts` | `src/indicators/index.ts` |
| `src/regime/` | Detector de régimen: `detectRegime` (velas a lecturas de régimen) y `classify` (valores de indicadores a un régimen), en `detector.ts`; filtro de tendencia diaria (Donchian sobre velas de 1d cerradas): `dailyTrendSeries` y `dailyTrendAt`, en `daily-trend.ts` | `src/regime/index.ts` |
| `src/risk/` | Tamaño de posición y apalancamiento según el stop: `calculatePositionSize` en `position-size.ts`; reglas de rechazo y límites diarios: `evaluateSignal`, `summarizeGridPlan` y `summarizeDcaPlan` en `rules.ts` (funciones puras; rechazan con código y motivo) | `src/risk/index.ts` |
| `src/strategies/dca/` | Asesor de Futures DCA a favor de la tendencia, funciones puras: `buildDcaPlan` (plan o rechazo, `plan.ts`), `dcaLevels`, `armDcaOrders` y `dcaTakeProfitPrice` (niveles y órdenes como las arma Binance, `levels.ts`; los usan el plan y el simulador), `detectPullback` (entrada, `entry.ts`), `computeStop` (`stop.ts`), `shouldCloseDca` (aviso de cierre, `close.ts`), `validate.ts` (velas) y `types.ts` | `src/strategies/dca/index.ts` |
| `src/strategies/breakout/` | Breakout de tendencia operado a mano (sin bots de Binance), función pura: `planBreakout` (`plan.ts`: canal Donchian, stop a ATR, TP a 2R, entrada límite con vencimiento, cantidad con `risk/`; devuelve plan, "sin setup" o rechazo) y `types.ts`. El redondeo `snap` está en `src/strategies/round.ts`, común a las estrategias | `src/strategies/breakout/index.ts` |
| `src/strategies/grid-neutral/` | Asesor del Futures Grid neutral: `planGridNeutral` (`plan.ts`: rango, grillas, inversión, apalancamiento, stops; devuelve plan o rechazo con código) y `shouldCloseGrid` (`close.ts`: cuándo recomendar cerrar). Funciones puras | `src/strategies/grid-neutral/index.ts` |
| `src/signals/` | `advise` (`advise.ts`): cadena pura régimen → plan → resumen → `evaluateSignal`; devuelve sin setup, rechazo de la estrategia, rechazo de riesgo o señal. La usan el backtest y, después, el bot en vivo | `src/signals/index.ts` |
| `src/metrics/` | Métricas de operaciones cerradas, funciones puras: `computeMetrics`, `groupMetrics`, `selectTrades` (`metrics.ts`), `countSignals` (`signals.ts`) y `assessSignificance` (`significance.ts`, estadístico t y operaciones necesarias); tipos en `types.ts`. Las mismas para backtest, papel y real | `src/metrics/index.ts` |
| `src/backtest/` | Backtest sin red ni base: `data.ts` (lee la caché), `assemble.ts` (arma `SymbolData` desde datos crudos y la fórmula de la historia `historyRange`; sin SQLite, lo comparten el backtest y el modo papel), `regime-timeline.ts` (régimen por vela de 4h), `engine.ts` (motor vela por vela), `dca-sim.ts` y `grid-sim.ts` (simuladores de posición), `direct-sim.ts` (simulador de una operación directa, sin bot de Binance: entrada a mercado o límite, stop, TP, funding, liquidación, cierres forzados y marca a mercado; todavía no está conectado al motor), `costs.ts`, `account.ts` (capital, escalera y estado de riesgo), `study.ts` (optimización, validación, costos ×2, escalera y aprobación), `report.ts` (tablas y JSON) y `variants.ts` (registro y conteo de variantes probadas), y el motor intradía de la tendencia de 1h (TB-43): `intraday-data.ts` (lee 5m, 15m, 1h, 1d, funding y filtros), `intraday-engine.ts` (`runTrendBacktest`: reloj de 5m, decisión en cierres de 15m, una operación, capital compuesto) `trend-context.ts` (contexto de cada operación) y `trend-report.ts` (informe, veredicto y JSON de la tendencia de 1h). Guía: `docs/backtest.md` | `src/backtest/index.ts` |
| `src/tracking/` | Modo papel (TB-35): `replay.ts` (`replayRun`: recalcula la corrida con el mismo motor del backtest), `reconcile.ts` (`reconcile`: qué es nuevo contra lo registrado), `paper-runner.ts` (orquestador: en cada cierre de 1h recalcula, compara y registra en el log; `buildPaperRun`, `nextFullHour`) `store.ts` (TB-14: registro en Postgres de corridas, señales, decisiones y resultados, idempotente; también el turno de la corrida) y `lease.ts` (TB-38: `startPaperRun` abre o retoma la corrida y toma el turno; `PaperStartError`) | `src/tracking/paper-runner.ts` |
| `src/db/` | Esquema de Drizzle (`schema.ts`: tablas `runs`, `signals`, `decisions` y `outcomes` del registro del modo papel; migración `0000_paper_registry.sql`), migraciones, cliente de base (`client.ts`: `createDb`, `classifyDbError`, `checkMigrations`); `check.ts` (`pnpm db:check`) y `main-guard.ts` (guard de los comandos `:main`) | `src/db/client.ts` |
| `tests/helpers/` | Helpers de tests; `db.ts`: `createTestDb()` con PGlite en memoria y las migraciones reales; `fake-exchange.ts` (adaptador falso), `backtest-scenarios.ts` (velas y datos armados para los tests del backtest), `intraday-scenarios.ts` (velas de 5m por tramos y sus agregadas de 15m, 1h y 1d para el motor intradía), `fake-ws-server.ts` (servidor websocket local), `fake-binance-module.ts` (`createBinanceAdapter` falso para probar `runMain`) | `tests/helpers/db.ts` |
| `tests/fixtures/binance/` | Respuestas guardadas de Binance: `exchangeInfo.json`, `klines-SOLUSDT-4h.json`, `premiumIndex.json`, `fundingRate-SOLUSDT.json` | `tests/fixtures/binance/` |
| `docs/` | Estrategia, riesgo, Binance, glosario de términos (`docs/glossary.md`), guía de la caché de velas, funding y filtros (`docs/candles.md`), guía del backtest (`docs/backtest.md`), investigaciones (`docs/research/`), protocolo de validación (`docs/validation/`: plantilla de hipótesis y `hypotheses/`) | `docs/strategy.md` |
| `.github/` | Workflows de CI | `.github/workflows/ci.yml` (CI: lint, typecheck y tests en cada PR a main) |

En la raíz: `package.json` (scripts), `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `drizzle.config.ts`, `.env.example` (nombres de variables), `docker-compose.yml` (solo Postgres `db`, para trabajar sin internet; la base normal es Neon).

- `data/candles/`: caché local para el backtest, `candles.db` con velas, funding y filtros (ignorada por git; se llena con `pnpm candles:sync` y `pnpm funding:sync`). Guía: `docs/candles.md`.
- `data/backtest/`: JSON de cada corrida de `pnpm backtest` y `variants.jsonl`, el registro de variantes (ignorada por git). Guía: `docs/backtest.md`.
- `.nvmrc`: versión de Node.
- `.gitattributes`: fin de línea LF.
- `pnpm-workspace.yaml`: permite builds de dependencias; esbuild desactivado.

## Dónde va cada cosa (estructura del CLAUDE.md)
Las carpetas que faltan se crean en el ticket que las necesita, dentro de `src/`:
- **Adaptador de Binance (REST y websocket):** `src/exchange/` (existe).
- **Velas en memoria y caché local (velas, funding, filtros):** `src/market/` (existe; la caché vive en `data/candles/`).
- **Indicadores (funciones puras):** `src/indicators/` (existe).
- **Detector de régimen y tendencia diaria:** `src/regime/` (existe; umbrales en `src/config/regime.ts`, tendencia diaria en `src/config/trend.ts`).
- **Estrategias grid-neutral, dca y breakout:** `src/strategies/` (existen `grid-neutral/`, `dca/` y `breakout/`; parámetros en `src/config/grid.ts`, `src/config/dca.ts` y `src/config/breakout.ts`).
- **Reglas de riesgo:** `src/risk/` (existe; parámetros en `src/config/risk.ts`; reglas de rechazo de TB-12 en `rules.ts`).
- **Armado de señales:** `src/signals/` (existe `advise`; razones, puntaje y bloque "Configurar en Binance" van después).
- **Bot de Telegram:** `src/notifier/`.
- **Seguimiento de bots abiertos y resultados:** `src/tracking/` (existe: modo papel).
- **Métricas:** `src/metrics/` (existe).
- **Backtest:** `src/backtest/` (existe; parámetros en `src/config/backtest.ts`).

## Dónde vive lo que ya existe
- **Variables de entorno:** esquema en `src/config/env.ts`, ejemplo en `.env.example`.
- **Esquema y migraciones:** `src/db/schema.ts` y `src/db/migrations/` (generadas con `pnpm db:generate`, aplicadas con `pnpm db:migrate`).
- **Tests:** unitarios junto al archivo (`src/**/*.test.ts`); integración en `tests/**/*.test.ts`; `tests/fixtures/` tiene `migrations/` y `binance/`.
- **Scripts:** solo los de `package.json` (`dev`, `test`, `typecheck`, `lint`, `db:generate`, `db:migrate`, `db:check`, `candles:sync`, `funding:sync`, `backtest`). Los `:main` (`dev:main`, `db:migrate:main`, `db:check:main`) apuntan a la rama `main` de Neon y los corre solo el CEO.

## No tocar
- `src/db/migrations/`: generado por drizzle-kit, no se edita a mano.
- `pnpm-lock.yaml`: lo escribe pnpm.

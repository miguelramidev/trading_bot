<!-- map-commit: 7a6a430e09909297143ad91340abccdca59ef033 -->
# Mapa del proyecto

Qué hay en cada carpeta y dónde vive cada cosa. Para buscar un nombre puntual, el índice: Grep en `.office/index/files.tsv`.

## Áreas que existen hoy
| Carpeta | Qué hay | Por dónde entrar |
| --- | --- | --- |
| `src/` | Código del bot (TypeScript, ESM) | `src/index.ts` |
| `src/app.ts` | `startApp`: arranca el feed de mercado y registra `candle_closed`; recibe el adaptador por parámetro | `src/app.ts` |
| `src/config/` | Configuración validada con Zod | `src/config/env.ts` |
| `src/config/regime.ts` | Umbrales y períodos del detector de régimen (ADX, EMA50/200, Bollinger, confirmación y calentamiento), validados con Zod y con su valor por defecto | `src/config/regime.ts` |
| `src/config/market.ts` | Parámetros de Binance y de las velas (pares, temporalidades, historia, URLs, tiempos, límites de peso, reloj), validados con Zod y con su valor por defecto | `src/config/market.ts` |
| `src/config/candle-cache.ts` | Ruta de la caché de velas (`dbPath`) y velas por pedido al descargar (`pageSize`), validadas con Zod | `src/config/candle-cache.ts` |
| `src/config/risk.ts` | Parámetros de riesgo (tamaño y apalancamiento; reglas de rechazo, límites diarios, deslizamiento y comisión maker), validados con Zod, con topes duros | `src/config/risk.ts` |
| `src/config/dca.ts` | Parámetros del asesor de Futures DCA (RSI, zona de EMA, órdenes DCA de 2 a 5, multiplicador de margen, stop, take profit, presupuesto del peor caso, cierre por ADX, decimales de los campos), validados con Zod y con su valor por defecto | `src/config/dca.ts` |
| `src/config/grid.ts` | Parámetros del Futures Grid neutral (rango, grillas, separación mínima, funding máximo, stops, presupuesto del peor caso, comisión maker, ADX de cierre), validados con Zod y con su valor por defecto | `src/config/grid.ts` |
| `src/commands/` | Comandos de consola: `candles-sync.ts` (`pnpm candles:sync`) y `candles-sync-args.ts` (lectura de sus argumentos) | `src/commands/candles-sync.ts` |
| `src/exchange/` | Adaptador de Binance detrás de `ExchangeAdapter`: `rest.ts` (REST con el SDK, reintentos), `weight-gate.ts` (control de peso y bans), `clock.ts` (reloj del servidor), `kline-stream.ts` (websocket con `ws`), `binance-adapter.ts` (arma todo), `types.ts` | `src/exchange/index.ts` |
| `src/market/` | Velas en memoria (`candle-store.ts`) y feed de mercado (`feed.ts`: arranque, relleno de huecos, reconexión); caché local de velas en SQLite (`candle-cache.ts`: esquema, `loadCandles`) y su descarga (`candle-sync.ts`) | `src/market/index.ts` |
| `src/indicators/` | Indicadores como funciones puras: `ema.ts`, `atr.ts`, `adx.ts`, `rsi.ts`, `bollinger.ts`; devuelven NaN donde no hay datos. `guards.ts`: `at` y `assertPeriod`. Se importan desde `index.ts` | `src/indicators/index.ts` |
| `src/regime/` | Detector de régimen: `detectRegime` (velas a lecturas de régimen) y `classify` (valores de indicadores a un régimen), en `detector.ts` | `src/regime/index.ts` |
| `src/risk/` | Tamaño de posición y apalancamiento según el stop: `calculatePositionSize` en `position-size.ts`; reglas de rechazo y límites diarios: `evaluateSignal`, `summarizeGridPlan` y `summarizeDcaPlan` en `rules.ts` (funciones puras; rechazan con código y motivo) | `src/risk/index.ts` |
| `src/strategies/dca/` | Asesor de Futures DCA a favor de la tendencia, funciones puras: `buildDcaPlan` (plan o rechazo, `plan.ts`), `detectPullback` (entrada, `entry.ts`), `computeStop` (`stop.ts`), `shouldCloseDca` (aviso de cierre, `close.ts`), `validate.ts` (velas), `round.ts` y `types.ts` | `src/strategies/dca/index.ts` |
| `src/strategies/grid-neutral/` | Asesor del Futures Grid neutral: `planGridNeutral` (`plan.ts`: rango, grillas, inversión, apalancamiento, stops; devuelve plan o rechazo con código) y `shouldCloseGrid` (`close.ts`: cuándo recomendar cerrar). Funciones puras | `src/strategies/grid-neutral/index.ts` |
| `src/db/` | Esquema de Drizzle (todavía sin tablas), migraciones, cliente de base (`client.ts`: `createDb`, `classifyDbError`, `checkMigrations`); `check.ts` (`pnpm db:check`) y `main-guard.ts` (guard de los comandos `:main`) | `src/db/client.ts` |
| `tests/helpers/` | Helpers de tests; `db.ts`: `createTestDb()` con PGlite en memoria y las migraciones reales; `fake-exchange.ts` (adaptador falso), `fake-ws-server.ts` (servidor websocket local), `fake-binance-module.ts` y `fake-binance-register.ts` (reemplazan el SDK de Binance en los tests) | `tests/helpers/db.ts` |
| `tests/fixtures/binance/` | Respuestas guardadas de Binance: `exchangeInfo.json`, `klines-SOLUSDT-4h.json`, `premiumIndex.json` | `tests/fixtures/binance/` |
| `docs/` | Estrategia, riesgo, Binance, glosario de términos (`docs/glossary.md`), guía de la caché de velas (`docs/candles.md`), investigaciones (`docs/research/`) | `docs/strategy.md` |
| `.github/` | Workflows de CI | `.github/workflows/ci.yml` (CI: lint, typecheck y tests en cada PR a main) |

En la raíz: `package.json` (scripts), `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `drizzle.config.ts`, `.env.example` (nombres de variables), `docker-compose.yml` (solo Postgres `db`, para trabajar sin internet; la base normal es Neon).

- `data/candles/`: caché local de velas para el backtest, `candles.db` (ignorada por git; se crea con `pnpm candles:sync`). Guía: `docs/candles.md`.
- `.nvmrc`: versión de Node.
- `.gitattributes`: fin de línea LF.
- `pnpm-workspace.yaml`: permite builds de dependencias; esbuild desactivado.

## Dónde va cada cosa (estructura del CLAUDE.md)
Las carpetas que faltan se crean en el ticket que las necesita, dentro de `src/`:
- **Adaptador de Binance (REST y websocket):** `src/exchange/` (existe).
- **Velas en memoria y caché local de velas:** `src/market/` (existe; la caché vive en `data/candles/`).
- **Indicadores (funciones puras):** `src/indicators/` (existe).
- **Detector de régimen:** `src/regime/` (existe; umbrales en `src/config/regime.ts`).
- **Estrategias grid-neutral y dca:** `src/strategies/` (existen `grid-neutral/` y `dca/`; parámetros en `src/config/grid.ts` y `src/config/dca.ts`).
- **Reglas de riesgo:** `src/risk/` (existe; parámetros en `src/config/risk.ts`; reglas de rechazo de TB-12 en `rules.ts`).
- **Armado de señales:** `src/signals/`.
- **Bot de Telegram:** `src/notifier/`.
- **Seguimiento de bots abiertos y resultados:** `src/tracking/`.
- **Backtest:** `src/backtest/`.

## Dónde vive lo que ya existe
- **Variables de entorno:** esquema en `src/config/env.ts`, ejemplo en `.env.example`.
- **Esquema y migraciones:** `src/db/schema.ts` y `src/db/migrations/` (generadas con `pnpm db:generate`, aplicadas con `pnpm db:migrate`).
- **Tests:** unitarios junto al archivo (`src/**/*.test.ts`); integración en `tests/**/*.test.ts`; `tests/fixtures/` tiene `migrations/` y `binance/`.
- **Scripts:** solo los de `package.json` (`dev`, `test`, `typecheck`, `lint`, `db:generate`, `db:migrate`, `db:check`, `candles:sync`). Los `:main` (`dev:main`, `db:migrate:main`, `db:check:main`) apuntan a la rama `main` de Neon y los corre solo el CEO.

## No tocar
- `src/db/migrations/`: generado por drizzle-kit, no se edita a mano.
- `pnpm-lock.yaml`: lo escribe pnpm.

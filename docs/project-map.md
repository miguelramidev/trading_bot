<!-- map-commit: 7a6a430e09909297143ad91340abccdca59ef033 -->
# Mapa del proyecto

Qué hay en cada carpeta y dónde vive cada cosa. Para buscar un nombre puntual, el índice: Grep en `.office/index/files.tsv`.

## Áreas que existen hoy
| Carpeta | Qué hay | Por dónde entrar |
| --- | --- | --- |
| `src/` | Código del bot (TypeScript, ESM) | `src/index.ts` |
| `src/config/` | Configuración validada con Zod | `src/config/env.ts` |
| `src/config/regime.ts` | Umbrales y períodos del detector de régimen (ADX, EMA50/200, Bollinger, confirmación y calentamiento), validados con Zod y con su valor por defecto | `src/config/regime.ts` |
| `src/indicators/` | Indicadores como funciones puras: `ema.ts`, `atr.ts`, `adx.ts`, `rsi.ts`, `bollinger.ts`; devuelven NaN donde no hay datos. `guards.ts`: `at` y `assertPeriod`. Se importan desde `index.ts` | `src/indicators/index.ts` |
| `src/regime/` | Detector de régimen: `detectRegime` (velas a lecturas de régimen) y `classify` (valores de indicadores a un régimen), en `detector.ts` | `src/regime/index.ts` |
| `src/db/` | Esquema de Drizzle (todavía sin tablas), migraciones, cliente de base (`client.ts`: `createDb`, `classifyDbError`, `checkMigrations`); `check.ts` (`pnpm db:check`) y `main-guard.ts` (guard de los comandos `:main`) | `src/db/client.ts` |
| `tests/helpers/` | Helpers de tests; `db.ts`: `createTestDb()` con PGlite en memoria y las migraciones reales | `tests/helpers/db.ts` |
| `docs/` | Estrategia, riesgo, Binance, investigaciones (`docs/research/`) | `docs/strategy.md` |
| `.github/` | Workflows de CI | `.github/workflows/ci.yml` (CI: lint, typecheck y tests en cada PR a main) |

En la raíz: `package.json` (scripts), `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `drizzle.config.ts`, `.env.example` (nombres de variables), `docker-compose.yml` (solo Postgres `db`, para trabajar sin internet; la base normal es Neon).

- `data/candles/`: caché local de velas para el backtest (ignorada por git; no existe hasta TB-6).
- `.nvmrc`: versión de Node.
- `.gitattributes`: fin de línea LF.
- `pnpm-workspace.yaml`: permite builds de dependencias; esbuild desactivado.

## Dónde va cada cosa (estructura del CLAUDE.md)
Las carpetas se crean en el ticket que las necesita, dentro de `src/`:
- **Adaptador de Binance (REST y websocket):** `src/exchange/`.
- **Velas en memoria y caché local (`data/candles/`):** `src/market/`.
- **Indicadores (funciones puras):** `src/indicators/` (existe).
- **Detector de régimen:** `src/regime/` (existe; umbrales en `src/config/regime.ts`).
- **Estrategias grid-neutral y dca:** `src/strategies/`.
- **Reglas de riesgo:** `src/risk/`.
- **Armado de señales:** `src/signals/`.
- **Bot de Telegram:** `src/notifier/`.
- **Seguimiento de bots abiertos y resultados:** `src/tracking/`.
- **Backtest:** `src/backtest/`.

## Dónde vive lo que ya existe
- **Variables de entorno:** esquema en `src/config/env.ts`, ejemplo en `.env.example`.
- **Esquema y migraciones:** `src/db/schema.ts` y `src/db/migrations/` (generadas con `pnpm db:generate`, aplicadas con `pnpm db:migrate`).
- **Tests:** unitarios junto al archivo (`src/**/*.test.ts`); integración en `tests/**/*.test.ts`; `tests/fixtures/` ya existe (tiene `migrations/`); las fixtures de velas irán ahí.
- **Scripts:** solo los de `package.json` (`dev`, `test`, `typecheck`, `lint`, `db:generate`, `db:migrate`, `db:check`). Los `:main` (`dev:main`, `db:migrate:main`, `db:check:main`) apuntan a la rama `main` de Neon y los corre solo el CEO.

## No tocar
- `src/db/migrations/`: generado por drizzle-kit, no se edita a mano.
- `pnpm-lock.yaml`: lo escribe pnpm.

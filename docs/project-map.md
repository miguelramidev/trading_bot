<!-- map-commit: 7a6a430e09909297143ad91340abccdca59ef033 -->
# Mapa del proyecto

Qué hay en cada carpeta y dónde vive cada cosa. Para buscar un nombre puntual, el índice: Grep en `.office/index/files.tsv`.

## Áreas que existen hoy
| Carpeta | Qué hay | Por dónde entrar |
| --- | --- | --- |
| `src/` | Código del bot (TypeScript, ESM) | `src/index.ts` |
| `src/config/` | Configuración validada con Zod | `src/config/env.ts` |
| `src/db/` | Esquema de Drizzle y migraciones (todavía sin tablas) | `src/db/schema.ts` |
| `docs/` | Estrategia, riesgo, Binance, investigaciones (`docs/research/`) | `docs/strategy.md` |
| `.github/` | Workflows de CI | `.github/workflows/ci.yml` (CI: lint, typecheck y tests en cada PR a main) |

En la raíz: `package.json` (scripts), `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `drizzle.config.ts`, `.env.example` (nombres de variables), `docker-compose.yml` (Postgres `db` y `db-test`).
- `.nvmrc`: versión de Node.
- `.gitattributes`: fin de línea LF.
- `pnpm-workspace.yaml`: permite builds de dependencias; esbuild desactivado.

## Dónde va cada cosa (estructura del CLAUDE.md)
Las carpetas se crean en el ticket que las necesita, dentro de `src/`:
- **Adaptador de Binance (REST y websocket):** `src/exchange/`.
- **Velas en memoria y guardado:** `src/market/`.
- **Indicadores (funciones puras):** `src/indicators/`.
- **Detector de régimen:** `src/regime/`.
- **Estrategias grid-neutral y dca:** `src/strategies/`.
- **Reglas de riesgo:** `src/risk/`.
- **Armado de señales:** `src/signals/`.
- **Bot de Telegram:** `src/notifier/`.
- **Seguimiento de bots abiertos y resultados:** `src/tracking/`.
- **Backtest:** `src/backtest/`.

## Dónde vive lo que ya existe
- **Variables de entorno:** esquema en `src/config/env.ts`, ejemplo en `.env.example`.
- **Esquema y migraciones:** `src/db/schema.ts` y `src/db/migrations/` (generadas con `pnpm db:generate`, aplicadas con `pnpm db:migrate`).
- **Tests:** unitarios junto al archivo (`src/**/*.test.ts`); integración en `tests/**/*.test.ts`; las fixtures de velas irán en `tests/fixtures/`.
- **Scripts:** solo los de `package.json` (`dev`, `test`, `typecheck`, `lint`, `db:generate`, `db:migrate`).

## No tocar
- `src/db/migrations/`: generado por drizzle-kit, no se edita a mano.
- `pnpm-lock.yaml`: lo escribe pnpm.

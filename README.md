# trading_bot

Bot de señales para futuros USDⓈ-M de Binance. Detecta si el mercado está lateral o en tendencia y recomienda por Telegram qué bot de Binance abrir, con sus parámetros y las razones para entrar o no:

- **Mercado lateral:** Futures Grid neutral.
- **Mercado en tendencia:** Futures DCA a favor de la tendencia, con stop obligatorio.

**El bot no opera.** No crea órdenes ni bots en el exchange: solo recomienda. La decisión es siempre tuya.

> Estado: en construcción. El plan de trabajo está en Jira (proyecto TB).

## Cómo funciona

```
Binance (velas por websocket)
   → indicadores (EMA, ATR, ADX, RSI, Bollinger)
   → detector de régimen (lateral / tendencia alcista / tendencia bajista)
   → estrategia (Grid neutral o DCA)
   → reglas de riesgo (stop, pérdida máxima, mínimos del par)
   → señal por Telegram + registro en Postgres (Neon)
```

Cada señal, tomada o no, queda registrada con su resultado, para medir si el sistema tiene ventaja real.

## Requisitos

- Node.js 22.12 o superior y pnpm
- Una cuenta de Neon (plan Free) con la base del proyecto. Docker es opcional: solo para trabajar sin internet
- Un bot de Telegram (token de @BotFather): se necesita recién con TB-13 (bot de Telegram), todavía no

No hace falta API key de Binance: los datos de mercado son públicos.

## Puesta en marcha

```bash
pnpm install
cp .env.example .env      # pegar las cadenas de la rama `dev` de Neon; el token de Telegram se completa recién con TB-13
pnpm db:migrate
pnpm db:check             # comprueba la conexión y que no falte ninguna migración
pnpm dev                  # valida el entorno y escribe un log (el modo papel llega más adelante)
```

En `.env` van dos cadenas de la misma rama: `DATABASE_URL` (con pooler, la usa el bot) y `DATABASE_URL_UNPOOLED` (directa, la usa `pnpm db:migrate`). El bot exige `sslmode=verify-full` en las dos (Neon también acepta `require`, pero con `require` `pnpm dev` y `pnpm db:migrate` fallan antes de conectar).

Sin internet, alternativa con Postgres local: pegá `postgres://trading:trading@127.0.0.1:5432/trading_bot` en `DATABASE_URL` y en `DATABASE_URL_UNPOOLED`, y corré `docker compose up -d db` y `pnpm db:migrate`.

Los comandos `dev:main`, `db:migrate:main` y `db:check:main` apuntan a la rama `main` de Neon (archivo `.env.main`) y los corre solo el CEO. Antes de correr, un guard falla si la terminal trae variables `DATABASE_URL*` o `DOTENV_CONFIG_*`, o si a `.env.main` le falta alguna de las dos cadenas.

La base guarda solo señales con su contexto de mercado, operaciones y bots abiertos, y el estado de riesgo diario. Las velas no van a la base: el backtest usa una caché local en `data/candles/` (ignorada por git).

Claude Code puede consultar la base de la rama `main` con un MCP de Neon de solo lectura. Cómo se configura y qué permisos tiene: [`docs/neon.md`](docs/neon.md) (paso "Conectar el MCP de Neon").

Guías: [conectar la base en Neon](docs/neon.md) y [dejar el proyecto andando en otra PC](docs/setup.md).

## Documentación

- [Estrategia](docs/strategy.md): régimen, Grid neutral, DCA, contenido de cada señal y cómo se aprueba una estrategia.
- [Riesgo y metas](docs/risk-and-goals.md): escalera de metas, reglas de rechazo, tamaño de posición y métricas.
- [Conexión con Binance](docs/binance.md): endpoints, websockets y límites.
- [Conectar la base en Neon](docs/neon.md): proyecto, ramas, rol de solo lectura y MCP.
- [Puesta en marcha en otra PC](docs/setup.md): requisitos, instalación y verificaciones.
- [CLAUDE.md](CLAUDE.md): reglas del proyecto para Claude Code y la oficina dev-office.

## Desarrollo con dev-office

El proyecto se trabaja con [dev-office](https://github.com/miguelramidev/dev-office). Departamentos que se usan: `dept-backend`, `dept-database`, `dept-devops`, `dept-research` y `dept-docs`.

```bash
claude --agent office:pm
```

## Aviso

Esto es un proyecto personal y experimental. No es asesoramiento financiero. Operar futuros con apalancamiento puede hacerte perder todo el capital.

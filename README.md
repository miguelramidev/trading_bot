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
   → señal por Telegram + registro en Postgres
```

Cada señal, tomada o no, queda registrada con su resultado, para medir si el sistema tiene ventaja real.

## Requisitos

- Node.js 22.12 o superior y pnpm
- Docker (para Postgres)
- Un bot de Telegram (token de @BotFather): se necesita recién con TB-13 (bot de Telegram), todavía no

No hace falta API key de Binance: los datos de mercado son públicos.

## Puesta en marcha

```bash
pnpm install
cp .env.example .env      # el token de Telegram se completa recién con TB-13
docker compose up -d db
pnpm db:migrate
pnpm dev                  # valida el entorno y escribe un log (el modo papel llega más adelante)
```

## Documentación

- [Estrategia](docs/strategy.md): régimen, Grid neutral, DCA, contenido de cada señal y cómo se aprueba una estrategia.
- [Riesgo y metas](docs/risk-and-goals.md): escalera de metas, reglas de rechazo, tamaño de posición y métricas.
- [Conexión con Binance](docs/binance.md): endpoints, websockets y límites.
- [CLAUDE.md](CLAUDE.md): reglas del proyecto para Claude Code y la oficina dev-office.

## Desarrollo con dev-office

El proyecto se trabaja con [dev-office](https://github.com/miguelramidev/dev-office). Departamentos que se usan: `dept-backend`, `dept-database`, `dept-devops`, `dept-research` y `dept-docs`.

```bash
claude --agent office:pm
```

## Aviso

Esto es un proyecto personal y experimental. No es asesoramiento financiero. Operar futuros con apalancamiento puede hacerte perder todo el capital.

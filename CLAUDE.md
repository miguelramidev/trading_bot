# trading_bot

Bot de **señales** de trading para futuros USDⓈ-M de Binance. Analiza el mercado, decide qué bot de Binance conviene (Futures Grid neutral o Futures DCA), arma los parámetros y los manda por Telegram con las razones a favor y en contra. **Nunca opera solo:** la decisión y la ejecución son siempre del CEO.

- Jira: proyecto **TB** en `ippo-team.atlassian.net`. Cada tarea tiene su ticket; los resultados de cada prueba se anotan en la sección "Resultados" del ticket.
- Detalle de las estrategias: `docs/strategy.md`. Riesgo y escalera de metas: `docs/risk-and-goals.md`. Conexión con Binance: `docs/binance.md`. Se leen solo cuando la tarea los necesita.

## Reglas que no se rompen

1. **El bot no opera.** Prohibido llamar endpoints de tipo `TRADE` (crear, modificar o cancelar órdenes, cambiar apalancamiento o modo de margen) y crear bots en el exchange. Los datos de mercado no necesitan API key; si hace falta leer la cuenta, la key es **solo de lectura**, y el código lo verifica al arrancar.
2. **Nada de secretos en git.** Keys y tokens van en `.env` (ignorado). `.env.example` lleva los nombres de las variables y, como mucho, valores de ejemplo que no sean secretos (por ejemplo, la base local); tokens y keys van vacíos.
3. **Toda señal pasa por `risk/`** antes de salir. Si no cumple las reglas de `docs/risk-and-goals.md`, se rechaza y se registra el motivo. Ninguna señal sale sin stop loss.
4. **Solo velas cerradas.** Los indicadores y las estrategias se calculan con velas cerradas (`k.x === true`); nunca con la vela en curso.
5. **Sin mirar el futuro en el backtest.** Una decisión en la vela `t` solo usa datos hasta `t`. Las comisiones, el funding y el slippage siempre se incluyen.
6. **Cantidades y precios redondeados a los filtros del par** (`tickSize`, `stepSize`, `minNotional` de `exchangeInfo`), nunca a mano.
7. **Mismo código en backtest, papel y real.** `indicators/`, `strategies/` y `risk/` son funciones puras (velas y configuración entran, señales salen), sin red, base de datos ni reloj del sistema.
8. **Toda prueba cuyo resultado se use para decidir sigue el protocolo de validación** (`docs/backtest.md`, sección 7): la hipótesis se escribe y se commitea antes de correr (`docs/validation/`), cada variante probada queda contada, hay ventaja real solo con t mayor al umbral configurado (`minTStatistic`, hoy 3; si no, "no concluyente") y el papel prueba la ejecución, no la ventaja.

## Stack

- Node.js ≥ 22.12 (lo pide el SDK de Binance), TypeScript en modo estricto, pnpm.
- Binance: SDK oficial `@binance/derivatives-trading-usds-futures`, envuelto en `src/exchange/` detrás de una interfaz `ExchangeAdapter`. El resto del código nunca importa el SDK directo.
- PostgreSQL 18 en Neon (plan Free, São Paulo; ramas `main` y `dev`), con Drizzle (esquema y migraciones en `src/db/`). Docker Compose solo para trabajar sin internet.
- Telegram con grammY. Validación de configuración y `.env` con Zod. Logs con Pino (JSON).
- Tests con Vitest. Indicadores propios (EMA, ATR, ADX, RSI, Bollinger), con tests contra valores conocidos.
- Se desarrolla en Windows (WSL2) y macOS; se despliega en un VPS Linux con Docker.

## Estructura

```
src/
  exchange/    adaptador de Binance: REST + websocket, reconexión, filtros por par
  market/      velas en memoria, relleno de huecos, caché local de velas para el backtest (`data/candles/`)
  indicators/  funciones puras
  regime/      detector de régimen (lateral, tendencia alcista, tendencia bajista) y filtro de tendencia diaria (Donchian de 50 días sobre velas de 1d)
  strategies/  grid-neutral (lateral), dca (tendencia) y breakout (ruptura a favor de la tendencia diaria, operado a mano)
  risk/        tamaño, apalancamiento, reglas de rechazo, límites diarios
  signals/     arma la señal: `advise` (régimen → plan → resumen → reglas de `risk/`, función pura que usan el backtest y, más adelante, el bot en vivo); después, razones, puntaje y bloque "Configurar en Binance"
  practice/    panel de práctica: servidor local en 127.0.0.1 (sesiones al azar sobre la caché de velas, sin fechas reales ni futuro, guardadas en SQLite); no usa el adaptador de exchange/ (guía en docs/practice.md)
  notifier/    bot de Telegram (mensajes, botones, comandos)
  tracking/    bots abiertos, alertas de cierre, resultados
  metrics/     métricas de operaciones cerradas y conteo de señales: funciones puras, las mismas para backtest, papel y real
  backtest/    motor de backtest, estudio e informe; reutiliza `signals/`, `strategies/` y `risk/` (guía en `docs/backtest.md`)
  db/          esquema y migraciones
  config/      configuración validada con Zod
tests/         tests de integración (los unitarios van junto al archivo: *.test.ts)
docs/          estrategia, riesgo, Binance, diseños, investigaciones y validación (plantilla de hipótesis)
web/           cliente del panel de práctica (React 19 y Vite, con Lightweight Charts); de `src/` solo importa el contrato compartido `src/practice/contract.ts` (tipos y esquemas Zod)
```

## Comandos

Se crean en TB-20, salvo los que dicen otro ticket. Cada comando se corre por separado.

- Instalar: `pnpm install`
- Base de datos: la rama `dev` de Neon, con las cadenas de `.env`. `pnpm db:migrate` aplica las migraciones y `pnpm db:check` (TB-24) comprueba la conexión y que no falte ninguna. Los comandos `:main` (TB-24: `dev:main`, `db:migrate:main`, `db:check:main`, con `.env.main`, la rama `main` de Neon) los corre solo el CEO.
- Base local, opcional y solo para trabajar sin internet: `docker compose up -d db` y `pnpm db:migrate`
- Tests de lo que cambiaste: `pnpm vitest related <archivos> --run --reporter=dot`
- Suite completa: `pnpm test` (es `vitest run --reporter=dot`, sin watch)
- Typecheck: `pnpm typecheck` (es `tsc --noEmit --incremental && tsc -p web --noEmit --incremental`: el código de `src/` y el cliente de `web/`)
- Lint de archivos: `pnpm eslint <archivos>`; de todo: `pnpm lint`
- Arrancar el bot: `pnpm dev` (es el modo papel, TB-35; lee `.env`; se conecta a Binance y sigue velas de 1h, 4h y 1d; loguea `market_ready` y `candle_closed`, y al cierre de cada vela de 1h recalcula la corrida con el mismo motor del backtest y loguea `paper_signal`, `paper_outcome`, `paper_close_alert` y `paper_replay`; registra en la base (TB-38) y por ahora no manda Telegram, solo loguea `paper_notify`; si la base no responde, espera con reintentos y no arranca sin turno; `MODE=live` se rechaza. Flags: `--new-run` cierra la corrida abierta y abre otra, y `--take-over` toma el turno aunque otra máquina lo tenga (pregunta antes en la terminal, hace falta una TTY). Varias máquinas: una sola escribe por vez; el turno se renueva cada hora, en el cierre de 1h, y vence a las 2 h si la máquina cae. Si la configuración cambió desde que empezó la corrida abierta, no arranca y pide `--new-run`. Ctrl+C o SIGTERM liberan el turno y cierran en 0; si otra máquina toma el turno, el bot se cierra en 1 sin liberarlo)
- Descargar histórico: `pnpm candles:sync --from <AAAA-MM-DD> [--to <AAAA-MM-DD>] [--symbol <PAR>] [--interval <5m|15m|1h|4h|1d>]` (escribe en la caché SQLite local `data/candles/candles.db`, ignorada por git, no en la base; guía en `docs/candles.md`)
- Descargar funding y filtros de los pares: `pnpm funding:sync --from <AAAA-MM-DD> [--to <AAAA-MM-DD>] [--symbol <PAR>]` (misma caché; el backtest los necesita)
- Backtest (TB-16): `pnpm backtest --strategy <grid|dca|breakout|trend|grid1h|all> --symbol <PAR|all> --from <AAAA-MM-DD> --to <AAAA-MM-DD> [--mode study|single] [--dca-tp <fracción>] [--dca-orders <n|min-max>] [--dca-min-stop <fracción>] [--daily-filter on|off] [--grid-range <30-50>] [--capital fixed|ladder] [--breakout-timeframe 4h|1d] [--trend-variant a|b] [--grid-window 24|48]` (`trend` es la tendencia de 1h de TB-43, un solo par (la hipótesis usa BTCUSDT) y con su propio lector: exige `--trend-variant a|b`, no admite `--mode` ni las otras opciones y necesita velas de 5m; `grid1h` es el grid de 1h de TB-44 (un solo par, la hipótesis usa BTCUSDT): exige `--grid-window 24|48`, no admite `--mode` ni las otras opciones, necesita velas de 5m, 15m, 1h y 1d, funding y filtros, y cada corrida cuenta como una variante `grid1h`; `all` no lo incluye. `all` corre las estrategias habilitadas, hoy solo DCA: el Grid está en pausa y el breakout y el grid de 1h archivados; lee solo la caché local, sin red; antes hacen falta `candles:sync --from <desde − 170 días>`, `candles:sync --interval 1d --from <desde − 200 días>` y `funding:sync --from <desde − 1 día>`; escribe el JSON y el registro de variantes `variants.jsonl` en `data/backtest/`, ignorada por git; `--dca-tp`, `--dca-orders` (n exacto o rango `min-max`), `--dca-min-stop`, `--daily-filter`, `--grid-range` y `--capital` solo con `--mode single` (`--breakout-timeframe` vale en los dos modos y da error sin breakout); el DCA decide con la tendencia diaria, así que necesita las velas de 1d; guía en `docs/backtest.md`)
- Panel de práctica (TB-46): `pnpm practice [--port <n>]` (arma el cliente con `pnpm web:build` y arranca un servidor local en 127.0.0.1, puerto 4646 por defecto, para practicar la tendencia de 1h a ciegas: sortea un punto de la historia de BTCUSDT de 2021 en adelante y avanza vela por vela sin fechas reales ni futuro; lee solo la caché local, sin red ni Binance, así que antes hacen falta `candles:sync` de 5m, 15m, 1h y 1d y `funding:sync` de BTCUSDT, y si faltan el comando dice cuáles correr; guarda las sesiones en `data/practice/practice.db`, ignorada por git; guía en `docs/practice.md`)
- Cliente web del panel: `pnpm web:build` arma `web/dist`; `pnpm web:dev` abre el servidor de desarrollo en 127.0.0.1:5173 con proxy de `/api` a `pnpm practice` (o `VITE_FAKE_API=1 pnpm web:dev`, con una API falsa en memoria)

Los tests no usan red ni la base de desarrollo: Binance se reemplaza con fixtures de velas en `tests/fixtures/`, y los de base de datos usan PGlite (`tests/helpers/db.ts`). PGlite trae Postgres 19 y Neon usa 18: toda migración se prueba en la rama `dev` de Neon antes de `main`.

La base guarda solo señales con su contexto de mercado, operaciones y bots abiertos, y el estado de riesgo diario; las velas no. En la conexión, el bot exige `sslmode=verify-full` fuera de local (`require` no se acepta); `channel_binding`: postgres.js lo soporta, no hace falta quitarlo (sin probar contra Neon).

## Convenciones

- Código, nombres y commits de las ramas de trabajo en inglés, con Conventional Commits (`feat(strategies): add grid range calculator`).
- Títulos de PR en español: tipo y área en inglés, descripción en español y la clave al final (`feat(exchange): conexión de solo lectura a Binance (TB-5)`). Los PR se mergean con squash, así que ese título queda como commit en `main`.
- Documentación, mensajes de Telegram y textos para el usuario en español.
- Fechas y horas en UTC en el código y la base; en los mensajes de Telegram, `America/Asuncion`.
- Montos en USDT. Los porcentajes se guardan como fracción (`0.015` = 1,5%) y se muestran como porcentaje.
- Cada parámetro de estrategia o riesgo va en `src/config/`, con su valor por defecto y su explicación; nada de números mágicos en el código.
- La base se escribe solo cuando hay un evento, con transacciones cortas, sin consultas periódicas y sin migraciones al arrancar (el plan Free de Neon tiene cuota de cómputo).
- Toda regla nueva de estrategia o riesgo lleva test, y se documenta en `docs/strategy.md` o `docs/risk-and-goals.md`.

## Flujo de trabajo

- Ramas protegidas: `main`. Nunca se trabaja directo ahí.
- Ramas por ticket, desde `main`: `feature/TB-<n>-<resumen>`, `fix/TB-<n>-<resumen>`, `task/TB-<n>-<resumen>`. PR a `main`; los mergea el CEO.
- Estados de Jira: "Por hacer" → "En curso" al empezar. Al abrir el PR sigue en "En curso" (no hay estado de revisión); pasa a "Listo" cuando se mergea. "Descartado" si se abandona.
- Tipos de ticket: Tarea (la mayoría), Historia, Error, Epic. No se usan épicas por ahora: los tickets se agrupan con etiquetas (`investigacion`, `datos`, `estrategia`, `grid`, `dca`, `riesgo`, `notificaciones`, `registro`, `validacion`, `operacion`, `infra`, `forex`).
- Al terminar una prueba (backtest, papel o real), sus números van a la sección "Resultados" del ticket: período, pares, cantidad de operaciones, expectativa, % de aciertos, drawdown máximo, variantes contadas, t y conclusión (la plantilla de `docs/validation/` pide lo mismo).
- Este proyecto no usa colección de API (no expone una API HTTP).

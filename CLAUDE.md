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

## Stack

- Node.js ≥ 22.12 (lo pide el SDK de Binance), TypeScript en modo estricto, pnpm.
- Binance: SDK oficial `@binance/derivatives-trading-usds-futures`, envuelto en `src/exchange/` detrás de una interfaz `ExchangeAdapter`. El resto del código nunca importa el SDK directo.
- Postgres 16 en Docker Compose, con Drizzle (esquema y migraciones en `src/db/`).
- Telegram con grammY. Validación de configuración y `.env` con Zod. Logs con Pino (JSON).
- Tests con Vitest. Indicadores propios (EMA, ATR, ADX, RSI, Bollinger), con tests contra valores conocidos.
- Se desarrolla en Windows (WSL2) y macOS; se despliega en un VPS Linux con Docker.

## Estructura

```
src/
  exchange/    adaptador de Binance: REST + websocket, reconexión, filtros por par
  market/      velas en memoria, relleno de huecos, guardado en Postgres
  indicators/  funciones puras
  regime/      detector de régimen: lateral, tendencia alcista, tendencia bajista
  strategies/  grid-neutral (lateral) y dca (tendencia)
  risk/        tamaño, apalancamiento, reglas de rechazo, límites diarios
  signals/     arma la señal: parámetros, razones, puntaje, bloque "Configurar en Binance"
  notifier/    bot de Telegram (mensajes, botones, comandos)
  tracking/    bots abiertos, alertas de cierre, resultados
  backtest/    motor de backtest; reutiliza strategies/ y risk/
  db/          esquema y migraciones
  config/      configuración validada con Zod
tests/         tests de integración (los unitarios van junto al archivo: *.test.ts)
docs/          estrategia, riesgo, Binance, diseños e investigaciones
```

## Comandos

Se crean en TB-20, salvo los que dicen otro ticket. Cada comando se corre por separado.

- Instalar: `pnpm install`
- Base de datos local: `docker compose up -d db` y `pnpm db:migrate`
- Tests de lo que cambiaste: `pnpm vitest related <archivos> --run --reporter=dot`
- Suite completa: `pnpm test` (es `vitest run --reporter=dot`, sin watch)
- Typecheck: `pnpm typecheck` (es `tsc --noEmit --incremental`)
- Lint de archivos: `pnpm eslint <archivos>`; de todo: `pnpm lint`
- Arrancar el bot: `pnpm dev` (lee `.env`; por ahora solo valida el entorno y escribe un log; el modo papel llega más adelante)
- Backtest: `pnpm backtest --strategy <grid|dca> --symbol <PAR> --from <AAAA-MM-DD> --to <AAAA-MM-DD>` (se crea en TB-16)
- Descargar histórico: `pnpm candles:sync --symbol <PAR> --interval <15m|1h|4h> --from <AAAA-MM-DD>` (se crea en TB-6)

Los tests no usan red ni la base de desarrollo: Binance se reemplaza con fixtures de velas en `tests/fixtures/`, y los de base de datos usan el contenedor de pruebas (`docker compose up -d db-test`).

## Convenciones

- Código, nombres y commits en inglés; commits con Conventional Commits (`feat(strategies): add grid range calculator`).
- Documentación, mensajes de Telegram y textos para el usuario en español.
- Fechas y horas en UTC en el código y la base; en los mensajes de Telegram, `America/Asuncion`.
- Montos en USDT. Los porcentajes se guardan como fracción (`0.015` = 1,5%) y se muestran como porcentaje.
- Cada parámetro de estrategia o riesgo va en `src/config/`, con su valor por defecto y su explicación; nada de números mágicos en el código.
- Toda regla nueva de estrategia o riesgo lleva test, y se documenta en `docs/strategy.md` o `docs/risk-and-goals.md`.

## Flujo de trabajo

- Ramas protegidas: `main`. Nunca se trabaja directo ahí.
- Ramas por ticket, desde `main`: `feature/TB-<n>-<resumen>`, `fix/TB-<n>-<resumen>`, `task/TB-<n>-<resumen>`. PR a `main`; los mergea el CEO.
- Estados de Jira: "Por hacer" → "En curso" al empezar. Al abrir el PR sigue en "En curso" (no hay estado de revisión); pasa a "Listo" cuando se mergea. "Descartado" si se abandona.
- Tipos de ticket: Tarea (la mayoría), Historia, Error, Epic. No se usan épicas por ahora: los tickets se agrupan con etiquetas (`investigacion`, `datos`, `estrategia`, `grid`, `dca`, `riesgo`, `notificaciones`, `registro`, `validacion`, `operacion`, `infra`, `forex`).
- Al terminar una prueba (backtest, papel o real), sus números van a la sección "Resultados" del ticket: período, pares, cantidad de operaciones, expectativa, % de aciertos, drawdown máximo y conclusión.
- Este proyecto no usa colección de API (no expone una API HTTP).

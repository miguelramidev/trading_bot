# Glosario

Los términos del proyecto con su significado exacto, y las palabras que no se usan en su lugar.

| Término | Significado | No se dice |
| --- | --- | --- |
| **serie** | Un par con una temporalidad, por ejemplo SOLUSDT 1h. | stream, feed, mercado (para una sola combinación par + temporalidad) |
| **caché de velas** | El archivo SQLite local (`data/candles/candles.db`) con el histórico de velas cerradas que lee el backtest; también guarda el funding histórico y los filtros de los pares. Se llena con `pnpm candles:sync` (velas) y `pnpm funding:sync` (funding y filtros). No es la base del bot en Neon. | base de velas, base de datos (para este archivo) |
| **vela cerrada** | Una vela que ya terminó. En el websocket, la que llega con `k.x === true`. En REST, la que terminó según la hora del servidor de Binance, con margen. Es la única que usan los indicadores y las estrategias. | vela final, vela completa |
| **operación** | En métricas, un bot o una operación directa desde que se abre hasta que se cierra (un Grid, una ronda de DCA o un breakout de tendencia), con su resultado neto. | trade, orden (para el bot entero) |
| **operación directa** | Una operación que el CEO pone a mano en Binance Futures, sin bot del exchange: una orden límite de entrada, un stop y un take profit, con una sola posición abierta. El backtest la simula con `src/backtest/direct-sim.ts`. | trade manual, posición manual |
| **breakout de tendencia** | La estrategia de operación directa de TB-33: el cierre rompe el canal Donchian de 20 velas (4h o 1d) a favor de la tendencia diaria de 50 días; entrada límite al cierre, stop a 2 ATR y take profit a 2R. Vive en `src/strategies/breakout/`. | ruptura, breakout (a secas) |
| **corrida de papel** | Período continuo en que el bot evalúa en vivo con una configuración fija, desde `started_at` hasta `ended_at` (tabla `runs`); es la unidad que se compara con el backtest del mismo período. Se cierra con `pnpm dev --new-run`. | sesión, prueba |
| **turno** | El permiso de una sola máquina para escribir y notificar sobre la corrida de papel abierta (`lease_holder`, `lease_host`, `lease_until`). Se renueva cada hora, vence a las 2 h si la máquina cae, y `--take-over` lo toma a la fuerza. | lock, bloqueo |
| **tramo de optimización** | El 70% más viejo del período del backtest, donde se eligen los parámetros. | |
| **tramo de validación** | El 30% más nuevo del período del backtest, que se mira una sola vez con los parámetros ya elegidos. | |
| **corrida fija** | Backtest con $50 constantes, sin pausa por drawdown. | |
| **corrida escalera** | Backtest con la escalera de metas ($50 → $75 → $100, pausa a $35), informativo. | |
| **señal emitida** | Evaluación con setup, la tome o la rechace la estrategia o `risk/`. Lo que no tiene setup no cuenta. | |
| **tendencia de 1h** | La estrategia de operación directa de TB-40/TB-43 sobre BTCUSDT: dirección por el régimen de 1h, entrada en 15m por el cruce del RSI, stop por ATR (A) o por swing (B). Vive en `src/strategies/trend-pullback/`. | pullback, estrategia del CEO (a secas) |
| **régimen de 1h** | La lectura de dirección (alcista, bajista o sin tendencia) con EMAs y ADX sobre la última vela de 1h cerrada, que usa la tendencia de 1h. No es el régimen de 4h del detector de `regime/` (lateral o tendencia). Vive en `src/regime/hourly.ts`. | tendencia horaria |
| **swing confirmado** | Un mínimo (o máximo) local que ya tiene velas cerradas a los dos lados, así que no mira el futuro; el stop de la variante B va debajo del último mínimo confirmado (encima del máximo en un corto). | pivote (a secas), soporte |
| **motor intradía** | El motor del backtest de las estrategias de 1h sobre BTCUSDT: la tendencia de 1h (`runTrendBacktest`) y el grid de 1h (`runGridHourlyBacktest`), sobre un núcleo común (`intraday-core.ts`): reloj de 5m, una sola posición a la vez y capital compuesto; la tendencia decide al cierre de 15m y el grid al cierre de 1h. No es el motor de 1h/4h del DCA y el Grid de 4h (`engine.ts`). | |
| **grid de 1h** | La estrategia de TB-40/TB-44 sobre BTCUSDT: un Futures Grid neutral sobre el rango de las últimas 24 o 48 velas de 1h, con régimen de 1h `grid` (ADX menor que 20), que sale por el PnL del grid y no por precio. No es el Grid de 4h (`grid`, en pausa). Clave `grid1h` en el comando, las variantes y las métricas; vive en `src/strategies/grid-hourly/`. | grid horario |
| **capital del grid** | El capital realizado del momento que usa el grid de 1h (`capitalFraction` 1 del capital compuesto). Los umbrales de stop (−1,5%) y take profit (+3%) son fracciones de este monto, y −1,5% es el 1R. | |
| **PnL del grid** | El resultado total del grid de 1h en un momento: ganancias realizadas netas de comisión maker, más el inventario a precio de mercado, más el funding. No descuenta la salida. Con él se decide el stop y el take profit. | |
| **fuera de rango** | Motivo de salida (`out_of_range`) del grid: una vela de 15m cierra por encima del techo o por debajo del piso del rango; sale a mercado en la apertura de la vela de 5m siguiente. Una mecha fuera no cuenta. No se llama ruptura, que se reserva al breakout. | ruptura (para el grid) |

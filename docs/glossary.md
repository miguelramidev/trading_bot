# Glosario

Los términos del proyecto con su significado exacto, y las palabras que no se usan en su lugar.

| Término | Significado | No se dice |
| --- | --- | --- |
| **serie** | Un par con una temporalidad, por ejemplo SOLUSDT 1h. | stream, feed, mercado (para una sola combinación par + temporalidad) |
| **caché de velas** | El archivo SQLite local (`data/candles/candles.db`) con el histórico de velas cerradas que lee el backtest; también guarda el funding histórico y los filtros de los pares. Se llena con `pnpm candles:sync` (velas) y `pnpm funding:sync` (funding y filtros). No es la base del bot en Neon. | base de velas, base de datos (para este archivo) |
| **vela cerrada** | Una vela que ya terminó. En el websocket, la que llega con `k.x === true`. En REST, la que terminó según la hora del servidor de Binance, con margen. Es la única que usan los indicadores y las estrategias. | vela final, vela completa |
| **operación** | En métricas, un bot desde que se abre hasta que se cierra (un Grid o una ronda de DCA), con su resultado neto. | trade, orden (para el bot entero) |
| **tramo de optimización** | El 70% más viejo del período del backtest, donde se eligen los parámetros. | |
| **tramo de validación** | El 30% más nuevo del período del backtest, que se mira una sola vez con los parámetros ya elegidos. | |
| **corrida fija** | Backtest con $20 constantes, sin pausa por drawdown. | |
| **corrida escalera** | Backtest con la escalera de metas ($20 → $25 → $50, con el depósito de $15), informativo. | |
| **señal emitida** | Evaluación con setup, la tome o la rechace la estrategia o `risk/`. Lo que no tiene setup no cuenta. | |

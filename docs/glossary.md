# Glosario

Los términos del proyecto con su significado exacto, y las palabras que no se usan en su lugar.

| Término | Significado | No se dice |
| --- | --- | --- |
| **serie** | Un par con una temporalidad, por ejemplo SOLUSDT 1h. | stream, feed, mercado (para una sola combinación par + temporalidad) |
| **caché de velas** | El archivo SQLite local (`data/candles/candles.db`) con el histórico de velas cerradas que lee el backtest. Se llena con `pnpm candles:sync`. No es la base del bot en Neon. | base de velas, base de datos (para este archivo) |
| **vela cerrada** | Una vela que ya terminó. En el websocket, la que llega con `k.x === true`. En REST, la que terminó según la hora del servidor de Binance, con margen. Es la única que usan los indicadores y las estrategias. | vela final, vela completa |

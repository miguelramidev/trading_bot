# Referentes de backtest con velas OHLC, funding histórico de Binance, sobreajuste y librerías (TB-16)

- **Fecha:** 2026-12-09
- **Pedido por:** TB-16
- **Profundidad:** normal (no se llegó a leer el código fuente de los referentes; ver "No se pudo confirmar")

## Respuesta corta

1. **Referentes:** con OHLC no se puede saber el orden intravela. Lo que repiten freqtrade y vectorbt: el stop se evalúa antes que el TP en la misma vela, y el llenado ocurre si el rango high/low de la vela alcanza el precio (freqtrade: sin slippage). Para este caso conviene ser más estricto que ellos (ver tabla).
2. **Funding:** `GET /fapi/v1/fundingRate` (público, sin key), `limit` máximo 1000, orden ascendente, se pagina con `startTime`. Hay pares de 8 h, 4 h y 1 h: no asumir 8 h, usar los `fundingTime` devueltos.
3. **Sobreajuste:** split por tiempo (primeros 70% optimizar, últimos 30% validar una sola vez) y pocos parámetros (propuesta: 2 a 3). Las reglas numéricas son criterio mío, no una fuente.
4. **Librerías:** ninguna de npm justifica la dependencia. Las que hay son de poca adopción y no modelan grid ni DCA; la lógica ya es propia y pura. Escribir motor y métricas propios (unas pocas decenas de líneas las métricas).

## Hallazgos

### 1. Cómo simulan los referentes (confianza: media)

- **freqtrade** (doc oficial): "Stoploss is evaluated before ROI within one candle" y el low se asume antes que el high para el stop. Las órdenes se llenan "at the requested price (no slippage) as long as the price is within the candle's high/low range": basta con que el rango de la vela contenga el precio (no exige atravesarlo). No menciona funding en esa sección. La doc de su propio post comunitario reconoce que, cuanto más largo el timeframe, peor la ambigüedad, y recomienda datos de timeframe menor para detalle [1][2].
- **vectorbt:** un stop se considera antes que cualquier otra señal de la misma vela; con SL y TP a la vez, `generate_ohlc_stop_exits` asume SL antes que TP ("pessimistic"). Hay opción de aplicar slippage de usuario en la salida [3]. (Información de docs y espejos de terceros; versión no verificada.)
- **Hummingbot:** su motor de backtest soporta executors de posición, DCA y grid. Su doc dice que con velas de 1 min solo se simula **un llenado por vela** y que para market making hacen falta velas de 1 s; lo presenta como herramienta para sensibilidad de parámetros, no para predecir resultados [4]. No encontré cómo resuelve varios niveles en una vela.
- **Convención general** (foros de NinjaTrader, QuantConnect, MQL5): si SL y TP caen en la misma vela, el conservador cuenta el stop; los backtests de órdenes límite "sobreestiman llenados" cuando basta tocar el precio; la salida real es resolver con velas de menor resolución [5][6].
- **Jesse, backtrader, 3Commas, Pionex, Binance:** no pude confirmar nada publicado sobre sus reglas de llenado. Binance Grid/DCA no publican un simulador.

### 2. Funding histórico USDⓈ-M (confianza: alta; endpoint oficial)

Fuente: doc oficial de Binance [7] (la lectura fue por un resumen de la página; contrastado con la versión en chino de la misma doc).
- `GET https://fapi.binance.com/fapi/v1/fundingRate`, sin autenticación. Parámetros: `symbol`, `startTime`, `endTime`, `limit` (por defecto 100, máx. 1000).
- Respuesta: `symbol`, `fundingRate`, `fundingTime`, `markPrice`, `rateType`. Orden ascendente por tiempo.
- Si no mandás tiempos, devuelve los últimos 200. Si el rango tiene más filas que `limit`, devuelve desde `startTime` hasta `limit` filas: **paginá subiendo `startTime` a (último `fundingTime` + 1)** hasta pasar de `endTime` o recibir menos filas que `limit`.
- Peso: 500 pedidos / 5 min / IP compartido con `fundingInfo` si `limit` <= 200; **100 / 5 min si `limit` > 200**. Para 5 pares x 2 años (~2.200 filas por par a 8 h) bastan 3 pedidos por par con limit 1000; sobra.
- Intervalos: `GET /fapi/v1/fundingInfo` da `fundingIntervalHours` (hoy) por par. Según TB-2, los 5 pares del backtest (SOL, XRP, BNB, NEAR, AAVE): SOL, XRP, BNB y NEAR eran de 8 h a 2026-12-08; AAVE no estaba en la tabla de intervalo (verificar). El intervalo cambió con el tiempo (reglas de 2025-05-02 y 2026-01-02, TB-2): por eso no calcular el funding por reloj fijo de 8 h, sino sumar las filas de `fundingRate` cuyo `fundingTime` cae mientras la posición está abierta (cobro = nominal x tasa; con mark price de la fila). Guardar en la caché las filas tal cual, con su `fundingTime`.

### 3. Sobreajuste (confianza: media-baja; mezcla de fuentes y criterio propio)

- Fuente: Bailey y López de Prado muestran que probar muchas variantes sobre los mismos datos produce Sharpe falsos (Deflated Sharpe, Probability of Backtest Overfitting, Minimum Backtest Length) [8]; una cita secundaria habla de no más de ~45 variantes en ese contexto (no verificada en el paper).
- **No encontré fuente** para "70/30", ni para parámetros por cantidad de trades. Lo siguiente es **recomendación mía**:
  - Split cronológico, sin mezclar: 70% inicial para elegir, 30% final se mira una vez. Con 2 años: ~17 meses / ~7 meses. Walk-forward completo con 100-300 operaciones deja demasiado pocas por ventana; usar un solo corte, y a lo sumo mirar que el 30% final no se desarme por mitades.
  - Optimizar **2 a 3 parámetros** como máximo, con grilla chica (3-5 valores c/u, ~30-50 combinaciones totales, en línea con la cita de ~45), y preferir zonas donde los vecinos también ganan (meseta) antes que el pico.
  - Un parámetro por cada ~30-50 operaciones es una regla práctica habitual, no verificada.
  - Los parámetros de riesgo y las comisiones se fijan, no se optimizan.
- **Métricas mínimas:** operaciones (n), % de aciertos, expectativa por operación (en USDT y en R/fracción del capital), profit factor, ganancia y pérdida promedio, drawdown máximo (en % y en USDT), racha perdedora máxima, comisiones y funding pagados por separado, resultado por par y por régimen, todo reportado separado para el tramo de optimización y el de validación. Con n < ~30 por grupo, marcarlo "sin significancia". Siempre mostrar el caso base y el caso con costos x2 / slippage mayor.

### 4. Librerías npm (confianza: media)

Candidatas vistas, ninguna adoptada: `grademark` (TypeScript; tiene stop/profit intravela y gráfico de drawdown; no menciona Sharpe ni profit factor; el repo visto es un fork con 2 estrellas, sin releases) [9]; `backtest-kit` (un solo mantenedor, orientado a señales y LLM); `@fugle/backtest` (v0.1.0, apoyado en Danfo.js, enfocado en acciones). No hay ninguna con grid ni DCA, ni que acepte las funciones puras de `strategies/` y `risk/`; adaptar el modelo de órdenes costaría más que el motor. No revisé licencias ni vulnerabilidades al detalle: sin motivo para entrar en eso.
**Recomendación: propio.** Motor de eventos sobre velas + métricas es poco código y, además, las reglas 4, 5 y 7 del proyecto exigen control total.

## A nuestra manera

| Tema | Decisión | Motivo |
| --- | --- | --- |
| Stop vs TP en la misma vela | **Tomar** (stop primero, como freqtrade y vectorbt) | Conservador; sin datos intravela es lo estándar |
| Llenado de límites | **Adaptar**: exigir que el precio se atraviese (buy: `low` < nivel; sell: `high` > nivel), no solo tocar | freqtrade llena al tocar y la bibliografía dice que sobrestima; la cola real de un límite exige trade-through |
| Varios niveles de grid en una vela | **Adaptar**: llenar todos los niveles atravesados, pero contar solo un ciclo completo (compra y su venta) por nivel y por vela, y la compra y su venta no pueden caer en la misma vela | Hummingbot limita un llenado por vela; con 1h el orden es desconocido; es lo conservador |
| Orden intravela dentro de la vela | **Adaptar**: para posiciones abiertas, peor caso: si una vela toca stop y TP, gana el stop; si un nivel se llena y el stop se toca en la misma vela, se cuenta el stop | Sin datos de menor resolución |
| Resolución | **Considerar** velas de 15m solo para desempatar velas ambiguas (la caché ya admite 15m) | Es lo que recomiendan todos los referentes; opcional, subir de versión |
| Comisiones | **Tomar** maker 0,02% / taker 0,05% (TB-2; sin descuento BNB, conservador); órdenes de grid y TP maker, base de DCA, stops y cierres a mercado taker | Coherente con cómo opera cada bot |
| Slippage | **Agregar** propio (freqtrade no lo aplica): en órdenes a mercado y stops, un % fijo en config; el mercado de SOL/XRP/BNB es líquido pero NEAR y AAVE menos | Capital chico: poco impacto, pero el stop en vela con gap sale peor que su precio; llenar el stop al peor entre stop y open de la vela |
| Funding | **Agregar** (freqtrade no lo documenta en esa sección; la regla 5 lo exige) | Datos de `fundingRate` en la caché, ver punto 2 |
| Motor y métricas | **Propio**, sin dependencia | Punto 4 |
| Optimización | **Tomar** split cronológico, pocos parámetros | Punto 3 |

## No se pudo confirmar

- Reglas de llenado de **Jesse, backtrader, 3Commas, Pionex y Binance**; y cómo Hummingbot resuelve varios niveles de grid en una vela (haría falta leer su código fuente).
- Si el funding de AAVEUSDT y NEARUSDT fue siempre de 8 h en los 2 años (consultar `fundingRate` y verificar la separación de `fundingTime`).
- La regla de "n parámetros por n operaciones" y el 70/30: no tienen fuente; son criterio propio. Los 45 variantes salen de una cita secundaria.
- Confirmación independiente del peso 100/5 min cuando `limit` > 200 (la salió de una lectura resumida de la doc oficial).
- Licencia y mantenimiento exactos de las librerías npm (no se evaluaron al detalle).

## Fuentes

1. [Freqtrade, Backtesting](https://www.freqtrade.io/en/stable/backtesting/) — doc oficial, consultada 2026-12-09.
2. [Backtesting Traps (freqtrade)](https://brookmiles.github.io/freqtrade-stuff/2021/04/12/backtesting-traps) — blog de un usuario, 2021, vista por resumen de búsqueda.
3. [vectorbt, enums](https://vectorbt.dev/api/portfolio/enums) y [signals](https://deepwiki.com/polakowo/vectorbt/4-signals) — docs y espejo, consultadas 2026-12-09 (por resumen de búsqueda).
4. [Hummingbot/Condor, Backtesting](https://condor.hummingbot.org/bots/backtesting) — doc oficial, por resumen de búsqueda.
5. [Why Limit-Order Backtests Overstate Fills](https://www.mql5.com/en/blogs/post/780879) — blog MQL5.
6. [NinjaTrader, backtest limit orders](https://forum.ninjatrader.com/forum/ninjatrader-8/strategy-development/104995-backtest-limit-orders-fill-on-following-candle?p=813732) y [Maier-Paape, arXiv 1412.5558](https://arxiv.org/pdf/1412.5558) — foro y paper.
7. [Binance, Market Data REST (Funding Rate History)](https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History) y [versión zh-CN](https://developers.binance.com/docs/zh-CN/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History) — doc oficial, consultadas 2026-12-09.
8. [Bailey y López de Prado, Deflated Sharpe Ratio](https://papers.ssrn.com/abstract=2460551) y [Probability of Backtest Overfitting](https://papers.ssrn.com/abstract=2326253) — SSRN.
9. [grademark](https://github.com/nickrstan/grademark) — repo, consultado 2026-12-09.
- Internos: `docs/research/TB-2-binance-futures-minimos-comisiones-funding.md` (comisiones, intervalos de funding), `TB-7-futures-dca-campos-y-reglas.md` (orden base a mercado).

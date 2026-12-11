# Estrategia de tendencia BTC/USDT

Versión 1. Creada el 11 de diciembre de 2026.

> Transcripción del PDF `estrategia-tendencia-btc-v1.pdf`. Si difiere del original, manda el original.

## Resumen

La estrategia opera a favor de la tendencia de 1 hora y busca la entrada en el gráfico de 15 minutos. Solo se compra cuando la tendencia de 1h es alcista y fuerte, y solo se vende en corto cuando es bajista y fuerte. La entrada llega cuando el RSI de 15m sale de un retroceso, y el stop se calcula con el ATR. El objetivo inicial es 2R.

## Mercado

- Par: BTC/USDT.
- Producto: futuros con apalancamiento de hasta 5x.
- Gráfico de entrada: 15 minutos.
- Gráfico de tendencia: 1 hora. Se cambia el mismo gráfico a 1h para leer la tendencia y se vuelve a 15m para buscar la entrada.
- Plataforma: Vela de LuxAlgo (vela.luxalgo.com), con los indicadores básicos configurados a mano en un solo gráfico.

## Indicadores

| Función | Indicador | Configuración | Temporalidad |
| --- | --- | --- | --- |
| Dirección de la tendencia | EMA 50 y EMA 200 | Exponenciales sobre el cierre | 1h |
| Fuerza de la tendencia | ADX | Longitud 14, mínimo 25 | 1h |
| Momento de entrada | RSI | Longitud 14, niveles 40 y 60 | 15m |
| Stop y tamaño de posición | ATR | Longitud 14, stop a 2 ATR (variante A) | 15m |

## Reglas de tendencia

- Tendencia alcista: la EMA 50 de 1h está por encima de la EMA 200 de 1h y el precio está por encima de la EMA 200. Solo se buscan longs.
- Tendencia bajista: la EMA 50 de 1h está por debajo de la EMA 200 de 1h y el precio está por debajo de la EMA 200. Solo se buscan shorts.
- Tendencia fuerte: el ADX de 1h es 25 o más. Con ADX menor a 25 no se opera, aunque las EMAs marquen dirección.
- La tendencia se lee en la última vela de 1h ya cerrada, no en la que se está formando.

## Reglas de entrada

Long, todas deben cumplirse:

1. Tendencia alcista y ADX de 1h igual o mayor a 25.
2. El RSI de 15m cruza hacia arriba el nivel 40 (salida de un retroceso).
3. La vela de 15m de la señal está cerrada. Se entra al cierre de esa vela.

Short, todas deben cumplirse:

1. Tendencia bajista y ADX de 1h igual o mayor a 25.
2. El RSI de 15m cruza hacia abajo el nivel 60 (salida de un rebote).
3. La vela de 15m de la señal está cerrada. Se entra al cierre de esa vela.

## Stop y objetivo

- Stop en long: en la variante A, precio de entrada menos 2 veces el ATR; en la variante B, debajo del último mínimo de swing de 15m.
- Stop en short: en la variante A, precio de entrada más 2 veces el ATR; en la variante B, encima del último máximo de swing de 15m. Las dos variantes se comparan en el backtest del bot (ticket TB-40).
- Objetivo: 2R, es decir, el doble de la distancia entre la entrada y el stop.
- El stop no se mueve en contra. Si se ajusta, solo puede ir a favor de la operación.

## Gestión de riesgo

Valores iniciales, que se pueden ajustar después del backtest:

- Riesgo por operación: 1% del capital.
- Tamaño de la posición: (capital × 1%) / distancia al stop. La planilla lo calcula sola.
- Apalancamiento máximo: 5x. Si el tamaño de la posición requiere más, la operación no se toma.
- Operaciones abiertas a la vez: una.
- Límite diario: después de 3 pérdidas seguidas o un 3% de pérdida en el día, no se opera más ese día.
- Comisiones: se cuentan en todos los resultados (0,05% por lado como taker en Binance Futuros). Conviene entrar con órdenes límite (maker, 0,02%).

## Cuándo no operar

- Con ADX de 1h entre 20 y 25: ni la estrategia de tendencia ni el grid. Con ADX menor a 20 se usa solo el grid.
- Cuando las EMAs de 1h y el precio no están alineados (por ejemplo, EMA 50 sobre la EMA 200 pero el precio debajo de la EMA 200).
- Durante noticias de alto impacto (datos de inflación de EE. UU., decisiones de la Fed).
- Después de alcanzar el límite diario de pérdidas.

## Cómo se prueba

1. Backtest manual con Replay: solo para la estrategia de tendencia, en un solo gráfico de Vela que se cambia entre 1h y 15m durante el replay, en meses elegidos al azar.
2. Calentamiento: el replay se inicia 12 días antes de la fecha del test y se avanza rápido, sin operar, hasta que el ADX y la EMA 200 de 1h tengan valores.
3. Avance: siempre en 15m, de a una vela. En 1h no se avanza, porque salta cuatro velas de 15m.
4. Lectura de la tendencia: al cerrar la vela de las :45 se cambia a 1h, se leen las EMAs y el ADX en la última vela de 1h cerrada y se vuelve a 15m. Una vela de 1h a medio formar no se tiene en cuenta.
5. Meses de prueba: el plan gratis de Vela tiene datos intradiarios desde el 17 de mayo de 2026, así que ese período se divide en seis bloques de un mes que se prueban en orden aleatorio: 6 ago al 6 sep, 6 nov al 6 dic, 6 jul al 6 ago, 6 jun al 6 jul, 6 sep al 6 oct y 6 oct al 6 nov de 2026. Cada test arranca el replay 20 días antes del primer día y se marca en la columna Test de la planilla.
6. Registro: cada operación se anota en la planilla Backtest de estrategia, incluyendo el ADX, el RSI y el ATR del momento de entrada. La planilla calcula el stop y el objetivo sugeridos, el resultado en R y las métricas.
7. Muestra mínima: entre 50 y 100 operaciones, repartidas entre momentos alcistas, bajistas y laterales.
8. Criterios para pasar a paper trading: expectativa positiva después de comisiones, profit factor mayor a 1,3, un drawdown máximo que se pueda tolerar en real y al menos un 90% de operaciones que respetaron las reglas.
9. Paper trading: de 1 a 3 meses en tiempo real, sin dinero o con muy poco, antes de subir el capital.
10. Grid: no se prueba con replay. Se evalúa con el backtest automatizado del bot (ticket TB-40) y después con paper trading o capital chico en Binance; cada grid se registra en la pestaña Grids.

## Configurar los indicadores en Vela

1. Abrir BTCUSDT de Binance Futuros en vela.luxalgo.com con la sesión iniciada.
2. Agregar desde Indicators, en Basic: EMA con longitud 50 (naranja), EMA con longitud 200 (azul), ADX con longitud 14, RSI con longitud 14 y niveles en 40 y 60, y ATR con longitud 14.
3. Guardar esta configuración como plantilla desde el menú Template de los ajustes del indicador.
4. Lectura de la tendencia en 1h: poner el gráfico en 1h y revisar si la EMA 50 está sobre o debajo de la EMA 200, de qué lado de la EMA 200 está el precio y si el ADX está en 25 o más. Con eso queda definida la dirección permitida (solo longs, solo shorts o no operar).
5. Entrada en 15m: cambiar el mismo gráfico a 15m y esperar el cruce del RSI (40 hacia arriba para long, 60 hacia abajo para short) con la vela cerrada.
6. Stop: tomar el ATR de 15m de la vela de entrada y ponerlo a 2 veces el ATR del precio de entrada (variante A), o detrás del último swing (variante B).
7. Cada vez que cierra una vela de 1h, volver a 1h para confirmar que la tendencia sigue igual.

Al cambiar a 15m, las EMAs y el ADX se recalculan con velas de 15m y dejan de mostrar la tendencia de 1h. En 15m solo se leen el RSI y el ATR; las EMAs y el ADX se pueden ocultar con el ícono del ojo o no tenerlos en cuenta.

## Grid en mercado lateral

Cuando el mercado está en rango se usa un grid neutral de futuros en lugar de la estrategia de tendencia. Con ADX de 1h entre 20 y 25 no se usa ninguna de las dos.

- Condición para abrir: ADX de 1h menor a 20 y un rango claro en 1h, con techo y piso visibles y sin tendencia definida. Si el rango no se ve claro, no se abre el grid.
- Rango: el máximo y el mínimo de las últimas 24 a 48 horas. El grid se arma entre esos dos precios.
- Tipo de bot: grid neutral de futuros, con apalancamiento bajo.
- Stop loss: −1,5% sobre el capital del grid.
- Take profit: +3% sobre el capital del grid.
- Alertas: alertas de precio en el máximo y en el mínimo del rango. Si salta una, se revisa el gráfico y se cierra el grid a mano si el precio sale del rango.
- Salida: lo que ocurra primero entre el stop loss, el take profit o el cierre manual por ruptura del rango.
- Después de cerrar: se recalcula el rango con las últimas 24 a 48 horas y solo se abre un grid nuevo si las condiciones de apertura se siguen cumpliendo.
- Registro: cada grid se anota en la pestaña Grids de la planilla, con su rango, el ADX al abrir, el resultado y el motivo de cierre.

## Decisiones abiertas (del documento)

- Horario de operación: definir las horas de la noche en las que se va a operar, y hacer el backtest solo en ese horario.
- Gestión de la salida: comparar el objetivo fijo de 2R contra un trailing stop una vez que haya datos del backtest.

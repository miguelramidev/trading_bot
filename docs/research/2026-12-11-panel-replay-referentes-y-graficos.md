# Panel local de práctica (replay + decisión del CEO): referentes y librería de gráficos

- **Fecha:** 2026-12-11
- **Pedido por:** CEO
- **Profundidad:** normal

## Respuesta corta
- **Gráficos:** TradingView Lightweight Charts v5 (Apache-2.0, ~63 KB gzip, TypeScript propio). Tiene paneles, `update()` de a una vela, líneas de precio y marcadores. Exige atribución (enlace a tradingview.com / NOTICE). KLineChart v10 es la alternativa sin atribución obligatoria, pero su API para agregar de a una vela es más rígida. ECharts se descarta (368 KB gzip y no está hecho para esto).
- **Referentes:** TradingView, FX Replay y los diarios (TradeZella, Edgewonk) coinciden en: avanzar de a una vela, reproducir con velocidad, saltar a una fecha, y el diario con notas y etiquetas por operación. Ninguno oculta la fecha por defecto; eso lo hace como diferencial TradesViz "Daily Drill". Para este caso conviene tomar el avance y el diario con etiquetas, y agregar lo que ellos no tienen: parada automática en la señal, comparación contra todas las señales y fecha oculta.

## Hallazgos

### 1. Referentes

**TradingView Bar Replay** (confianza alta, ayuda oficial [1]): inicio por clic en una vela, "Select date", primer día disponible o barra aleatoria; se puede cambiar el punto de inicio durante el replay. Botones Play y Forward (una vela; atajo Shift+→), velocidad ajustable antes o durante la reproducción, intervalo de replay independiente del gráfico. Los pedidos se ejecutan con datos en tiempo real, no con el precio reproducido [1]: no sirve como simulador de operaciones. La ayuda no habla de ocultar la fecha: el eje de tiempo queda visible.

**FX Replay** (confianza media; páginas del vendedor y un comparador de la competencia [2][3]): el diario registra solo las operaciones hechas dentro del replay, con entrada, salida, dirección, tamaño y P&L, más notas y etiquetas editables, y filtros por fecha, dirección, etiqueta y resultado. Permite elegir la fecha de replay en el plan gratis [3]. La página de funciones devolvió 403: los controles exactos de avance no se confirmaron.

**TradesViz "Daily Drill"** (confianza media, una sola fuente y es competidor de FX Replay [3]): oculta la fecha del ejercicio hasta terminar. Es el único referente encontrado que ataca el sesgo de retrospectiva con la fecha oculta. Elegir cualquier fecha queda en el plan de pago. Que ocultar la fecha sirva contra el sesgo es inferencia (la página no usa ese término).

**Forex Tester** (confianza baja [4]): estadísticas durante y después de la prueba, pausar/guardar/continuar, historial de operaciones sobre el gráfico, exportar a Excel. No se confirmaron controles de paso ni de velocidad ni ocultar el futuro (solo páginas comerciales).

**TradeZella / Edgewonk** (confianza media, fuentes del vendedor [5][6]): son diarios de operaciones reales, no replay. Notas, capturas y etiquetas por operación; "estrategias" o setups con reporte propio (win rate, profit factor, expectancy, R-múltiplos); un reporte de "peores etiquetas" para descartar setups perdedores. Aviso: el profit factor se define distinto en TradeZella (ganancia bruta / pérdida bruta) y en una explicación de Edgewonk (promedio de ganancia / promedio de pérdida) [5][6]; hay que fijar la definición propia.

**Lo que repiten varios (estándar de hecho):** paso de una vela + reproducir con velocidad + saltar a fecha/punto; diario con notas y etiquetas por operación; métricas de expectativa, % de aciertos, profit factor y R-múltiplos filtrables por etiqueta.

### 2. Librerías de gráficos (consultado el 2026-12-11)

| Criterio | Lightweight Charts | KLineChart | Apache ECharts |
| --- | --- | --- | --- |
| Versión / último release (npm) | 5.4.0 (2026-12-09) | 10.1.1 (2026-11-16) | 6.1.0 (2026-05-19) |
| Licencia | Apache-2.0 **con atribución obligatoria** (nombrar a TradingView, aviso de NOTICE y enlace a tradingview.com; hay opción `attributionLogo`) [7] | Apache-2.0, sin cláusula de atribución encontrada [8] | Apache-2.0 |
| Tamaño gzip (build minificado, medido) | ~63 KB | ~61 KB | ~368 KB (completo; hay builds parciales, no medidos) |
| TypeScript | Sí (`typings.d.ts`) | Sí (`index.d.ts`) | Sí |
| Descargas semanales (npm) | ~1,8 M | ~90 mil | ~11,9 M |
| Dependencias | 1 (`fancy-canvas`) | 0 | 2 |
| Agregar una vela | `series.update(bar)` agrega o reemplaza la última; la doc desaconseja `setData` para eso [7][9] | v10 quitó `updateData`; se empuja una vela por vez desde `subscribeBar` de `setDataLoader`: mayor ceremonia para un replay controlado por botón [10] | Se reemplaza el arreglo con `setOption` (diferencial); `appendData` no está confirmado para velas |
| Paneles aparte (RSI, ADX) | Sí, panes: `series.moveToPane(n)` y `chart.panes()` [9][11] | Sí: `createIndicator('RSI')` crea su panel; EMA en el panel de velas; indicadores propios con `registerIndicator` [12] | Sí, con varias `grid` configuradas a mano |
| Líneas de precio (entrada, stop, objetivo) | `series.createPriceLine()` [9] | Overlays `priceLine` / `horizontalStraightLine` (sin detalle de opciones leído) [13] | `markLine`, a mano |
| Marcadores | `createSeriesMarkers(series, markers)` (tiempo, posición, forma, color) [14] | Overlays | `markPoint` |
| Varias temporalidades | Se cargan otros datos con `setData` (no trae selector propio; inferencia) | `setPeriod` integrado [10] | A mano |
| Indicadores incluidos | No (hay que calcularlos; el proyecto ya tiene EMA/ADX/RSI propios en `indicators/`, que es lo deseable) | Sí, calcula los suyos | No |

Lectura para este proyecto: como `indicators/` ya calcula todo, conviene una librería que solo dibuje series que uno le pasa. Lightweight Charts encaja mejor (control total, `update()` simple, panes). Un riesgo para el replay con indicadores propios: la estrategia debe calcular con velas cerradas hasta `t`, así que el panel pide al servidor el valor de `t` y hace `update()` en cada serie, sin recalcular la serie entera en el navegador.

Alternativa sin librería: no (dibujar velas, ejes, zoom y paneles en canvas a mano son semanas de trabajo).

## A nuestra manera

| Qué | Decisión | Motivo |
| --- | --- | --- |
| Avance: una vela, reproducir con velocidad, pausa | **Tomar** | Estándar de TradingView y FX Replay. Atajos de teclado (por ejemplo Shift+→ en TradingView) útiles para un solo usuario |
| Saltar a fecha elegida / barra aleatoria | **Adaptar** | Aquí la fecha debe ser sorteada y oculta; el CEO no elige. Mejor: "saltar a la próxima señal" |
| Parada automática en señal | **Agregar** (ningún referente lo trae) | Es el núcleo: el motor del proyecto marca "hay una señal" y muestra el plan (entrada, stop, 2R, tamaño, contexto) |
| Fecha oculta | **Agregar** (solo TradesViz Daily Drill lo hace, hasta terminar) | Evita el sesgo de retrospectiva: eje de tiempo con índice de vela en vez de fecha, y se revela al cerrar la sesión. Ojo: los niveles de precio y la forma de BTCUSDT pueden delatar la época; es mitigación, no garantía (inferencia) |
| Ocultar el futuro | **Tomar** | Solo se entrega al navegador hasta la vela `t`; el servidor no manda velas posteriores (no basta con ocultar en pantalla) |
| Diario: decisión (entrar / saltear) + motivo | **Adaptar** | Referentes usan notas libres y etiquetas. Mejor motivo con lista corta de etiquetas más nota opcional, para poder filtrar por etiqueta después (como "estrategias" y "peores etiquetas" de TradeZella) |
| Simular la operación | **Adaptar** | TradingView ejecuta con datos en vivo, no sirve de modelo. Usar el mismo motor de backtest (comisiones, funding, slippage), resultado en R |
| Comparar contra todas las señales | **Agregar** | El diferencial: el CEO contra la regla. Medir expectativa de "tomadas", "salteadas" y "todas", con t del protocolo del proyecto |
| Métricas | **Tomar** | Expectativa en R, % de aciertos, profit factor (definir fórmula una vez), drawdown, por etiqueta de motivo; reutilizar `metrics/` (funciones puras ya existentes) |
| Cuentas, nube, multiusuario, capturas, importar brokers | **Descartar** | Un solo usuario, local, sin login |
| Operar con varias estrategias y múltiples símbolos | **Descartar por ahora** | Una estrategia con reglas; BTCUSDT |

## Recomendación
1. Gráficos: Lightweight Charts v5 (`pnpm add lightweight-charts`, lo ejecuta otro tras la aprobación del CEO). Incluir enlace de atribución (NOTICE) en la página: es un panel local, pero conviene cumplirlo igual por si luego se publica.
2. Si la atribución es un problema: KLineChart v10 (sin atribución obligatoria encontrada); costo: más ceremonia para avanzar vela a vela y mantenimiento por un solo proveedor chico (~90 mil descargas/semana).
3. Prototipo de aceptación antes de decidir del todo (1 a 2 horas): velas + 2 EMA + panel RSI + panel ADX + 3 líneas de precio + 10.000 `update()` seguidos. No se midió el rendimiento; no hay benchmark propio en este informe.

## No se pudo confirmar
- Controles exactos de FX Replay y Forex Tester (403 y solo marketing); si algún referente oculta la fecha por defecto (solo TradesViz Daily Drill, una fuente).
- Rendimiento real de `update()` de a una vela con paneles (sin prueba local; la doc lo recomienda sobre `setData`).
- Texto exacto de la cláusula de atribución (NOTICE) y si `attributionLogo` alcanza para cumplirla: leer el NOTICE del repositorio.
- Detalle de overlays de KLineChart (opciones de `priceLine`) y `appendData` de ECharts para velas.
- Edgewonk: solo fuentes secundarias.

## Fuentes
1. [Bar Replay: how and why to test a strategy in the past](https://www.tradingview.com/support/solutions/43000712747-bar-replay-how-and-why-to-test-a-strategy-in-the-past/): TradingView, ayuda oficial, consultada el 2026-12-11.
2. [How to Use FX Replay's New Trading Journal](https://fxreplay.com/learn/how-to-use-fx-replays-new-trading-journal): FX Replay, consultada vía búsqueda el 2026-12-11.
3. [TradesViz vs FXReplay](https://www.tradesviz.com/tradesviz-vs-fxreplay/): comparador de un competidor, consultada el 2026-12-11.
4. [Forex Tester, funciones](https://forextester.com/en/features/): vendedor, solo resultados de búsqueda, 2026-12-11.
5. [TradeZella: trading journal](https://tradezella.com/trading-journal): vendedor, 2026-12-11.
6. [Tradeciety: Edgewonk metrics explained](https://tradeciety.com/all-edgewonks-metrics-and-statistics-explained-for-successful-journaling): blog, 2026-12-11.
7. [lightweight-charts (repositorio)](https://github.com/tradingview/lightweight-charts) y [docs](https://tradingview.github.io/lightweight-charts/docs): TradingView, 2026-12-11.
8. [KLineChart (repositorio)](https://github.com/klinecharts/KLineChart): 2026-12-11.
9. [ISeriesApi](https://tradingview.github.io/lightweight-charts/docs/api/interfaces/ISeriesApi): `update`, `createPriceLine`, `moveToPane`, 2026-12-11.
10. [KLineChart: data integration](https://klinecharts.com/en-US/guide/data-integration): 2026-12-11.
11. [Lightweight Charts: panes](https://tradingview.github.io/lightweight-charts/docs/panes): 2026-12-11.
12. [KLineChart: indicator](https://klinecharts.com/en-US/guide/indicator): 2026-12-11.
13. [KLineChart: overlay](https://klinecharts.com/en-US/guide/overlay): 2026-12-11.
14. [createSeriesMarkers](https://tradingview.github.io/lightweight-charts/docs/api/functions/createSeriesMarkers): 2026-12-11.
15. Registro npm (versiones, fechas, descargas semanales del 2026-12-04 al 2026-12-10) y tamaños gzip medidos sobre los builds de jsDelivr, 2026-12-11.

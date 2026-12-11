# Estrategia

El bot no inventa operaciones: detecta en qué **régimen** está el mercado y, según eso, recomienda uno de los bots de futuros de Binance con parámetros calculados. Todos los valores de este documento son **iniciales**: se ajustan con el backtest (TB-16) y viven en `src/config/`.

| Régimen | Herramienta | Ticket |
| --- | --- | --- |
| Lateral | Futures Grid **neutral** | TB-8 |
| Tendencia alcista | Futures DCA **long** | TB-7 |
| Tendencia bajista | Futures DCA **short** | TB-7 |
| Dudoso | Nada: no se emiten señales | — |
| Tendencia diaria alcista o bajista (no depende del régimen de 4h) | Breakout de tendencia: orden límite que el CEO pone a mano, sin bots de Binance | TB-33; archivado (TB-34) |

Se descartaron los grids long y short. Operar futuros a mano se descartó al inicio del proyecto; TB-26 decidió reabrirlo y TB-33 lo implementa como estrategia aparte (sección "Breakout de tendencia"): el bot arma la señal y el CEO pone las órdenes a mano. El bot sigue sin operar.

## 1. Detector de régimen (TB-23)

Se calcula en velas de **4h** cerradas.

- **Tendencia alcista:** precio > EMA200, EMA50 > EMA200 y ADX(14) > 25.
- **Tendencia bajista:** precio < EMA200, EMA50 < EMA200 y ADX(14) > 25.
- **Lateral:** ADX(14) < 20 y ancho de las bandas de Bollinger (20, 2) por debajo de su mediana de las últimas 100 velas.
- **Dudoso:** cualquier otro caso (por ejemplo, ADX entre 20 y 25). No se recomienda nada.

Para no saltar de un régimen a otro con cada vela, un cambio se confirma recién con **2 velas de 4h seguidas** en el régimen nuevo. Aplica a todo cambio (también hacia y desde dudoso); al principio el régimen confirmado es dudoso, y una vela distinta en medio corta la cuenta. Si falta algún dato para calcular un indicador (la EMA200 necesita 200 velas), la vela es dudosa. Además, hasta tener 500 velas (`warmupCandles`, las que carga el mercado al arrancar) el régimen es dudoso: la EMA200 arranca con la SMA de las primeras velas y su valor depende de cuántas se pasen. El bot guarda 1000 velas de 4h por par, así el régimen confirmado tiene margen; con 500 velas justas nunca se confirma nada. El detector rechaza velas con valores no finitos, repetidas, desordenadas o separadas de la anterior por algo distinto de 4h. La mediana del ancho incluye la vela actual y exige 100 anchos válidos.

### Filtro de tendencia diaria (TB-30)

Aparte del régimen de 4h, hay una lectura de **tendencia diaria** por par: `alcista`, `bajista` o `ninguna`. Es la base de la estrategia de tendencia y del DCA ajustado (TB-32, TB-33): la tendencia diaria es la única familia con evidencia académica sólida (`docs/research/TB-26-estrategias-capital-chico.md`). Lo usa el DCA (TB-32, sección 3); el Grid no lo mira.

**Método: canal Donchian de 50 días** (`donchianPeriod` en `src/config/trend.ts`; solo esta variante, otra contaría como variante del protocolo de TB-29). Se calcula con velas de **1d cerradas** (día UTC, de 00:00 a 00:00; las baja `pnpm candles:sync --interval 1d`).

Para cada día se compara su **cierre** con el máximo (`high`) y el mínimo (`low`) de los **50 días anteriores, sin incluir el día actual**:

- **Alcista:** el cierre es **mayor** que el máximo de los 50 días anteriores. Sigue alcista hasta que el cierre rompe el mínimo.
- **Bajista:** el cierre es **menor** que el mínimo de los 50 días anteriores. Sigue bajista hasta que el cierre rompe el máximo.
- **Ninguna:** todavía no hubo ruptura, o faltan velas. Un cierre igual al máximo o al mínimo no rompe. Hacen falta 51 velas seguidas (50 de ventana más la del día); con menos, la lectura es `ninguna`. Un día faltante en las velas borra el estado y hay que juntar 51 días seguidos otra vez. Si las velas traen valores no finitos, `low <= close <= high` roto, o un día repetido o desordenado, el cálculo falla con un error (`RangeError`, con el índice de la vela) en vez de dar una lectura falsa.

Sin mirar el futuro: la lectura en un instante `t` usa solo los días que cerraron antes de `t`. A las 00:00 UTC exactas el día que acaba de cerrar ya cuenta; el día en curso nunca. El código está en `src/regime/daily-trend.ts` (`dailyTrendSeries`: una lectura por vela; `dailyTrendAt`: la lectura válida en un instante, la que usa el backtest). Para que el estado ya esté asentado cuando empieza el período, el backtest carga 200 días de velas diarias antes de `--from` (`historyDays`).

## 2. Futures Grid neutral (lateral, TB-8)

**Cuándo:** régimen lateral confirmado y sin funding extremo (se rechaza si |funding| ≥ 0,05% por período). Código: `planGridNeutral` y `shouldCloseGrid` en `src/strategies/grid-neutral/`; parámetros en `src/config/grid.ts`.

**Parámetros que sugiere:**

- **Rango:** máximo y mínimo de las últimas 40 velas de 4h cerradas (configurable de 30 a 50), redondeados hacia afuera al `tickSize`.
- **Stop:** 1 ATR(14) de 4h por fuera de cada extremo del rango (stop bottom y stop top).
- **Grillas:** son intervalos (N grillas = N+1 niveles), de 4 a 50. Se elige la mayor cantidad que respete una separación mínima de 0,40% medida contra el techo, **después de redondear los niveles al tick**. Si las grillas quedan muy juntas al redondear al tick, la orden más chica no llega al mínimo del par o la ganancia por grilla no alcanza, se prueba con una grilla menos, hasta el mínimo; los demás rechazos (apalancamiento, liquidación, datos inválidos) cortan la búsqueda y se devuelven con su motivo, igual que si ninguna cantidad sirve.
- **Peor caso** (todas las órdenes de un lado llenas y toca el stop, con comisiones): ≤ 5% del capital. Se calcula orden por orden con los niveles ya redondeados. El stop se cuenta con deslizamiento de 0,05% en contra (`slippageRate`); las órdenes de la grilla son límite y no lo llevan.
- **Apalancamiento:** el mínimo que haga falta, hasta 5x (TB-11), con la liquidación al menos 2 veces más lejos que el stop.
- **Inversión:** no es el capital. El plan da la inversión que hay que cargar en Binance, calculada para que la cantidad por orden que deduce Binance (con N o N+1 niveles, y coeficiente 0,8 o 1) nunca supere la del plan. `expectedQuantityPerOrder` es la cantidad máxima: la app puede mostrar menos.
- **Ganancia por grilla:** se informa como rango, mínimo (contra el techo) y máximo (contra el piso), con comisión maker. La mínima tiene que superar 2 veces la comisión; si no, se rechaza con `low_profit` (las grillas quedan muy juntas).

**Ejemplo** (valores del test de `plan.test.ts`): capital $20 en SOL, rango 148–152 → 4 grillas, 2x, inversión $11,96, pérdida máxima ≈ $0,92 con deslizamiento (el tope del 5% es $1).

**Pendiente de confirmar en la app:** la fórmula exacta con la que Binance deduce la cantidad por orden.

**Recomendar cerrar cuando** (se evalúa en cada vela de 4h cerrada):

- la última vela cierra fuera del rango (`out_of_range`), o
- ADX(14) > 25 (`adx_trend`: empezó una tendencia).

### Estado: en pausa (TB-28)

El Grid está **pausado por configuración**: el bot no emite señales de Grid. El código (`planGridNeutral`, `shouldCloseGrid`) queda y se puede seguir estudiando en el backtest.

- **Por qué:** el backtest de TB-16 dio factor de beneficio 0,46 y, sin tendencia, no hay ventaja teórica neta de costos. Decisión del CEO en [TB-26](research/TB-26-estrategias-capital-chico.md).
- **Cómo se aplica:** `enabled` en `src/config/grid.ts` vale `false` por defecto. Con eso `advise` con `strategy: 'grid'` devuelve `none` con código `grid_paused` y el motivo, sin armar plan (no cuenta como señal emitida ni como rechazo). `pnpm backtest --strategy all` deja afuera el Grid; `--strategy grid` sigue disponible para estudiarlo.
- **Cómo se reabre:** solo con evidencia nueva, neta de costos (comisiones, funding y slippage), que lo justifique. Entonces se pone `enabled: true` por defecto y se actualiza esta sección.

## 3. Futures DCA (tendencia, TB-7)

**Cuándo:** régimen de tendencia confirmado de 4h, y solo **a favor**: long en alcista, short en bajista. Con lateral o dudoso no hay plan. Además (TB-32), **la tendencia diaria tiene que acompañar** (filtro Donchian de 50 días, ver sección 1): el long entra solo con tendencia diaria `alcista` y el short solo con `bajista`. Con la tendencia diaria en contra (`daily_trend_against`), sin ruptura (`daily_trend_none`) o sin lectura válida (`daily_trend_no_data`: sin días cerrados o el canal sin completar) no hay plan: es un "sin setup" con su motivo, no cuenta como señal ni como rechazo de `risk/`. El filtro se mira con el retroceso ya encontrado (así el "sin setup" cuenta setups que la tendencia diaria frenó). La lectura se toma en el último día UTC **cerrado** al momento de la decisión (a las 00:00 UTC exactas cuenta el día que acaba de cerrar; el día en curso nunca). Por qué: la tendencia diaria es la familia con evidencia sólida (`docs/research/TB-26-estrategias-capital-chico.md`) y el DCA a favor de la tendencia de 4h sin ella se ejecutaba también en tendencias cortas que se agotan.

**Entrada:** se arranca en un retroceso, nunca en cualquier momento. En velas de **1h** cerradas (parámetros en `src/config/dca.ts`):

- Alguna de las últimas 3 velas (la de confirmación incluida) toca la zona entre la EMA20 y la EMA50.
- La última vela cierra al alza (long) o a la baja (short).
- RSI(14) de la última vela, inclusive: long entre 40 y 50, short entre 50 y 60.

**Parámetros que arma (protección obligatoria):**

- **Órdenes DCA (TB-32): 2 fijas por defecto** después de la base (`minDcaOrders` 2, `maxDcaOrders` 2; antes eran de 2 a 5; el rango permitido sigue de 1 a 5). Es la variante que mejor dio en el backtest de TB-32: la única con expectativa > 0 también con costos x2; el resultado es no concluyente y va a papel ([Resultados de TB-32](https://ippo-team.atlassian.net/browse/TB-32)). Si el capital no alcanza para 2 (mínimos del par, peor caso o distancia al stop), la señal se rechaza y queda contada; no baja a 1. Con un rango configurado (`min` < `max`) se elige la mayor cantidad que cumpla a la vez los mínimos del par en cada orden, el peor caso y la distancia al stop. Con capital chico las órdenes de más solo agregan riesgo y comisiones (TB-26). **El mínimo de 1 es de Binance, confirmado por el CEO en la app:** el bot Futures DCA no acepta 0 órdenes DCA (si se pone 0, la app lo cambia a 1), así que no existe un plan de solo base + stop + TP.
- **Separación:** la orden k queda a k ATR(14) de 1h de la entrada (Price Deviation Multiplier 1), no a porcentajes fijos.
- **Margen:** la DCA 1 vale 1,5 × la base y cada siguiente, 1,5 × la anterior. El multiplicador va sobre el **margen en USDT**, como lo hace Binance. Tope duro 1,5: **nunca 2x**, eso es martingala.
- **Stop loss obligatorio:** el más lejano entre la EMA50 de 4h y el mínimo (long) o máximo (short) de las últimas 10 velas de 4h. Se rechaza si queda a menos de (última orden + 0,5 ATR) de la entrada, porque esa orden no se llenaría antes del stop. Se carga en Binance como **% desde la base**.
  - **Stop mínimo a 3% (TB-32, `minStopDistancePct`):** si ese stop queda a menos de 3% de la entrada, se **aleja** hasta 3% (nunca se acerca uno que ya está más lejos). El riesgo sigue en 2% del capital, así que la posición sale más chica; con el stop cerca, comisiones y deslizamiento pesan demasiado sobre el riesgo (a 3% los costos de ida y vuelta quedan en ~7% del riesgo o menos, TB-26). El 3% se mide **desde la entrada** (el precio de referencia de la base, no desde el promedio). Con órdenes DCA llenas el precio promedio baja y el stop queda más cerca de él, y las comisiones de entrada y salida de las órdenes de más pesan sobre el mismo riesgo: el ~7% de costos sobre el riesgo vale con una sola orden llena y **sube cuando se llenan más** (por eso se prueban 1 y 2 órdenes). Si con la posición más chica no se cumplen los mínimos del par (`min_notional`, `min_qty`), se rechaza como siempre y el rechazo queda contado.
- **Take profit: 1,5% sobre el precio promedio**, no un precio fijo: cada orden que se llena mejora el promedio y acerca el objetivo. El definitivo sale del backtest (comparar 1%, 1,5%, 2% y 3%). Que el TP se mida sobre el precio promedio sale de la fórmula oficial de Binance y falta verlo en la pantalla de la app.
  - **El TP se sigue contando con comisión taker en el DCA (TB-32).** TB-26 recomienda salir con órdenes límite (maker) para bajar costos, pero en el bot DCA de Binance el TP lo ejecuta el propio bot y no se puede asegurar que sea maker: esa mejora **no aplica al bot DCA**. Es distinta del simulador directo de TB-31 (operaciones sin bots de Binance), que sí usa maker. Si algún día se confirma en la app que el TP sale como límite, se revisa.
  - Ojo: % de precio no es % de ROI. El ROI depende del apalancamiento de cada plan: con 2x, un 1,5% de precio es ~3% de ROI (con 5x, ~7,5%).
- **Apalancamiento:** el mínimo necesario, hasta 5x (ver TB-11 en `docs/risk-and-goals.md`).
- **Peor caso** (todas las órdenes llenas y toca el stop, con comisiones): ≤ 5% del capital. Se calcula con lo que arma Binance desde los campos que se cargan (márgenes redondeados a 2 decimales, cantidades truncadas al `stepSize`). La base a mercado y el stop se cuentan con deslizamiento de 0,05% en contra (`slippageRate`). Cada orden tiene que cumplir `minQty` y `minNotional` del par. Si no hay una cantidad de órdenes que lo cumpla, se rechaza.
- **Redondeo:** la desviación y el Stop Loss % se escriben con 2 decimales de porcentaje (`fieldPctDecimals` = 4 decimales de fracción, 0.0296 = 2,96%). El stop se redondea hacia adentro (el % baja) y todo se calcula desde esos valores ya redondeados.

**Velas:** se rechazan las que tienen valores no finitos o incoherentes, las desordenadas o con un intervalo distinto, las desalineadas (1h a la hora, 4h a 00/04/08/12/16/20 UTC), la 4h que termina después de la última 1h (miraría el futuro) y la 4h vieja (que no es la última cerrada). Hacen falta al menos 200 velas de 1h y 60 de 4h.

**Recomendar cerrar cuando:** el régimen confirmado pasa a lateral, o a la tendencia contraria al lado (long con bajista, short con alcista), o el ADX(14) de 4h baja de 20. Con régimen dudoso no se cierra por régimen.

**Ejemplo (capital $20, SOLUSDT, long, tendencia diaria alcista):** entrada 151,59. El stop de la regla es 147,09 (2,97% de la entrada): queda a menos de 3% y se aleja a 3%, o sea Stop Loss % 3% y stop 147,04. El ATR de 1h es ~0,64. El asesor arma 2 órdenes DCA con apalancamiento 2x, y el peor caso es de ~1,00 USDT con deslizamiento (el tope es 1, el 5% de $20). Con $200 el mismo escenario también da 2 órdenes (es el máximo).

**Pendiente de confirmar en la app de Binance:** cuántos decimales acepta cada campo, si el TP es % de precio, si el Stop Loss % se mide desde la base, el mínimo por orden y cómo redondea el stop.

## Breakout de tendencia (TB-33)

Estrategia directa, sin bots de Binance: el bot arma la señal y el **CEO pone las órdenes a mano** (el bot nunca opera). Función pura `planBreakout` (`src/strategies/breakout/`); parámetros en `src/config/breakout.ts`. Cambiar cualquiera es una variante del protocolo de validación.

### Estado: archivado (TB-34)

El breakout está **archivado por configuración**: el bot no emite señales de breakout. El código (`planBreakout`) queda y el backtest lo puede estudiar con `--strategy breakout`.

- **Resultados de TB-34** ([ticket](https://ippo-team.atlassian.net/browse/TB-34)): la regla escrita antes de correr pedía superar al DCA en R (con costos normales y x2), drawdown menor a 30% y al menos 100 operaciones en todo el período. El **4h se descartó** (expectativa -0,028 R). El **1d** dio +0,216 R con drawdown de 7,2%, pero solo 28 operaciones: muestra insuficiente, **archivado**. El DCA de 2 órdenes sigue y va a papel.
- **Cómo se aplica:** `enabled` en `src/config/breakout.ts` vale `false` por defecto y `timeframe` vale `1d`. Con eso `advise` con `strategy: 'breakout'` devuelve `none` con código `breakout_archived` y el motivo, sin armar plan (no cuenta como señal ni como rechazo). `pnpm backtest --strategy all` lo deja afuera; `--strategy breakout` sigue disponible (el motor lo habilita al pedirlo).
- **Cómo se reabre:** solo con datos nuevos que den una muestra suficiente. Entonces se pone `enabled: true` y se actualiza esta sección.

**Regla** (velas cerradas de la temporalidad, 1d por defecto o 4h; el canal son las 20 velas anteriores a la última, sin incluirla):

- **Largo** si la tendencia diaria es `alcista` y el cierre de la última vela es **mayor** que el máximo del canal. **Corto** si es `bajista` y el cierre es **menor** que el mínimo. Un cierre igual no rompe. Con tendencia diaria `ninguna` (`no_daily_trend`; si todavía no hay lectura de la tendencia diaria, `sin_datos`, `advise` devuelve `none/daily_trend_no_data`), o sin ruptura o ruptura contra la tendencia (`no_breakout`), no hay señal. No depende del régimen de 4h: el régimen que ve `risk/` sale de la tendencia diaria, así un 4h `dudoso` no rechaza el breakout.
- Cada vela cerrada más allá del canal es un setup: si sigue rota en la vela siguiente y no hay nada abierto, vuelve a dar señal.
- Hacen falta 101 velas (ventana fija de `max(canal, calentamiento del ATR) + 1`; el ATR no depende de cuánta historia llegue). Con menos, `insufficient_candles`.

**Salida:** stop a 2 ATR(14) de la entrada y take profit fijo a **2R** (el doble de la distancia al stop). Ambos al `tickSize` hacia afuera, así el R:R en precios queda mayor o igual que 2 después de redondear. La cantidad la calcula `risk/` (riesgo 2% del capital, apalancamiento el mínimo necesario).

**Entrada límite con vencimiento:** orden límite al cierre de la vela de la señal (nunca peor que el cierre). Vale **una vela** de la temporalidad (`entryValidityCandles`): 4 horas a 4h, 24 horas a 1d. Si no se llenó, se cancela. Si antes de llenarse el precio cruza el stop, también se cancela; y en el backtest, si la vela abre del otro lado del stop, la orden se cancela (decisión del CEO).

**Ejemplo (SOLUSDT, 4h, capital $50, ilustrativo):**

```
🟢 LONG SOLUSDT · Breakout de tendencia (4h)
Tendencia diaria: alcista (canal de 50 días)
Ruptura: cerró en 151,59, arriba del máximo de 20 velas (149,80)

Configurar en Binance (Futuros USDⓈ-M, margen AISLADO)
1. Apalancamiento: 1x
2. Orden LÍMITE de compra: precio 151,59 · cantidad 0,14 SOL (≈ 21,22 USDT)
   Vence: 17:00 (hora de Asunción). Si no se llenó, cancelala.
3. Stop loss: STOP MARKET, disparo 144,95 (−4,38%), reduce-only, por último precio (Last)
4. Take profit: orden LÍMITE de venta reduce-only en 164,87 (+8,76%), apenas se llene la entrada

Pérdida si toca el stop: ≈ 0,96 USDT (presupuesto 2% de 50) · R:R 2,0
Liquidación estimada: — (1x)
Si antes de llenarse el precio cruza 144,95, cancelá la orden.
```

Para que el resultado real se parezca al backtest: el TP tiene que ser una orden **límite reduce-only** (el TP/SL adjunto del formulario sale a mercado, taker, y paga 0,03% más del notional) y el stop se dispara por **último precio (Last)**, no por Mark. El backtest usa maker en el TP y el último precio.

**Una sola operación a la vez:** la orden pendiente y la posición abierta ocupan el único lugar (sección 5). El mensaje de Telegram lo arma el notificador en otro ticket; el plan ya trae todos los campos. El backtest del breakout es TB-34.

## Tendencia de 1h con retroceso (TB-40, TB-43)

Estrategia propia del CEO para BTCUSDT, de operación directa (sin bot de Binance, el CEO pone las órdenes): el **régimen de 1h** (EMAs y ADX sobre velas de 1h cerradas) fija la dirección, la entrada se busca en 15m con el cruce del RSI a favor, y el stop va por ATR (variante A) o bajo el último **swing confirmado** (variante B). Función pura `planTrendPullback` (`src/strategies/trend-pullback/`); parámetros en `src/config/trend-pullback.ts` y `src/config/hourly-regime.ts`, con su riesgo propio (1% por operación, 5x, pérdidas seguidas y pérdida diaria de 3%). Por ahora solo se prueba en el backtest (`pnpm backtest --strategy trend`, ver `docs/backtest.md`); el bot en vivo no la emite. Las reglas completas están en `docs/strategies/tendencia-btc/` (`estrategia.md`) y la hipótesis en `docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md`.

## Grid de 1h (TB-40, TB-44)

Estrategia propia del CEO para BTCUSDT: un Futures Grid neutral sobre el rango de las últimas 24 o 48 velas de 1h (las variantes 3 y 4 de la hipótesis de TB-40). **No es el Grid de 4h** de la sección 2 (en pausa, con stops por precio y parámetros propios en `src/config/grid.ts`): este sale por el resultado del grid. Función pura `planHourlyGrid` (`src/strategies/grid-hourly/`); parámetros en `src/config/grid-hourly.ts` (cada uno explicado; cambiarlos es otra variante del protocolo) y riesgo propio en `src/config/intraday.ts`, el mismo de la tendencia de 1h. Por ahora solo se prueba en el backtest (`pnpm backtest --strategy grid1h`, ver `docs/backtest.md`); el bot en vivo no la emite.

### Estado: archivado (TB-44)

El grid de 1h está **archivado**: el backtest lo descartó con las dos variantes (24 h: t −4,81, expectativa −0,316 R; 48 h: t −4,19, expectativa −0,316 R). El código (`planHourlyGrid`) queda y el backtest lo puede seguir corriendo con `--strategy grid1h`. Nota de la decisión: [TB-44, grid de 1h archivado](decisions/2026-12-11-tb-44-grid-de-1h-archivado-pierde-de-forma-consistente.md).

**Cuándo hay plan.** Se decide en cada cierre de 1h, en este orden:

1. **Régimen de 1h `grid`:** ADX de 1h menor que 20 (`src/regime/hourly.ts`). Si no, no hay setup.
2. **Rango:** piso = mínimo de las últimas 24 o 48 velas de 1h (la de la decisión incluida), redondeado hacia abajo al tick; techo = máximo, hacia arriba.
3. **Ancho** `(techo − piso) ÷ piso` entre 1,5% y 6%, extremos incluidos (`minRangeWidth`, `maxRangeWidth`).
4. **Cierre de la vela de la decisión estrictamente dentro** del rango (`piso < cierre < techo`).
5. **Grillas:** desde el máximo que permite la separación (hasta 50) hasta 4, de a una menos. Los niveles y la separación revisada son los del Grid de 4h (`src/strategies/grid-neutral/levels.ts`: una sola regla de niveles): separación mínima de 0,40% del techo y ganancia por grilla en el techo mayor que 2 veces la comisión maker (0,02%). Con menos de 4 grillas se descarta con el último motivo (`grid1h:range_too_narrow` o `grid1h:low_profit`).
6. **Cantidad por orden:** la mínima del par, `max(minQty, ceil(minNotional ÷ piso))` al `stepSize`; igual para todas las grillas.
7. **Apalancamiento** = nocional de las órdenes de compra (cantidad por la suma de los niveles de abajo) ÷ capital del grid, hacia arriba, con mínimo 1x. Si pasa de 5x se prueba con una grilla menos; si ninguna pasa, `grid1h:max_leverage`. **No hay chequeo de liquidación:** el grid no tiene stop por precio y el stop por resultado salta mucho antes.

**Capital del grid:** todo el capital realizado del momento (`capitalFraction` 1, compuesto). **Una sola posición a la vez**, y el límite diario es el de `risk/` (3 pérdidas seguidas o −3% en el día UTC).

**Cómo sale.** Por el **resultado total del grid** (ganancias realizadas netas de comisión maker, más el inventario a precio de mercado, más el funding), no por un precio:

| Salida | Cuándo |
| --- | --- |
| Stop (`stop`) | Resultado ≤ −1,5% del capital del grid (es el 1R) |
| Take profit (`take_profit`) | Resultado ≥ +3% del capital del grid |
| Fuera de rango (`out_of_range`) | Una vela de 15m cierra por encima del techo o por debajo del piso (la mecha no cuenta) |

Las salidas son a mercado, con deslizamiento y comisión taker. Si una vela abre ya pasado el umbral, el stop sale al precio de apertura y el take profit al precio en que el resultado llega a +3%, sin la mejora del salto. Las reglas de simulación (qué recorrido de la vela manda) están en `docs/backtest.md`.

**Riesgo del plan** (`summarizeHourlyGridPlan`, `src/risk/summarize-grid-hourly.ts`): ver `docs/risk-and-goals.md`.

## 4. La señal

Cada señal que sale por Telegram lleva:

- Par, régimen, herramienta (Grid neutral o DCA long/short).
- **Por qué sí** (✅), **precauciones** (⚠️) y **por qué no** (❌), con una frase en español cada una, y un puntaje de confianza de 0 a 100. Ninguna señal sale sin al menos 3 razones a favor y la lista de riesgos.
- Pérdida máxima en USDT si toca el stop.
- Bloque **"Configurar en Binance"** con los campos en el mismo orden que la app, listo para copiar.
- **Señal directa (breakout, TB-33):** en vez de un bot, el bloque lleva las órdenes sueltas: apalancamiento, orden **límite** de entrada con precio, cantidad y hora de vencimiento (en `America/Asuncion`), stop loss `STOP MARKET` reduce-only por último precio, take profit como orden **límite** reduce-only, la pérdida si toca el stop, el R:R, la liquidación y el aviso de cancelar la entrada si el precio cruza el stop antes de llenarse.
- Botones "Lo abrí" / "Lo ignoré" para el registro.

## 5. Seguimiento

Binance no tiene una API pública para crear ni leer los Futures Grid y Futures DCA, así que el CEO avisa cuando abre o cierra uno (`/abierto`, `/cerrado` en Telegram). El bot vigila el régimen de cada bot abierto y avisa cuando conviene cerrarlo. Un solo bot abierto a la vez mientras el capital sea menor a $50. Una operación directa del breakout también ocupa ese único lugar, desde que se pone la orden de entrada (pendiente o llena) hasta que se cierra o vence.

## 6. Cómo se aprueba una estrategia

En el backtest de 1–2 años (TB-16), con comisiones, funding y slippage:

- Se ajusta en el 70% de los datos y se valida en el 30% restante, sin tocarla.
- Expectativa positiva en el tramo de validación.
- Al menos 100 operaciones.
- Drawdown máximo < 30%.

El backtest vive en `src/backtest/` y se corre con `pnpm backtest` (guía en `docs/backtest.md`). Simula las dos estrategias con las mismas funciones que el bot y con reglas de llenado pesimistas:

- Lo decidido al cierre de una vela se ejecuta en la apertura de la siguiente, con deslizamiento y comisión.
- Una orden límite se llena solo si el precio la atraviesa; tocar el nivel no alcanza.
- Si el stop y el take profit caen en la misma vela, gana el stop.
- En el Grid, una vela hace como mucho un ciclo por intervalo y se toma el peor de los dos recorridos posibles.

Después, 4 semanas en papel (TB-17) con expectativa positiva y no peor que la mitad de la del backtest. Si una estrategia no pasa, no se usa con dinero real.

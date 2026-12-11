# Backtest

Guía para simular de 1 a 2 años el Grid neutral y el DCA con las mismas funciones que usa el bot (`strategies/`, `risk/`), con comisiones, funding histórico real y deslizamiento, y decidir con números si cada estrategia se aprueba (criterios en `docs/strategy.md`, sección 6). El diseño y sus razones están en `docs/design/TB-16-backtest.md`.

- **Qué necesita:** nada de key ni archivo de entorno, ni red, ni la base de Neon. Lee solo la caché local (`data/candles/candles.db`, ver `docs/candles.md`).
- **Qué produce:** tablas en la consola, un JSON en `data/backtest/` y el registro de variantes `data/backtest/variants.jsonl` (ignorados por git).

## Qué mide y qué no

- **Mide el sistema solo:** el backtest toma **todas** las señales que pasan `risk/`, sin elegir ninguna.
- **No mide las decisiones del CEO:** en papel y real el CEO elige qué señales tomar, y ese resultado puede ser mejor o peor. Eso se compara después, con las métricas de "todas" contra "tomadas" (cada operación marca si fue tomada; en el backtest todas lo son).

Esta aclaración sale en la consola y en el JSON (`whatItMeasures`).

## 1. Preparar los datos

Hacen falta velas de 1h, 4h y 1d, el funding histórico y los filtros de los pares. Las de 1d también las necesitan el DCA (TB-32) y el breakout (TB-33/TB-34; el de 1d además decide con ellas sus señales): deciden con la tendencia diaria del último día cerrado, calculada una vez por par al cargar los datos (`dailyTrends` en `SymbolData`), y sin días cerrados no hay plan. El backtest lee las velas desde `from − 1000 velas de 4h` (unos 167 días: la misma historia que carga el bot en vivo), el funding desde `from − 24 h` y las velas de 1d desde `from − 200 días` (`historyDays` de `src/config/trend.ts`: calentamiento del filtro de tendencia diaria, que necesita 51 días y deja el estado asentado). Con `--from 2024-12-01`:

```bash
pnpm candles:sync --from 2024-06-14
pnpm candles:sync --interval 1d --from 2024-05-15
pnpm funding:sync --from 2024-11-30
```

1. `candles:sync` con `--from` unos 170 días antes de la fecha de inicio del backtest (el uso completo está en `docs/candles.md`).
2. `candles:sync --interval 1d` con `--from` 200 días antes de la fecha de inicio (las velas diarias no se bajan por defecto).
3. `funding:sync` con `--from` un día antes. Baja el funding de cada par y, al final, sus filtros (`tickSize`, `stepSize`, `minQty`, `minNotional`) desde `exchangeInfo`.

Los tres usan los pares de `src/config/market.ts` si no pasás `--symbol`. Correrlos de nuevo es seguro: solo bajan lo que falta. El detalle de `funding:sync` está en `docs/candles.md`.

Si falta algo, `pnpm backtest` termina con error y dice qué comando correr y con qué fecha (`MissingCandlesError`, `MissingFundingError` o `MissingFiltersError`).

## 2. Correrlo

```bash
pnpm backtest --strategy all --symbol all --from 2024-12-01 --to 2026-11-30
```

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `--strategy` | `grid`, `dca`, `breakout` o `all` (`all` corre las estrategias habilitadas: hoy solo DCA; el Grid está en pausa y el breakout archivado). `trend` y `grid1h` tienen su propio lector y sus opciones (secciones "Tendencia de 1h" y "Grid de 1h"; `all` no las incluye) | obligatoria |
| `--symbol` | Un par en USDT (`SOLUSDT`) o `all` (los pares de `src/config/market.ts`). Todos los pares comparten una cuenta | obligatoria |
| `--from` | Primer día (`AAAA-MM-DD`, UTC) | obligatoria |
| `--to` | Último día, inclusive. Nunca pasa de la última vela de 4h cerrada | obligatoria |
| `--mode` | `study` (estudio completo) o `single` (una sola corrida) | `study` |
| `--dca-tp` | Take profit del DCA (fracción, por ejemplo `0.02`). Solo con `--mode single`. Se valida con los mismos límites que `src/config/dca.ts` | `dca.takeProfitPct` (0.015) |
| `--dca-orders` | Órdenes DCA: un número `n` (cantidad exacta, de 1 a 5; Binance no acepta 0 órdenes DCA: fija `minDcaOrders` y `maxDcaOrders` en `n`) o un rango `<min>-<max>` (por ejemplo `2-5`: el asesor elige la mayor cantidad en ese rango). Solo con `--mode single` y con el DCA entre las estrategias | 2 órdenes fijas (`minDcaOrders` 2, `maxDcaOrders` 2) |
| `--dca-min-stop` | Distancia mínima del stop a la entrada del DCA (fracción; `0` la desactiva). Solo con `--mode single` y con el DCA | `dca.minStopDistancePct` (0.03) |
| `--daily-filter` | `on` u `off`: el filtro de tendencia diaria del DCA. Solo con `--mode single` y con el DCA | `on` (`dca.dailyTrendFilter`) |
| `--grid-range` | Rango del Grid en velas de 4h (30 a 50). Solo con `--mode single` | `grid.rangeCandles` (40) |
| `--capital` | `fixed` o `ladder`. Solo con `--mode single` | `fixed` |
| `--breakout-timeframe` | `4h` o `1d`: la temporalidad de la señal del breakout. Vale en `study` y en `single`, porque elige la variante (no es un parámetro a optimizar). Da error si el breakout no está entre las estrategias. Correr 4h y 1d sobre el mismo período cuenta 2 variantes | `breakout.timeframe` (`1d`) |
| `--help`, `-h` | Muestra el uso y termina | |

**Grid en pausa (TB-28).** El Futures Grid neutral está pausado por configuración (`enabled: false` en `src/config/grid.ts`; ver `docs/strategy.md`, sección 2). `--strategy all` corre solo DCA. `--strategy grid` sigue disponible para estudiarlo: el motor habilita el Grid cuando se lo pide. `--grid-range` da error si el Grid no está entre las estrategias. Se reabre solo con evidencia neta de costos.

**Breakout archivado (TB-34).** `enabled: false` en `src/config/breakout.ts` (ver `docs/strategy.md`, sección "Breakout de tendencia"). `--strategy breakout` sigue disponible para estudiarlo: el motor lo habilita al pedirlo. `--breakout-timeframe` sigue igual (con `all`, solo si el breakout está habilitado).

- **Modo estudio** (el normal): el estudio completo de la sección 3. Con `--dca-tp`, `--dca-orders`, `--dca-min-stop`, `--daily-filter`, `--grid-range` o `--capital` da error.
- **Modo suelto** (`--mode single`): una sola corrida sobre `[from, to]` con la configuración, o con los valores que pases. Sirve para depurar o mirar un caso:

```bash
pnpm backtest --strategy dca --symbol SOLUSDT --from 2025-01-01 --to 2025-06-30 --mode single --dca-tp 0.02
```

**Ojo con el protocolo (sección 7 de esta guía):** cada corrida, de cualquier modo, es una variante y se cuenta en `variants.jsonl`. Ese ejemplo es solo de sintaxis: copiarlo suma una variante que ninguna hipótesis previó. Las corridas que valen para decidir son las de la hipótesis de TB-32 (`docs/validation/hypotheses/`), con **su período y su TP**: copiá los comandos de ahí. Correr el DCA sin `--dca-orders` (con 2 órdenes fijas y el resto de la config) es **otra variante**, distinta de las de la hipótesis.

Las tres variantes que se corren (la 2, de 0 órdenes DCA, no se corre: Binance exige al menos una orden), una corrida por comando, con el período y el TP de la hipótesis; **la hipótesis se commitea antes de correrlas**:

```bash
# base: el DCA de antes (2 a 5 órdenes, sin stop mínimo, sin filtro diario)
pnpm backtest --strategy dca --symbol all --from 2024-12-01 --to 2026-11-30 --mode single --dca-tp 0.03 --dca-orders 2-5 --dca-min-stop 0 --daily-filter off
# ajustadas (filtro diario y stop mínimo de 3%, por defecto)
pnpm backtest --strategy dca --symbol all --from 2024-12-01 --to 2026-11-30 --mode single --dca-tp 0.03 --dca-orders 1
pnpm backtest --strategy dca --symbol all --from 2024-12-01 --to 2026-11-30 --mode single --dca-tp 0.03 --dca-orders 2
```

**Qué muestra el modo suelto.** La corrida con los costos normales y la misma con costos de estrés ×2 (`backtest.stressCostMultiplier`, como la validación del estudio): la tabla "Con costos de estrés" de la consola muestra n, Exp. USDT y Exp. R; la significancia (t) con esos costos está solo en el JSON (`costsX2.significance`). También cuenta los "sin setup" por la tendencia diaria (`noSetups` en el JSON; "Sin setup por la tendencia diaria" en la consola): `daily_trend_against` (en contra), `daily_trend_none` (no hubo ruptura del canal) y `daily_trend_no_data` (sin días cerrados o canal sin completar tras un hueco). No son señales emitidas ni rechazos de `risk/`; se cuenta una por cada vela de 1h con el retroceso ya encontrado, así que una misma oportunidad puede sumar varias horas. Con `--daily-filter off` quedan en cero.

Códigos de salida: **0** si terminó (aunque una estrategia no se apruebe); **1** si hay un argumento inválido, faltan datos o el período es demasiado corto para partirlo en 70/30 (hace falta al menos un día en cada tramo).

## 3. El estudio

1. **Corte 70/30.** `corte = from + 70% de (to − from)`, redondeado hacia abajo a las 00:00 UTC. Optimización: el 70% más viejo. Validación: el 30% más nuevo. La validación arranca con la cuenta nueva ($50, sin estado de riesgo) y usa las velas anteriores como historia.
2. **Optimización** (corrida fija, solo el tramo de optimización, cada estrategia sola). Se prueban dos parámetros, uno por estrategia:
   - DCA, `takeProfitPct`: 1%, 1,5%, 2% y 3% (`dcaTakeProfitCandidates`).
   - Grid, `rangeCandles`: 30, 40 y 50 (`gridRangeCandidates`).
3. **Elección por meseta.** El puntaje de cada valor es el promedio de la expectativa por operación (USDT) del valor y de sus vecinos en la lista. Se elige el mayor puntaje entre los valores con **30 operaciones o más**. Si empatan, gana el valor por defecto de la config. Si ningún valor llega a 30, no se elige por meseta: queda el valor por defecto y se marca `lowSample`.
4. **Validación**, una sola vez y con los valores elegidos, con costos normales y con **costos ×2** (comisiones y deslizamiento multiplicados por `stressCostMultiplier`; los planes se arman con los costos normales, así que son las mismas señales con una ejecución más cara). Si hay más de una estrategia habilitada (por ejemplo, `--strategy all` con el breakout habilitado en la config corre DCA y breakout y suma la corrida combinada de los dos; con los defaults `all` corre solo DCA), se suma una corrida **combinada** (las estrategias comparten la cuenta).
5. **Corrida fija, sin pausa.** Las corridas del estudio usan $50 constantes: `stage_drawdown` no se puede disparar. El informe dice en qué fecha se habría pausado el bot (`stageDrawdownWouldPauseAt` en el JSON; "Caída de la etapa" en la consola).
6. **Escalera**, sobre **todo el período** y con los valores elegidos. Es informativa: no decide la aprobación. El plan de cada señal se arma con el capital realizado actual. Etapa 1: $50 hasta llegar a $75. Etapa 2: el capital realizado al cruzar la meta (sin depósito), hasta $100. La pausa por `stage_drawdown` salta con una caída del 30% desde el inicio de la etapa (en la etapa 1, a $35). Termina con `goal_reached` (llegó a $100), `paused` (`risk/` devolvió `stage_drawdown`: no se toman más señales y la corrida termina cuando cierra lo abierto) o `end_of_data`.
7. **Veredicto**, por estrategia: **APROBADA** si cumple las tres condiciones; si no, `NO (...)` con la que falla:

   | Condición | Cómo se mide |
   | --- | --- |
   | Expectativa positiva | Expectativa en USDT de la validación (costos normales) mayor que 0 |
   | Drawdown | Menor que 30% (`maxDrawdownForApproval`) en la corrida de optimización con el valor elegido **y** en la de validación |
   | Operaciones | Optimización (valor elegido) más validación: 100 o más (`minTradesForApproval`) |

   La columna de costos ×2 se muestra para comparar; no entra en el veredicto. La combinada no lleva veredicto.

Los valores de `backtest` salen de `src/config/backtest.ts`.

## 4. Reglas de llenado (pesimistas)

Todo lo decidido al cierre de una vela de 1h se ejecuta en la **apertura de la siguiente**. En el cierre de 4h también se evalúa si cerrar un bot abierto (`shouldCloseGrid`, `shouldCloseDca`); el cierre se ejecuta en la apertura siguiente. El Grid se evalúa solo en los cierres de 4h; el DCA, en cada cierre de 1h.

- **Entrada a mercado** (la base del DCA): precio de apertura con el deslizamiento en contra (`risk.slippageRate`) y comisión taker (`risk.takerFeeRate`). Las DCA y el stop se calculan con ese precio real de la base.
- **Órdenes límite** (la grilla y las DCA, comisión maker `grid.makerFeeRate`): se llenan solo si el precio las **atraviesa** (compra: `low` por debajo del nivel; venta: `high` por encima). Tocar el nivel no alcanza.
- **Stops:** se disparan al **tocar** el nivel y salen a mercado, con deslizamiento y comisión taker. Si la vela abre más allá del stop, se sale en la apertura.
- **DCA, stop y TP en la misma vela:** gana el stop. Si el stop se toca, antes se llenan las DCA pendientes que están entre el precio y el stop. En la vela en que se llena una orden (la base incluida), el TP no se evalúa. El TP sale con comisión taker y sin deslizamiento, igual que supone `risk/`.
- **Grid, varios niveles en una vela:** se simulan los dos recorridos posibles (apertura→máximo→mínimo→cierre y apertura→mínimo→máximo→cierre) y se queda el de menor patrimonio. Cada intervalo hace como mucho un ciclo por vela.
- **Cierres programados** (`close_signal`, `out_of_range`, `adx_trend`) y el fin del período (`end_of_data`, al cierre de la última vela): a mercado, con deslizamiento y comisión taker.
- **Funding:** se cobra (o paga) con las filas reales de `fundingRate`, sin suponer 8 h: `− posición firmada × precio de marca × tasa`. Un largo paga con tasa positiva. Si la fila no trae precio de marca, se usa la apertura de esa hora (`fundingMarkFallbacks`). La tasa que ven las decisiones es la última **liquidada** hasta ese momento (sin ninguna, 0).
- **Liquidación (DCA):** si el precio de salida llega a la liquidación estimada (salvo en el TP), la pérdida bruta se corta en el margen puesto, las comisiones y el funding se suman aparte, y el motivo de salida pasa a `liquidation`.

Motivos de salida: DCA: `take_profit`, `stop`, `liquidation`, `close_signal`, `end_of_data`. Grid: `stop_bottom`, `stop_top`, `out_of_range`, `adx_trend`, `end_of_data`.

Los huecos de velas: si la ventana de una evaluación cruza un hueco de 1h, de 4h o de 1d (este último, del breakout), no se evalúa y queda como `skipped_gap` (no cuenta como señal).

### Operación directa (sin bot)

- **Entrada con orden límite (la del breakout):** se evalúa en la misma vela en que se pone y en las siguientes. Se llena solo si el precio la atraviesa (`low < precio` en un largo, `high > precio` en un corto; tocarla no alcanza), al precio de la límite y con comisión maker. Si no se llena, queda pendiente y no abre nada hasta que vence en `validUntil` (ver "Vencimiento"). Si la vela abre ya más allá de la límite (compra límite por encima de la apertura, venta por debajo, o gap a través), se ejecuta en el acto: se llena a la apertura como taker, con deslizamiento y sin pasar de la límite. La cantidad es la fija del plan (`plan.quantity`, ver "Cantidad fija en la señal"). Si `risk/` rechaza, no se abre nada; que el take profit quede del lado correcto lo garantiza `planBreakout`, no `openDirect`.
- **Entrada a mercado (la tendencia de 1h, TB-43):** `entry: { type: 'market' }`. En la vela siguiente a la decisión se llena a la apertura, con deslizamiento en contra y comisión taker; nunca queda pendiente y `validUntil` no se usa. Si la vela abre en el stop o más allá, no se abre nada (`gap_through_stop`), como con la límite.
- **Funding:** histórico real mientras la posición está abierta (con tasa positiva el largo paga y el corto cobra). La directa no cobra la fila de la hora del llenado: se compara la hora de la fila, redondeada a la hora, con la de la apertura de la posición, y si coinciden esa fila no se cobra (la posición abre dentro de esa hora, no estaba abierta en la liquidación). Las filas siguientes sí.
- **Vela del llenado:** el stop de esa vela cuenta (pesimista) y el TP no se evalúa.
- **Stop:** sale a mercado, con comisión taker y deslizamiento. Si la vela abre más allá del stop (gap), sale en la apertura con deslizamiento. Si stop y TP se tocan en la misma vela, gana el stop.
- **Take profit:** es una orden límite real, así que lleva comisión maker y se llena solo si el precio lo atraviesa. Es distinto del DCA, que supone taker en el TP. Si la vela abre más allá del TP (gap a favor), se llena al precio del TP, sin mejora. Por las comisiones maker, una entrada límite que toca el stop da R ≈ −1,008 y no −1 exacto: entra con comisión maker, pero el stop sale taker y con deslizamiento, y esa diferencia supera lo que `risk/` descuenta en 1R.
- **Take profit a mercado (`takeProfitOrder: 'market'`, tendencia de 1h):** dispara al tocar el objetivo (`high >= TP` en un largo, `low <= TP` en un corto) y sale al precio del TP con deslizamiento en contra y comisión taker. Si la vela abre más allá del TP, sale igual al precio del TP con deslizamiento, sin la mejora de la apertura. El stop gana si caben los dos en la vela, y en la vela del llenado el TP no se evalúa. El breakout usa `takeProfitOrder: 'limit'`, con las reglas de arriba.
- **Liquidación:** igual que el DCA. Si la salida (stop, gap o cierre forzado) llega a la liquidación estimada por `risk/`, la pérdida bruta se corta en el margen y el motivo pasa a `liquidation`. El neto es bruto − comisiones + funding. El TP nunca es liquidación.
- **Resultado y R:** bruto, comisiones, funding y neto en USDT, y en R (neto ÷ riesgo planeado). 1R es `plan.riskUsdt`, la pérdida al stop que calcula `risk/` con el precio de la límite (incluye comisiones). Cierre forzado al final de los datos: a mercado al cierre de la vela, con deslizamiento.
- **Cantidad fija en la señal:** la cantidad sale de `calculatePositionSize` con el precio de la señal (la límite al cierre) y no se recalcula al llenarse. El riesgo real puede diferir un poco del 2% si la entrada se llena a otro precio.
- **Cancelación por el stop:** si una vela abre en el stop o más allá con la orden todavía sin llenar, la orden se cancela y no abre nada (`gap_through_stop`). Vale al ponerla y en cada vela pendiente.
- **Vencimiento:** la orden pendiente vence en la primera vela con `openTime >= validUntil`, antes de mirar el precio. Además, una orden pendiente cuyo `validUntil` es menor o igual que el cierre T vence **antes de decidir en T** y libera el lugar del par: así una ruptura en ese cierre se evalúa. Las que quedan pendientes al final del período cuentan como vencidas.
- **Hueco:** una orden que no se pudo poner por un hueco de velas (falta la vela siguiente a la decisión) se descarta y suma a `entriesDropped`.
- **Cuándo decide:** el breakout se evalúa solo al cierre de 4h o de 1d (según `--breakout-timeframe`), con `riskState.now` igual al cierre exacto del intervalo. Una orden pendiente ocupa el lugar del par.
- **Contadores:** `dataNotes.breakoutOrders` = `{ placed, filled, expired, cancelledGap }`.

### Opciones `live` del motor (modo papel, TB-35)

El modo papel no tiene un simulador aparte: en cada cierre de 1h recalcula la corrida con el mismo `runBacktest` sobre las velas en vivo (`src/tracking/replay.ts`). Para eso el motor acepta `RunSpec.live`, apagado por defecto: sin él, el resultado y el JSON del backtest son exactamente los de siempre y `pnpm backtest` no lo usa.

| Opción de `RunSpec.live` | Qué cambia |
| --- | --- |
| `recordAdvice` | Guarda cada evaluación de `advise` que no fue "sin setup" (aprobada, rechazada por la estrategia o por `risk/`) y cada hueco saltado, con su plan o motivo, el régimen, la tendencia diaria y el precio de decisión (cierre de la vela de 1h en T). Salen en `RunResult.live.advice` |
| `keepOpenAtEnd` | No cierra lo abierto al final del período con `end_of_data`: lo devuelve en `RunResult.live` (`open` con su marca a mercado, `scheduledEntries` y `scheduledCloses` que se ejecutan en la apertura siguiente, `droppedEntries`, `todayResults` y `realizedCapital`) |

Con `live`, `BacktestTrade.entryPrice` trae el llenado simulado de la base (DCA) o de la entrada (directa). Una señal aprobada se une con su operación por `(par, estrategia, decidedAt = T)`: `BacktestTrade.decidedAt` es el cierre T en que se decidió (la operación abre en la apertura siguiente, así que `openedAt` es otro instante).

Los datos en vivo se arman con la misma fórmula de historia que la caché (`historyRange` en `src/backtest/assemble.ts`, que no importa SQLite): por eso un backtest del mismo período con la caché tiene que dar las mismas operaciones que el papel. El bot en vivo sigue 1h, 4h y 1d.

## 5. Cómo leer el resultado

### Tabla de consola

Secciones, en orden: "Qué mide y qué no"; Optimización (cada valor con n, % de aciertos, expectativa, meseta y el elegido); Validación; "Caída de la etapa (corrida fija)"; "Significancia"; "Breakout: todo el período (corrida continua)" (solo con breakout); Señales; Escalera (etapas, fechas y motivo de fin); y al final la ruta del JSON.

Columnas de la validación:

| Columna | Qué es |
| --- | --- |
| `n` | Operaciones (un bot, desde que se abre hasta que se cierra) |
| `Aciertos` | % con neto mayor que 0 |
| `Ganancia prom.` / `Pérdida prom.` | Promedio de las ganadoras y de las no ganadoras (USDT) |
| `Exp. USDT` / `Exp. %` / `Exp. R` | Expectativa por operación: en USDT, en % del capital de la señal y en múltiplos del riesgo del plan (1R = `maxLossUsdt`) |
| `PF` | Profit factor; `sin pérdidas` si no hubo ninguna |
| `DD` | Drawdown máximo, medido sobre el patrimonio al cierre de cada vela de 1h |
| `Racha` | Racha más larga de operaciones seguidas sin ganancia |
| `Comisiones` / `Funding` | Totales en USDT; el funding va con signo (positivo cobrado) |
| `Exp. USDT x2` | Expectativa con costos ×2 |
| `Veredicto` | `APROBADA` o `NO (...)` |
| `Nota` | `sin significancia` si n es menor que 30 |

La sección de señales cuenta cada evaluación con setup: emitidas, tomadas, huecos saltados y rechazos por código (`grid:...`, `dca:...`, `risk:...`). Un mismo retroceso del DCA que se cumple dos horas seguidas suma dos veces. También dice cuántos planes salieron con el mínimo de grillas o de órdenes DCA con $50, y cuántas señales tomadas no se abrieron (`entriesDropped`: la base quedó en cantidad 0, faltaba la vela por un hueco o terminó el período).

### JSON

`assumptions.configs.<estrategia>.enabled` es el valor de la config en vivo, no el de la corrida; las estrategias corridas están en `params.strategies`. Vale igual para el Grid.

**Breakout (TB-34).** El informe suma las secciones del breakout: una fila con la temporalidad en lugar de la optimización (no hay candidatos: una sola corrida), la validación con costos normales y ×2, la aprobación y la línea "Órdenes del breakout: puestas, llenas, vencidas, canceladas por el stop". Todo el período es una **corrida continua** del breakout sobre `[from, to)` (capital fijo, costos normales y ×2), sin cortar en el 70/30: no hay parámetros elegidos en la optimización, así que es legítimo. El t que decide (`significance.breakout.fullPeriod`) y el drawdown salen de esa corrida; el drawdown es el del patrimonio valuado al mercado al cierre de cada vela de 1h, la misma definición que `--mode single` y que la referencia del DCA. Se publica en el JSON como `breakoutFullPeriod`, con `base` y `costsX2` (cada uno con n, % de aciertos, expectativa en USDT y en R, y drawdown máximo), `orders` y `trades` (de la corrida con costos normales, para auditar el t) y `drawdownRule`; en la consola es la sección "Breakout: todo el período (corrida continua)". Esa corrida es interna del estudio y no suma variantes. `optimization.breakout` (un arreglo de un solo elemento, no un objeto) trae sus `orders`, sus `trades` y su versión con costos ×2. La aprobación de la sección 6 sigue pidiendo drawdown menor al máximo en cada tramo por separado. Si la corrida incluye el breakout, las "Variantes probadas" muestran también `breakout`. Con `--strategy all` y el breakout habilitado en la config se suma la corrida combinada de DCA y breakout (comparten la única posición). Motivos de salida del breakout: `take_profit`, `stop`, `liquidation`, `end_of_data`.

Se guarda en `data/backtest/<AAAAMMDD-HHmmss>-<strategy>-<symbol>.json` (hora UTC de la corrida, `symbol` en minúsculas; la carpeta se crea sola) en una sola línea. Campos principales (`schemaVersion: 1`):

| Campo | Qué tiene |
| --- | --- |
| `createdAt`, `command` | Cuándo se corrió y los argumentos |
| `whatItMeasures` | La aclaración de "Qué mide y qué no" |
| `assumptions` | `filters` por par (con `fetchedAt`), `costs`, `configs` (`grid`, `dca`, `breakout`, `risk`, `regime`, `backtest`) y `fillRules` |
| `data.<par>` | `historyFrom`, cantidad de velas (`candles1h`, `candles4h`, `candles1d`), `candleGaps` (`1h`, `4h` y `1d`: un hueco diario deja la tendencia en `ninguna`), `fundingRows`, `fundingGaps` y `fundingMarkFallbacks` |
| `split`, `optimization`, `validation`, `ladder`, `approval` | Solo en modo estudio. `optimization.chosen` lleva los valores elegidos y `lowSample`; `validation.<estrategia>` lleva `base` y `costsX2`; `approval.<estrategia>` lleva cada condición, `trades` y `pass` |
| `run` | Solo en modo suelto: la corrida |

Cada corrida (`RunReport`) trae: `params`, `capitalMode`, `period`, `endReason`, `finalCapital`, `metrics` (`all`, `byStrategy`, `bySymbol`, `byStrategySymbol`), `signals`, `planStats` (histogramas de grillas y de órdenes DCA, y cuántos con el mínimo), `dcaDetail`, `gridDetail` y `breakoutDetail` (operaciones por motivo de salida; en el DCA, histograma de órdenes llenas y cuántas tocaron el stop con todas llenas; `lossOverPlanned`: operaciones que perdieron más que el 1R del plan), `stageDrawdownWouldPauseAt`, `entriesDropped`, `stages` (solo la escalera), `trades` y `equityDaily` (un punto por día). Cada operación guarda su resumen, no cada llenado del Grid.

Huecos: `candleGaps` y `fundingGaps` dicen dónde faltan datos. En un hueco de funding no se cobra nada, que es lo optimista: si hay muchos, desconfiá del resultado.

## Grid de 1h (TB-40, TB-44)

Las variantes 3 y 4 de la hipótesis de TB-40: un grid neutral sobre el rango de las últimas 24 o 48 velas de 1h de BTCUSDT. Corre en el mismo **motor intradía** que la tendencia (`src/backtest/intraday-core.ts`: reloj de 5m, un solo lugar, capital compuesto de 100 USDT, límite diario de `risk/`), con la estrategia `runGridHourlyBacktest` (`src/backtest/intraday-grid-hourly.ts`). No es el Grid de 4h (en pausa, `--strategy grid`). Las reglas están en `docs/strategy.md` (sección "Grid de 1h"); el diseño, en `docs/design/TB-44-backtest-grid-1h-btc.md`; la hipótesis, en `docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md`.

```bash
pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 24 --from 2021-01-01 --to <AAAA-MM-DD>
pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 48 --from 2021-01-01 --to <AAAA-MM-DD>
```

- `--grid-window 24|48` es obligatoria (cualquier otro valor da error) y fija el rango en velas de 1h. Cada corrida cuenta como **una variante `grid1h`** en el protocolo de la sección 7, aparte de `grid` (24 y 48 sobre el mismo período suman 2). Esas 2 variantes `grid1h` son parte de las 4 que prevé la hipótesis de TB-40, junto con las 2 de la tendencia (A y B).
- `--symbol` es un solo par en USDT (`all` da error). `--to` es inclusivo y se recorta a la última vela de 5m de la caché.
- No admite `--mode`, `--capital`, `--trend-variant` ni las opciones del DCA, el Grid de 4h (`--grid-range` incluida) y el breakout. `--grid-window` da error sin `--strategy grid1h`. `--strategy all` no incluye `grid1h`.
- La corrida es siempre continua y con capital compuesto, con costos normales y con costos ×2 sobre las mismas señales.

**Datos que necesita** (velas de 5m, 15m, 1h y 1d, funding y filtros; no hacen falta las de 4h). Los mismos que la tendencia, salvo que acá el 15m y el 5m empiezan en `--from` y el 1h necesita 1000 velas (unos 42 días) de calentamiento para el ADX. Para `--from 2021-01-01`:

```bash
pnpm candles:sync --symbol BTCUSDT --interval 1h --from 2020-11-19
pnpm candles:sync --symbol BTCUSDT --interval 15m --interval 5m --from 2021-01-01
pnpm candles:sync --symbol BTCUSDT --interval 1d --from 2020-06-15
pnpm funding:sync --symbol BTCUSDT --from 2020-12-31
```

Si ya bajaste los datos de la tendencia con esas fechas, alcanzan (empiezan antes). Si falta algo, el comando termina con el error y dice qué correr y con qué fecha.

**Cómo se simula** (reglas fijadas por la hipótesis y por las decisiones del CEO en el diseño):

- **Decide en cada cierre de 1h**, con el régimen de 1h (ADX menor que 20), el rango de las últimas 24 o 48 velas (la de la decisión incluida) y el cierre estrictamente dentro del rango. Abre en la apertura de la vela de 5m siguiente; si esa apertura cae en el piso, en el techo o más allá, no abre (`open_out_of_range`).
- **Llenado:** como el Grid de 4h, las órdenes se llenan solo si el precio las **atraviesa**, con comisión maker, y cada vela de 5m simula los dos recorridos (apertura→máximo→mínimo→cierre y el inverso) con a lo sumo un ciclo por intervalo.
- **Salidas por PnL total del grid** (ganancias realizadas netas de maker, más el inventario a precio de mercado, más el funding), no por precio:
  - **stop** con PnL ≤ −1,5% del capital del grid (es el 1R);
  - **take profit** con PnL ≥ +3% del capital del grid;
  - **fuera de rango** (`out_of_range`) si una vela de 15m **cierra** por encima del techo o por debajo del piso: sale a mercado en la apertura de la vela de 5m siguiente. Una mecha fuera no cuenta.
  - **fin de datos** (`end_of_data`): al cierre de la última vela de 5m.
- **Cuando los dos recorridos de una vela difieren:** el stop sale si **cualquiera** lo toca (un TP seguido de un stop en el mismo recorrido cuenta como stop); el take profit solo si lo tocan **los dos**; entre dos salidas posibles se toma la de menor neto. Si no hay salida, la posición sigue con el estado del recorrido de menor patrimonio.
- **Precio de salida:** a mercado, con deslizamiento en contra y comisión taker sobre la posición. El **stop** y el **take profit** salen en el primer precio donde el PnL llega al umbral, calculado con el inventario que había en ese momento (dentro de una vela, entre llenado y llenado), con deslizamiento y taker sobre ese inventario. Si la vela abre ya con el PnL pasado el umbral: el stop sale al precio de apertura; el take profit, al precio en que el PnL llega a +3%, sin la mejora del salto.
- **Funding:** con las filas reales, a 5m. Una salida fuera de rango en la apertura de una hora de liquidación (00:00, 08:00, 16:00 UTC) paga esa fila: la posición estaba abierta.
- **Un solo grid a la vez.** Tras un stop o un take profit dentro de la última vela de 5m de la hora, ese mismo cierre de 1h puede abrir otro; tras un fuera de rango, no (el lugar sigue ocupado hasta la apertura; se cuenta `risk:max_open_bots`).
- **`risk/`:** el plan pasa por `evaluateSignal` con el riesgo propio de la tendencia y el grid (1% por operación, 3 pérdidas seguidas o −3% en el día UTC bloquean el resto del día, 5x). `cost_to_profit` se mide contra el take profit (+3% del capital del grid), no contra una vuelta de grilla como el Grid de 4h. No hay chequeo de liquidación.

**Qué mide el informe.** Con costos normales y ×2, en total y por año (año UTC del cierre; el último es parcial):

- cantidad de grids, % de aciertos, expectativa en USDT y en R, profit factor (USDT y R), peor racha, comisiones y funding;
- **cerrados por motivo:** `take_profit`, `stop`, `out_of_range` y `end_of_data`;
- **resultado total en %** (capital final contra inicial; por año, la suma de netos del año sobre el patrimonio al inicio del año) y **resultado promedio en %** por grid (neto sobre el capital del grid), duración promedio en horas;
- drawdown máximo sobre el patrimonio valuado a mercado (cada 15m), `t` y operaciones necesarias.

**Descartes**, en total y por año (año UTC de la decisión; los huecos con el grid abierto, el del instante del hueco). Las aperturas canceladas (`open_out_of_range`) o caídas (`entries_dropped`) se cuentan por año del instante donde pasan; la señal de la decisión sigue como tomada (no mira el futuro): menos de 4 grillas (`grid1h:range_too_narrow`, `grid1h:low_profit`), apalancamiento mayor que 5x (`grid1h:max_leverage`), apertura fuera del rango (`open_out_of_range`), costos sobre la ganancia (`risk:cost_to_profit`), límite diario (`risk:daily_losses`), lugar ocupado (`risk:max_open_bots`), huecos de datos (`skipped_gap`, `entries_dropped`, `open_trade_gaps_5m`, `open_trade_gaps_15m`) y el resto por código. Los "sin setup" (`regime_not_grid`, `range_width_out`, `close_outside_range`, `insufficient_candles`) se informan aparte. Con 100 USDT y el mínimo de cantidad de BTCUSDT, un precio alto dispara `grid1h:max_leverage`: es lo esperado, y por eso se cuenta por año. Los rangos de 1,5% a unos 1,63% de ancho pasan el chequeo de ancho pero nunca abren (con 0,40% de separación entran menos de 4 grillas): salen como `grid1h:range_too_narrow`.

**Informativo, sin veredicto:** la franja de 09 a 23 h de Asunción (`context.inSchedule`), el tramo de validación (desde `from` + 70% del período, a las 00:00 UTC) y la fecha en que `stage_drawdown` habría pausado (`stageDrawdownWouldPauseAt`).

**Cómo leer el veredicto.** Es el de la tendencia (`intradayVerdict`), sobre la corrida de costos normales. Cinco condiciones: expectativa en R mayor que 0; profit factor mayor que `minProfitFactor` (1,3, `src/config/grid-hourly.ts`); t mayor que `minTStatistic` con `n` suficiente (concluyente, sección 7); al menos `minTradesForApproval` operaciones; y drawdown menor que `maxDrawdownForApproval`. Resultado:

| Resultado | Cuándo |
| --- | --- |
| `descartada` | La expectativa en R es negativa |
| `aprobada` | Pasan las cinco |
| `no concluyente` | Falla la significancia o la cantidad de operaciones (no hay ventaja demostrada: no habilita dinero real) |
| `no aprobada` | Falla otra condición |

**Salida:** el informe en la consola (qué mide, datos, variantes, resultado total y por año, costos ×2, descartes, informativo, veredicto y la ruta del JSON) y el JSON `data/backtest/<AAAAMMDD-HHmmss>-grid1h-<24|48>-<par>.json` (una línea, `schemaVersion: 1`, `kind: 'grid1h'`). Además de lo común con la tendencia, trae `rangeWindowHours`, `base` y `costsX2` (cada uno con `total` y `byYear`, ambos con `byExit`, y además `discards`, `noSetups`, `dataNotes`, `gapSkips`, `finalCapital` y `stageDrawdownWouldPauseAt`), `informative`, `verdict`, `grids` (cada grid con su `context`: apertura en Asunción, ADX de 1h, rango, ancho, niveles, apalancamiento, tendencia diaria, ATR de 1h, funding, llenados, ciclos y duración) y `equityDaily` (un punto por día UTC). La línea de la variante va a `variants.jsonl` con `strategies: ['grid1h']` y `params.gridWindowHours`.

## Tendencia de 1h (TB-40, TB-43)

Es otro motor y otro comando: el **motor intradía** (`src/backtest/intraday-engine.ts`, `runTrendBacktest`) recorre el reloj de 5m, decide al cierre de cada vela de 15m con la lectura de la última vela de 1h cerrada (el **régimen de 1h**), entra a mercado en la apertura de la primera vela de 5m posterior, simula las salidas con velas de 5m y lleva una sola operación a la vez con **capital compuesto** (sin escalera ni pausa). Las reglas están en `docs/strategies/tendencia-btc/` y en `docs/strategy.md`; el diseño, en `docs/design/TB-43-backtest-tendencia-btc.md`; la hipótesis, en `docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md`.

```bash
pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant a --from 2021-01-01 --to <AAAA-MM-DD>
pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant b --from 2021-01-01 --to <AAAA-MM-DD>
```

- `--trend-variant a` usa el stop por ATR y `b` el stop por **swing confirmado**. Es obligatoria y cada una cuenta como una variante de `trend` en el protocolo de la sección 7 (A y B sobre el mismo período suman 2).
- `--symbol` es un solo par en USDT (`all` da error). `--to` es inclusivo y se recorta a la última vela de 5m de la caché.
- No admite `--mode`, `--capital` ni las opciones del DCA, el Grid y el breakout; y `--trend-variant` da error sin `--strategy trend`. `--strategy all` no incluye `trend`.
- Con costos normales y con costos ×2, sobre las mismas señales.

**Datos que necesita** (velas de 5m, 15m, 1h y 1d, funding y filtros; no hacen falta las de 4h). Para `--from 2021-01-01`:

```bash
pnpm candles:sync --symbol BTCUSDT --interval 15m --interval 1h --from 2020-11-01
pnpm candles:sync --symbol BTCUSDT --interval 1d --from 2020-06-15
pnpm candles:sync --symbol BTCUSDT --interval 5m --from 2021-01-01
pnpm funding:sync --symbol BTCUSDT --from 2020-12-31
```

Si falta algo, el comando termina con el error y dice qué correr. **Salida:** el informe en la consola (qué mide, datos, variantes, resultado total, por año, costos ×2, descartes, informativo y veredicto) y el JSON `data/backtest/<AAAAMMDD-HHmmss>-trend-<a|b>-<par>.json`; la línea de la variante va a `variants.jsonl` con `strategies: ['trend']`. Un resultado "no concluyente" no habilita dinero real.

## 6. Limitaciones conocidas

- **Sesgo de supervivencia:** los pares se eligieron hoy porque siguen vivos y líquidos. Los resultados son una cota optimista.
- **Filtros de hoy en todo el período:** `minNotional` y `tickSize` son los del último `funding:sync` (`fetchedAt` en el JSON), aunque los precios hayan sido otros. Responde a las reglas que va a encontrar el CEO hoy.
- **Último precio y no mark price para los stops:** Binance dispara los stops por mark price. La diferencia es chica en pares líquidos.
- **Ambigüedad dentro de la vela de 1h:** no se sabe el orden del máximo y el mínimo. Se toma el peor caso (stop primero, atravesar para llenar, el peor recorrido en el Grid).
- **Apalancamiento del grid de 1h:** se mide con el nocional de los N niveles de abajo del plan. Si la apertura cae cerca del piso, el lado corto real (las ventas de los niveles de arriba) puede pasar de 5x.
- **Liquidación:** en el DCA se revisa solo en el precio de salida. En el Grid no se modela: supone que el plan pasó por `risk/` (hasta 5x y liquidación a por lo menos 2 veces la distancia del stop).
- **Cobertura del funding:** `funding:sync` confirma la cobertura hasta 1 h antes de ahora. Una fila que Binance publique más tarde queda como hueco visible, no se inventa.
- **Tasa de funding de decisión:** la última liquidada, no la estimada del próximo cobro que usa el bot en vivo (`premiumIndex`). Puede cambiar algún rechazo `funding_extreme` o `cost_to_profit` en el borde.
- **Entrada en la apertura siguiente:** el CEO tarda minutos en cargar el bot; el deslizamiento ya lo cubre en parte.
- **Orden de los pares:** si dos pares dan señal en la misma vela, toma el único bot el primero de `src/config/market.ts`.
- **Sobreajuste:** hay solo siete variantes, meseta, `lowSample` y costos ×2, pero la validación se mira una sola vez; no la repitas ajustando parámetros. Toda prueba nueva sobre un tramo ya mirado sigue el protocolo de la sección 7.

## 7. Protocolo de validación (TB-29)

Para no sobreajustar sobre el mismo tramo (investigación en `docs/research/TB-26-estrategias-capital-chico.md`, sección 4), toda prueba cuyo resultado se use para decidir (una estrategia o un ajuste) sigue estas reglas:

1. **La hipótesis se escribe antes de mirar resultados.** Se copia `docs/validation/hypothesis-template.md` a `docs/validation/hypotheses/TB-<n>-<resumen>.md` (qué se cambia, qué se espera, período, pares, criterio de aprobación y variantes previstas) y se **commitea antes de correr**: git prueba el orden. Si hay que cambiarla después, es otra hipótesis.
2. **Cada variante probada queda contada.** Cada `pnpm backtest` que termina bien agrega una línea a `data/backtest/variants.jsonl` (ignorada por git, como todo `data/`) con la fecha, las estrategias, el modo, los pares, el período, los parámetros y cuántas variantes probó (`tried`): el estudio cuenta todos los candidatos de `dcaTakeProfitCandidates` y `gridRangeCandidates` (`src/config/backtest.ts`) y la corrida suelta, uno. El conteo es **por estrategia y por períodos que se superponen** (compartir un solo día ya cuenta), incluida la corrida actual, y sale en la consola y en el JSON (`variants`). Una corrida que falla no se cuenta.
3. **Ventaja real solo con t mayor al umbral** (`minTStatistic` en `src/config/validation.ts`, hoy 3; Harvey, Liu y Zhu, RFS 2016). El informe calcula `t = media / (desvío / √n)` sobre el resultado por operación **en R** (neto / riesgo del plan, igual que `Exp. R`; desvío muestral) para cada validación y para la corrida suelta. Es **concluyente** solo si se cumplen las tres: t mayor que `minTStatistic`, `n` de al menos `minTradesForSignificance` (`src/config/backtest.ts`, 30) y `n` de al menos las operaciones necesarias. Si no, dice **no concluyente**. Las operaciones necesarias son `n ≈ (minTStatistic + powerZ)² · (σ/μ)²`, con potencia 80% (`powerZ` 0,84), o sea `(3 + 0,84)² ≈ 14,75 · (σ/μ)²` con los valores de hoy. Sin t ni operaciones necesarias (`-`) cuando hay menos de 2 operaciones, valores no finitos, o un desvío 0 o despreciable frente a la media (`negligibleSpreadFactor`); con media menor o igual que cero solo se muestra el t (no hay ventaja que confirmar).
4. **El papel prueba la ejecución, no la ventaja.** Con pocas operaciones por mes, el papel (TB-17) sirve para verificar redondeos, mínimos y tiempos del CEO, no para validar la expectativa.

El t supone operaciones independientes; con pares correlacionados la muestra efectiva es menor, así que un t justo por encima del umbral es optimista.

En la consola, la sección "Significancia" muestra las variantes, la regla y una fila por estrategia (`n`, `Media R`, `t`, `Conclusión`, `Operaciones necesarias`). En el JSON: `variants` (conteo y parámetros del protocolo) y `significance` (en modo estudio por `dca`, `grid`, `breakout` y `combined`, sobre la validación; `breakout` suma además `fullPeriod`, sobre la corrida continua de todo el período; en modo suelto, sobre la corrida).

### Límites del registro de variantes

- **Es local:** vive en `data/backtest/variants.jsonl` de esta máquina. Borrar el archivo pierde el conteo.
- **Una línea inválida frena todos los backtests** (a propósito: un conteo roto no se oculta). El error dice la ruta y la línea: corregí o quitá esa línea; no borres el archivo. Un BOM al inicio se acepta.
- **Períodos contiguos no se cuentan entre sí** si no comparten ningún día, aunque el calentamiento (unos 170 días de velas anteriores a `--from`) ya haya mirado esos datos. Al escribir la hipótesis, contá esas pruebas a mano.
- **Corridas a la vez:** si dos `pnpm backtest` corren en paralelo, cada una cuenta sin ver a la otra y el número en pantalla puede quedar corto en uno. La línea queda guardada y el próximo conteo es correcto.

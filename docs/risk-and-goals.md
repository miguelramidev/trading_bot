# Riesgo y escalera de metas

## Escalera de metas (TB-27)

El capital arranca en $50 y avanza por metas de +$25 por etapa ($50 → $75 es +50%; $75 → $100, +33%), sin depósitos nuevos hasta llegar a $100. La etapa 2 arranca con el capital realizado al cruzar la meta. Reemplaza la escalera $20 → $25 → $50 (TB-1, descartada). Los valores por defecto viven en `src/config/backtest.ts` (`fixedCapital` 50 y `ladderStages`).

| Etapa | Capital | Meta |
| --- | --- | --- |
| 1 | $50 | $75 |
| 2 | $75 | $100 |
| 3 | Se redefine al llegar a $100 | — |

- Se sube de etapa solo si la meta se alcanzó **respetando el plan** (sin saltarse stops ni subir el apalancamiento).
- No hay depósitos nuevos: cada etapa arranca con el capital realizado.
- Una sola operación abierta con cualquier capital (ver `max_open_bots`).
- Si el capital cae un 30% desde el inicio de la etapa (a $35 en la primera): **pausa**, revisión en la bitácora (TB-19) y vuelta a papel.

El bot conoce la etapa actual (tabla `account_snapshots`) y calcula los tamaños con el capital de esa etapa.

## Reglas de rechazo (TB-12)

Toda señal pasa por `evaluateSignal` (`src/risk/rules.ts`) antes de salir. Es una función pura: la señal (resumen), el estado de la cuenta y la hora (`now`, como dato) entran; sale `{ ok: true }` o `{ ok: false, code, reason }` con un código estable y el motivo en español. `risk/` no escribe en la base ni loguea: registrar el rechazo le toca a quien la llama (TB-14). Los parámetros viven en `src/config/risk.ts`. Se evalúa en este orden y gana el primer rechazo: primero `invalid_input` por un estado no válido (número no finito, lista de resultados que no es lista, fecha o resultado inválido), después `paused` y `stage_drawdown` (antes de mirar la señal, para que una señal inválida no tape la pausa), después `invalid_input` por una señal no válida (número no finito, `hasStop` que no es booleano, estrategia o régimen desconocidos), y por último `daily_losses`, `max_open_bots` y las reglas de la señal.

**Estado de la cuenta**

| Código | Se rechaza si | Parámetro |
| --- | --- | --- |
| `paused` | El flag `paused` está activo. Solo el CEO lo vuelve a `false`; ninguna regla lo levanta. | |
| `stage_drawdown` | El capital cayó 30% o más desde el inicio de la etapa: pausa total (revisión en la bitácora y vuelta a papel). La decisión trae `pause: true`: quien llama (TB-14, `tracking/`) tiene que guardar `paused = true`, porque la función es pura y no recuerda nada; si el capital se recupera, la pausa sigue hasta que el CEO pone el flag en `false`. | `stageDrawdownPause` 0,3 (tope duro: no sube) |
| `daily_losses` | Hubo 2 pérdidas seguidas en el día UTC de `now` (los resultados posteriores a `now` se ignoran): no hay más señales hasta el día UTC siguiente. Una ganancia en el medio corta la racha. | `maxConsecutiveLossesPerDay` 2 |
| `daily_losses` (pérdida en %) | Regla opcional (TB-43), apagada por defecto: con `maxDailyLossPct` definido, la suma de los netos de las operaciones cerradas en el día UTC de `now` es menor o igual que −`maxDailyLossPct` × el capital a las 00:00 UTC de ese día (exactamente en el límite también se rechaza). El código es el mismo y el motivo dice cuál de los dos límites saltó. No cierra lo abierto. Falla cerrado: con la regla activa, si falta `dayStartCapital` en el estado o `netPnlUsdt` en algún resultado del día, responde `invalid_input`. Sin el campo (el DCA y el papel) no hace nada y no cambia la foto ni el hash de la configuración. | `maxDailyLossPct` sin valor por defecto (tope duro 0,05); la tendencia de 1h de TB-40 usa 0,03 |
| `max_open_bots` | Ya hay una operación abierta, con cualquier capital: cuenta un bot de Binance o una operación directa a mano (`openBots` del estado, que también incluye las entradas programadas en el backtest). El código y el campo conservan el nombre histórico. | `maxOpenPositions` 1 (tope duro: no sube) |

**Señal**

| Código | Se rechaza si | Parámetro |
| --- | --- | --- |
| `no_stop` | No tiene stop loss. | |
| `regime_doubtful` | El régimen es "dudoso" (el Grid y el DCA ya lo filtran; la regla queda como red de seguridad). | |
| `worst_case_loss` | La pérdida máxima del peor caso (con comisiones y deslizamiento) supera el 5% del menor entre el capital de la señal y el capital actual. No hay una regla de 3%. | `maxWorstCaseLossPct` 0,05 (tope duro) |
| `reward_risk` | Solo para una señal con un solo take profit y stop: ganancia/riesgo menor que 2. | `minRewardRisk` 2 (no baja de 1) |
| `cost_to_profit` | Comisiones + funding estimado superan el 20% de la ganancia esperada (o la ganancia no es positiva). | `maxCostToProfitRatio` 0,2 |
| `invalid_input` | Un número del estado o de la señal no es finito, una fecha no es un `Date` válido o milisegundos finitos, un resultado no es `win` ni `loss`, o el régimen no existe. | |

Las reglas de tamaño de TB-11 siguen en `calculatePositionSize`; los planes también se rechazan ahí si:

- Alguna orden no llega al `minNotional` del par.
- El apalancamiento necesario supera 5x.
- El precio de liquidación queda a menos de 2 veces la distancia al stop.

**Por qué el R:R no se aplica al Grid ni al DCA.** Ganan por % de aciertos y muchas operaciones chicas, no por una ganancia grande contra un stop lejano: su resumen no lleva R:R. Si conviene o no lo decide la expectativa medida en el backtest (TB-16).

**Deslizamiento (`slippageRate`, 0,05%).** El peor caso del Grid y del DCA lo cuenta siempre en contra: en el stop (que se cierra a mercado) y, en el DCA, en la entrada a mercado de la orden base. En el Grid las órdenes que se llenan son límite, así que solo cuenta en el stop. El tope del 5% no cambia: el plan se achica o se rechaza. `maxLossUsdt` ya lo incluye.

**Costos contra ganancia esperada.** El funding estimado es |tasa actual| × 3 cobros (`fundingPeriodsEstimate`, un día) × el notional de la **exposición probable**, no del peor caso. Cada estrategia arma su resumen con `summarizeGridPlan`, `summarizeDcaPlan` y `summarizeBreakoutPlan`:

- Grid: ganancia = cantidad × el intervalo más chico entre los niveles ya redondeados al tick (la grilla del techo, comprada en techo − intervalo y vendida en techo). Comisión = maker de ida y vuelta de esa grilla, con la comisión maker con la que se armó el plan (`plan.makerFeeRate`, la de `src/config/grid.ts`: una sola fuente). Funding sobre la mitad de las órdenes de un lado llenas (`gridFundingSideFraction` 0,5, hacia arriba: con 4 grillas, 2 órdenes), en el lado de mayor notional (el de arriba, tomando las más caras), con los niveles del plan. En la práctica exige ganancia bruta de al menos 5 veces la comisión, y más si el funding pesa.
- DCA: se llena solo la orden base y toca el take profit. Ganancia = notional de la base × take profit (sobre el precio promedio). Comisión = taker en la entrada y taker en el take profit: desde TB-32 el TP del bot DCA se cuenta siempre como taker, porque lo ejecuta el propio bot de Binance y no se puede asegurar que sea una orden límite (a diferencia de la operación directa del breakout, que usa maker). Funding sobre el notional de la base más la DCA 1.
- Breakout de tendencia (TB-33, estrategia `single`): escenario de referencia, se llena la entrada límite y toca el take profit. Ganancia = cantidad × |take profit − entrada|. Comisión = taker en la entrada (conservador: la límite se puede llenar como taker si la vela abre más allá) y **maker en el take profit** (orden límite reduce-only), con la comisión maker de `src/config/grid.ts` (`grid.makerFeeRate`, la misma que usa el backtest). Funding sobre el notional de la posición. `maxLossUsdt` es 1R más el deslizamiento del stop (sale a mercado) y el R:R es el del plan en precios ya redondeados; si baja de 2, se rechaza con `reward_risk`. **El régimen del resumen se deriva de `plan.dailyTrend`** (`alcista` a `tendencia_alcista`, `bajista` a `tendencia_bajista`; no se recibe del contexto), no del detector de 4h: pasar el de 4h metería por la puerta de atrás un filtro que la estrategia descarta, y un 4h `dudoso` rechazaría todo breakout. Supuesto: el funding se estima con un día (3 cobros, `fundingPeriodsEstimate`) aunque una operación de 1d dure más. Una orden de entrada puesta y sin llenar debe contar como operación abierta para `max_open_bots`: eso llega con el backtest (TB-34); hoy ningún código lo hace.

## Capital compuesto del backtest (TB-43)

El backtest de la tendencia de 1h de TB-40 usa el modo de capital `compound` (`src/backtest/account.ts`): arranca con 100 USDT y cada plan se arma con el capital realizado del momento, sin escalera ni pausa. `stage_drawdown` nunca corta la corrida (el capital de la etapa que ve `risk/` es el realizado); la primera vez que el capital realizado cae un 30% desde el inicial se anota en `stageDrawdownWouldPauseAt`. La cuenta guarda el neto de cada operación y el capital realizado a las 00:00 UTC del día, que son los datos de la regla de pérdida diaria en %. Los modos `fixed` y `ladder` no cambian.

## Grid de 1h en `risk/` (TB-44)

El grid de 1h (`docs/strategy.md`, sección "Grid de 1h") pasa por `evaluateSignal` como cualquier señal, con el riesgo propio de las estrategias intradía (`src/config/intraday.ts`: 1% por operación, 3 pérdidas seguidas por día, pérdida diaria de 3%, 5x). Su resumen es `summarizeHourlyGridPlan` (`src/risk/summarize-grid-hourly.ts`), y difiere del Grid de 4h (`summarizeGridPlan`) porque este grid sale por resultado, no por precio:

- **Escenario de `cost_to_profit`:** el grid llega al take profit. Ganancia esperada = +3% del capital del grid. Comisiones = maker para llenar un lado entero más taker para cerrarlo, sobre el nocional. Funding sobre la mitad de las órdenes de un lado llenas (`gridFundingSideFraction`, los niveles más caros), como el Grid de 4h. No se mide contra una vuelta en la grilla más angosta: con funding normal eso rechazaría casi todo por un costo que no es el de esta estrategia.
- **`worst_case_loss`:** el stop (−1,5% del capital del grid, el 1R) más la salida taker con deslizamiento de un lado entero: `riesgo + (taker + deslizamiento) × nocional`. Con 5x como máximo nunca pasa del 5%, pero se calcula igual.
- **Stop:** el resumen declara stop porque el plan lo trae (resultado ≤ −1,5% del capital del grid). Sin R:R: la relación la fija la configuración (+3% contra −1,5%).
- **Sin `liquidation_too_close`:** el grid no tiene stop por precio contra el cual compararla, y el stop por resultado salta mucho antes que una liquidación aislada a 5x.
- **Apalancamiento:** más de 5x descarta el plan (`grid1h:max_leverage`), antes de llegar a `risk/`.

## Tamaño y apalancamiento (TB-11)

Los parámetros viven en `src/config/risk.ts` y el cálculo en `src/risk/position-size.ts`.

- Riesgo en USDT = capital × riesgo por operación (`riskPerTrade`, 2% por defecto).
- Las comisiones entran en el riesgo: se cuenta la comisión taker de entrada y de salida en el stop (`takerFeeRate`, 0,05% por lado). La cantidad se elige para que la pérdida si toca el stop, con comisiones, no supere el riesgo.
- El apalancamiento es el **mínimo** necesario y cambia según la operación: `notional ÷ capital`, entero y redondeado hacia arriba, de 1x a 5x (`maxLeverage`). Si hace falta más, se rechaza.
- La liquidación se estima en margen aislado con un margen de mantenimiento de `maintenanceMarginRate` (1% por defecto, conservador; el valor real de Binance queda para más adelante). Se usa la fórmula exacta de margen aislado, sin escalones. Se rechaza si queda a menos de `minLiqToStopRatio` (2) veces la distancia al stop.
- La cantidad se redondea hacia abajo al `stepSize`, y se rechaza si no llega a `minQty` o `minNotional`. El precio de liquidación se redondea al `tickSize` hacia la entrada (conservador).
- La función recibe una sola entrada y un stop. En el DCA o el grid, cada estrategia (TB-7, TB-8) le pasa como entrada el precio promedio con todas sus órdenes llenas (el peor caso).

Ejemplo: capital $20, riesgo 2% ($0,40) y stop al 1% (entrada 100, stop 99, largo). La cantidad es 0,363 (unos $36,3 de posición) y el apalancamiento, 2x.

`riskPerTrade` (hasta 5%), `maxLeverage` (hasta 5x), `maxOpenPositions` (hasta 1), `minLiqToStopRatio` (desde 2), `maxWorstCaseLossPct` (hasta 5%), `minRewardRisk` (desde 1) y `stageDrawdownPause` (hasta 30%) son topes duros: la configuración no acepta valores que se salteen estas reglas.

## Métricas (TB-15)

Se calculan igual para backtest, papel y real, por estrategia y por par:

- Cantidad de operaciones, % de aciertos, ganancia y pérdida promedio.
- **Expectativa** por operación (en USDT y en % del capital).
- Profit factor, drawdown máximo y racha de pérdidas más larga.
- Señales tomadas frente a todas las señales: muestra si las decisiones del CEO suman o restan.

Las funciones viven en `src/metrics/` (`computeMetrics`, `groupMetrics`, `countSignals`): son puras y las mismas para backtest, papel y real. Cada operación (`ClosedTrade`) marca con `taken` si la señal fue tomada: en el backtest todas lo son; en papel y real, solo las que eligió el CEO, y `selectTrades(trades, 'all' | 'taken')` arma los dos conjuntos para compararlos. El backtest las usa desde TB-16 (ver `docs/backtest.md`).

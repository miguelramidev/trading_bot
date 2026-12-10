# Breakout de tendencia operado a mano

- **Estado:** aprobado
- **Fecha:** 2026-12-10
- **Encargo:** TB-33. Una estrategia nueva sin bots de Binance: el bot da una señal de tendencia o breakout (entrada, stop por ATR y take profit con R:R ≥ 2, un par a la vez) y el CEO pone las órdenes a mano. La señal pasa por `risk/` y se backtestea con la operación directa (TB-31), en 4h y en diario, como dos variantes contadas.

## Contexto

- **Lo que ya existe y se reutiliza:**
  - El filtro de tendencia diaria (TB-30): `dailyTrendSeries` y `dailyTrendAt` en `src/regime/daily-trend.ts`, Donchian de 50 días sobre velas de 1d cerradas, y los 200 días de calentamiento que ya carga `data.ts`.
  - El simulador de la operación directa (TB-31, `src/backtest/direct-sim.ts`): entrada a mercado o límite, stop taker con deslizamiento, TP maker, liquidación y funding. Sus tipos (`DirectPosition`, `DirectPendingOrder`, `DirectClosedPosition`) están aparte de la unión `Position` a propósito: este ticket los enchufa al motor.
  - `calculatePositionSize` (riesgo 2%, filtros del par, apalancamiento mínimo hasta 5x, liquidación a 2 veces el stop) y `evaluateSignal`, que ya tiene la variante de resumen `strategy: 'single'` con `rewardRisk` y la regla `reward_risk` (≥ 2). Hasta hoy nadie la usa: esta estrategia es la primera.
  - `advise` (`src/signals/advise.ts`), el motor (`engine.ts`), el estudio (`study.ts`), el registro de variantes (`variants.ts`) y el comando `pnpm backtest`.
- **Lo que está en curso:** TB-32 (DCA ajustado) hace que `advise` reciba la lectura de la tendencia diaria y que el backtest precalcule `dailyTrendSeries` por par. Este diseño se apoya en eso y no lo repite. Supuesto: después de TB-32, `AdviseInput` trae la lectura en T (acá la llamo `dailyTrend: DailyTrend`) y `SymbolData` trae la serie alineada con `candles1d`. Si TB-32 les pone otro nombre, se usa el suyo.
- **Lo que falta:** la regla de entrada, la conversión a una señal con precios y cantidad redondeados al par, el resumen para `risk/`, y que el motor sepa manejar una orden límite pendiente y una posición directa. Además, `docs/backtest.md` §4 deja dos cosas pendientes para este ticket: una sola regla para la vela que abre del otro lado del stop, y el vencimiento de la orden límite.
- **Decisión del CEO que cambia la documentación:** se deja de descartar operar a mano (TB-26, nota `docs/decisions/2026-12-09-tb-26-*.md`). `docs/strategy.md` hoy dice "Se descartó operar futuros a mano": se reemplaza.

## Alcance

**Incluye:**
- La estrategia como función pura en `src/strategies/breakout/` (`planBreakout`), con sus parámetros en `src/config/breakout.ts`.
- Su resumen para `risk/` (`summarizeBreakoutPlan`, estrategia `single`) y su entrada en `advise`.
- La conexión del simulador directo al motor: orden pendiente con vencimiento, posición directa, conversión a `BacktestTrade`, la estrategia en métricas, estudio, registro de variantes, informe y comando.
- La hipótesis (`docs/validation/hypotheses/`) con las dos variantes, y el backtest con $50 en R con el estadístico t.
- Documentación: `docs/strategy.md`, `docs/risk-and-goals.md`, `docs/backtest.md` y el glosario.

**Queda afuera:**
- **El mensaje de Telegram y el seguimiento en vivo** (`notifier/`, `tracking/`). Acá se define qué datos lleva la señal para que el mensaje se pueda armar después (sección "Lo que ve el CEO").
- **Salida móvil (trailing stop) y salida por ruptura contraria.** Ver "Opciones": hoy no se ganan su lugar.
- **Filtro por régimen de 4h (ADX, EMA).** Sin evidencia (TB-26 §A) y sería otra variante.
- **Optimizar parámetros.** Todos los valores se fijan antes de correr, salvo la temporalidad, que es la variante del encargo.
- **Filtrar señales por la hora a la que llegan** (por ejemplo, las de la madrugada en Asunción). Se anota como riesgo; si se quiere, es otra hipótesis.
- **BTC y ETH.** Siguen afuera de los pares por defecto (con riesgo 2% de $50, BTC no llega a su mínimo de $50 de notional; TB-26 §D).

## Referentes

Base: [`docs/research/TB-26-estrategias-capital-chico.md`](../research/TB-26-estrategias-capital-chico.md), sección "Trading de futuros convencional, sin bots" y la tabla de ajustes (filas 8 y 11).

| Qué dice la investigación | Qué hace este diseño | Por qué |
| --- | --- | --- |
| La única familia con evidencia es tendencia / breakout tipo Donchian a escala **diaria** y en cartera [1]–[7]; a 4h con una sola posición es inferencia sin respaldo directo | **Se toma** el breakout Donchian con el filtro diario de 50 días como condición obligatoria. **Se adapta** a dos temporalidades (4h y 1d), las dos variantes del encargo | La 1d es la que tiene la evidencia; la 4h da más operaciones, que es lo que le falta a la validación |
| Tamaño por volatilidad | **Se toma**: stop a 2 ATR(14) de la temporalidad de la señal; con riesgo fijo de 2%, el tamaño queda inversamente proporcional al ATR | Es el mecanismo de [7], con el riesgo por operación que ya fijó el CEO |
| Qué múltiplo de ATR: **no hay fuente**; la tabla C de costos usa 2 ATR | **Se toma 2 ATR** y no se prueba otro | Un solo valor, el que usa la cuenta de costos; probar otro sería una variante más |
| R:R y % de aciertos: **sin fuente**; con costo de ~0,07 R el equilibrio es 35,7% de aciertos con R:R 2 | **Se toma** TP fijo a 2R, el mínimo de `minRewardRisk` | Lo pide el encargo y calza con `reward_risk`. 3R o trailing quedan como hipótesis futuras |
| Filtro ADX: **sin fuente** que lo respalde en cripto | **Se descarta** | Agregaría un parámetro sin evidencia |
| Costos: 0,03–0,07 R a 4h, menos a diario; TP como límite ahorra poco | **Se toma**: costos reales en el backtest (entrada límite maker o taker según cómo se llene, TP maker, stop taker con deslizamiento, funding real) | Regla 5 |
| Validación lenta: ~785 operaciones para distinguir 0,1 R de cero | **Se toma** como dato de partida: el diseño estima las operaciones y avisa antes de correr que lo más probable es "no concluyente" | Protocolo de TB-29; mejor saberlo antes que después |
| Ejecución humana: stop y TP puestos al entrar, precios redondeados al par | **Se toma**: la señal sale con entrada, stop, TP, cantidad y apalancamiento ya redondeados, y una orden límite con vencimiento | Regla 6 y el retraso del CEO en ver el mensaje |

## Opciones

### 1. Regla de entrada

| Opción | Ventajas | Desventajas | Costo |
| --- | --- | --- | --- |
| **A. Breakout Donchian de 20 velas de la temporalidad de la señal, solo a favor de la tendencia diaria** (recomendada) | La familia con evidencia; el filtro diario (TB-30) ya existe; un solo parámetro nuevo de entrada (20, el valor clásico) igual para las dos variantes | 4h con 20 velas son ~3,3 días: un canal corto, sin evidencia propia | Bajo |
| B. A más el régimen de 4h confirmado a favor (ADX > 25) | Menos señales falsas, quizás | Sin evidencia; menos operaciones en una muestra que ya es chica; otra variante | Bajo en código, alto en validación |
| C. Entrar solo el día en que cambia la tendencia diaria (ruptura de 50 días) | La regla más pura de la evidencia | Pocas señales (unos pocos cambios por par y por año); no tiene versión de 4h | Bajo |

**Recomiendo A.** El canal de 20 entra a favor de una tendencia de 50 días ya establecida (la idea de los "Turtles": canal largo como estado, canal corto como entrada). Lo único que cambia entre las variantes es la temporalidad.

### 2. Salida

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. Stop fijo a 2 ATR y TP fijo a 2R** (recomendada) | El CEO pone las tres órdenes una vez y no toca nada; cumple `reward_risk`; el simulador ya lo hace | Corta la cola derecha, que es de donde el seguimiento de tendencia saca su ventaja |
| B. TP fijo a 3R | Más cola derecha; equilibrio de aciertos más bajo (26,8%) | Operaciones más largas (más funding, menos operaciones con una sola posición); sin evidencia de cuál es mejor |
| C. Trailing (stop que sigue el mínimo de las últimas 10 velas) | Es la salida clásica del breakout | Sin TP no hay R:R y `reward_risk` no aplica; el CEO tendría que mover el stop a mano en cada vela de 4h (de madrugada también) y el bot avisarle; hay que cambiar el simulador |

**Recomiendo A, con 2R.** Si después se quiere probar 3R o trailing, es otra hipótesis. Cómo se simularía el trailing sin mirar el futuro, para que quede escrito: el stop nuevo se calcula al cierre de cada vela de la señal, con velas cerradas, y rige desde la apertura de la vela de 1h siguiente; nunca dentro de la misma vela.

**Salida por ruptura contraria o por cambio de la tendencia diaria: no aplica.** Con stop a 2 ATR, el precio toca el stop casi siempre antes de romper el mínimo de 20 velas (el canal suele ser más ancho que 2 ATR) y mucho antes de dar vuelta la tendencia de 50 días. Sería código casi muerto y un aviso más que el CEO tendría que atender.

### 3. Forma de entrada

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| A. A mercado en la apertura siguiente | La más simple; la que más se llena | Supone que el CEO entra en la primera hora. Si lee tarde y el precio ya se fue, entra más caro y el R:R real queda por debajo de 2 |
| **B. Límite al cierre de la vela de la señal, que vence a la vela siguiente de la misma temporalidad** (recomendada) | Pone un tope al precio: nunca se entra peor que lo planeado y el R:R queda ≥ 2. La cantidad del mensaje es la misma que la del backtest | Algunas no se llenan (el precio se va sin volver). Hay algo de selección adversa: se llenan más las rupturas que retroceden |

**Recomiendo B.** En la práctica casi siempre se llena en la primera hora: la apertura siguiente es casi igual al cierre, y alcanza con que el precio baje (en un largo) apenas por debajo de la límite. El backtest exige que la atraviese, así que sigue siendo pesimista. El vencimiento va en la configuración (`entryValidityCandles`, 1): a 4h la orden vale 4 horas, a diario 24.

### 4. Regla única para la vela que abre del otro lado del stop

| Opción | Qué pasa |
| --- | --- |
| **A. Se cancela la orden sin abrir nada** (recomendada) | Si una vela abre en el stop o más allá, con la orden todavía sin llenar, la orden se cancela (`gap_through_stop`). Vale igual para la orden recién puesta y para la pendiente |
| B. Se llena y se cierra en el acto | Se registra una pérdida chica (comisiones y deslizamiento) |

**Recomiendo A.** Es lo que haría el CEO ("si el precio cruzó el stop antes de llenarse, cancelá la orden"), y Binance no deja poner una orden cuyo stop se dispararía en el acto. Además, en datos continuos casi no pasa: para abrir del otro lado del stop, el precio tiene que haber cruzado antes la límite, que está entre la entrada y el stop, y la orden ya se habría llenado. Solo pasa con huecos de datos o saltos reales. Se cuenta aparte en el informe para verlo.

Para que la regla sea una sola, la **cantidad se calcula una vez, al armar la señal, con el precio de la límite**, y no con el precio de llenado. Hoy `openDirect` calcula la cantidad con el precio de llenado y por eso rechaza con `invalid_stop` cuando la vela abre del otro lado del stop, mientras que la orden pendiente se llena y se cierra. Con la cantidad fija en la señal desaparecen las dos ramas distintas, y la cantidad del backtest es la que ve el CEO en el mensaje.

### 5. Cómo se arma el estudio de una estrategia sin parámetros que optimizar

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| A. Usar el estudio 70/30 tal cual, con un único valor en la optimización | Reutiliza la aprobación de `docs/strategy.md` §6 y los costos ×2 | El t de la validación sale del 30% de las operaciones: con 1d, unas 10 a 15 |
| **B. El estudio 70/30 de A, más un t sobre todo el período** (recomendada) | Como no se elige nada en el 70%, las operaciones de los dos tramos son igual de "fuera de muestra" respecto de los parámetros: el t usa ~3 veces más operaciones. La aprobación de §6 sigue igual | Un número más en el informe; el CEO tiene que fijar en la hipótesis cuál t decide |
| C. Solo `--mode single` sobre todo el período | Ningún cambio en el estudio | Sin costos ×2 ni la aprobación de §6 |

**Recomiendo B.** El t que decide se fija en la hipótesis antes de correr (ver "Decisiones para el CEO").

## Diseño propuesto

```
                      velas 4h / 1d cerradas hasta T + tendencia diaria en T (TB-32)
                                         │
signals/advise.ts ── strategy: 'breakout' ─► strategies/breakout/plan.ts (planBreakout)
        │                                        ├─ canal Donchian 20 + ATR(14) + filtro diario
        │                                        └─ risk/position-size.ts (cantidad, apalancamiento, liquidación)
        ├─► risk/rules.ts: summarizeBreakoutPlan (strategy 'single', rewardRisk) ─► evaluateSignal
        ▼
   Advice { kind: 'signal', plan: BreakoutPlan }  ──►  (más adelante) notifier: mensaje para el CEO
        │
backtest/engine.ts ─► entrada programada ─► direct-sim.ts: openDirect / stepDirectPending / stepDirect
                         (orden pendiente con vencimiento)      (gap_through_stop, llenado, stop, TP)
```

### 1. La estrategia: `src/strategies/breakout/`

Función pura, igual que `buildDcaPlan`: velas, tendencia diaria, capital, filtros y configuración entran; sale un plan o un motivo.

```ts
type BreakoutTimeframe = '4h' | '1d';

interface BreakoutInput {
  timeframe: BreakoutTimeframe;
  /** Velas cerradas de la temporalidad, hasta T (la última es la de la señal). */
  candles: readonly Candle[];
  /** Tendencia diaria en T (días cerrados antes de T). */
  dailyTrend: DailyTrend;
  /** T: cierre de la última vela, ms UTC. Para el vencimiento. */
  decidedAt: number;
  capital: number;
  filters: SymbolFilters;
}

type BreakoutResult =
  | { status: 'no_setup'; code: 'insufficient_candles' | 'no_daily_trend' | 'no_breakout' }
  | { status: 'rejected'; code: BreakoutRejectionCode; reason: string }
  | { status: 'plan'; plan: BreakoutPlan };

function planBreakout(input: BreakoutInput, config: BreakoutConfig, risk: RiskConfig): BreakoutResult;
```

**Regla, en orden** (`c` es la última vela; el canal son las `channelCandles` velas anteriores, sin incluir `c`, la misma convención que `daily-trend.ts`):

1. Hacen falta `max(channelCandles, atrPeriod) + 1` velas seguidas. Con menos: `no_setup / insufficient_candles`. Velas con valores no finitos, incoherentes, desordenadas o de otra temporalidad: `rejected / invalid_candles` (se puede reutilizar el validador del DCA, `strategies/dca/validate.ts`, si sirve tal cual).
2. `dailyTrend === 'ninguna'`: `no_setup / no_daily_trend`.
3. **Largo** si la tendencia diaria es `alcista` y `c.close` > máximo de los `high` del canal. **Corto** si es `bajista` y `c.close` < mínimo de los `low` del canal. Un cierre igual no rompe. Una ruptura contra la tendencia diaria o sin ruptura: `no_setup / no_breakout`. Cada vela cerrada más allá del canal es un setup: si sigue rota en la vela siguiente y no hay nada abierto, vuelve a dar señal.
4. **Precios**, redondeados al `tickSize` con `snap` (`strategies/dca/round.ts`; conviene moverlo a un lugar común si lo usan dos estrategias):
   - Entrada (límite) = `c.close`, hacia abajo en un largo y hacia arriba en un corto (nunca peor que el cierre).
   - Stop = entrada ∓ `stopAtrMultiple` × ATR(`atrPeriod`) de la última vela, redondeado **hacia afuera** (más lejos de la entrada).
   - TP = entrada ± `rewardRiskTarget` × |entrada − stop|, con la entrada y el stop ya redondeados, y redondeado hacia afuera. Así el R:R en precios es ≥ `rewardRiskTarget` después de redondear.
5. **Cantidad:** `calculatePositionSize({ capital, entry: límite, stop, side, filters, config: risk })`. Sus rechazos (`min_qty`, `min_notional`, `max_leverage`, `liquidation_too_close`, `invalid_stop`) salen como `rejected` con el código de `risk/`.
6. **Vencimiento:** `validUntil = decidedAt + entryValidityCandles × duración de la vela`.

```ts
interface BreakoutPlan {
  symbol: string;               // lo completa advise
  timeframe: BreakoutTimeframe;
  side: Side;
  dailyTrend: 'alcista' | 'bajista';
  decidedAt: number;
  entry: { type: 'limit'; price: number; validUntil: number };
  stopPrice: number;
  takeProfitPrice: number;
  /** Del cálculo de risk/: cantidad al stepSize, notional, apalancamiento, margen aislado, 1R y liquidación. */
  quantity: number; notional: number; leverage: number; marginUsdt: number;
  riskUsdt: number; liquidationPrice: number;
  /** 1R más el deslizamiento del stop: la pérdida máxima que ve risk/. */
  maxLossUsdt: number;
  /** Distancias como fracción del precio de entrada, y R:R en precios. */
  stopPct: number; takeProfitPct: number; rewardRisk: number;
  /** Contexto para las razones del mensaje. */
  atr: number; channelHigh: number; channelLow: number;
}
```

`maxLossUsdt = riskUsdt + cantidad × stop × slippageRate`: `riskUsdt` ya incluye las comisiones taker de entrada y de stop (lo calcula `risk/`), y el stop sale a mercado. Si la entrada se llena como maker, la pérdida real es algo menor (R ≈ −0,986, como anota TB-31).

**Por qué la cantidad va en el plan y no la calcula el simulador:** es lo que el CEO carga en Binance. Así el backtest simula exactamente la orden del mensaje, y el DCA ya funciona igual (su plan trae sus órdenes dimensionadas).

### 2. Configuración: `src/config/breakout.ts`

Mismo modelo que `trend.ts` (Zod, `strictObject`, valores por defecto con su explicación, `parseBreakoutConfig`). Aparte de `trend.ts`, porque esa configuración es el filtro diario que comparten el DCA y esta estrategia.

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `timeframe` | `'4h'` | Temporalidad de la señal: `'4h'` o `'1d'`. Es la variante de TB-33. El backtest la cambia con `--breakout-timeframe`. Cuál queda en vivo se decide con el resultado (ver "Decisiones para el CEO") |
| `channelCandles` | 20 | Velas del canal de entrada (Donchian), sin incluir la vela de la señal |
| `atrPeriod` | 14 | Período del ATR de la temporalidad de la señal (el mismo que usa el resto del proyecto) |
| `stopAtrMultiple` | 2 | Distancia del stop en ATR (el valor de la tabla de costos de TB-26) |
| `rewardRiskTarget` | 2 | Distancia del TP en múltiplos de la del stop. La validación exige que sea ≥ `risk.minRewardRisk`; como esa regla vive en otra configuración, el chequeo cruzado va donde se arman las configuraciones (o en `advise`, que rechaza con `breakout:invalid_config`) |
| `entryValidityCandles` | 1 | Velas de la temporalidad durante las que vale la orden límite de entrada. Después vence |

Cambiar cualquiera de estos valores es una variante del protocolo.

### 3. El resumen para `risk/`: `summarizeBreakoutPlan` en `src/risk/rules.ts`

```ts
function summarizeBreakoutPlan(plan: BreakoutPlan, context: SummaryContext, risk: RiskConfig, makerFeeRate: number): RiskSignalSummary
```

Escenario de referencia: se llena la entrada y toca el TP.

- `strategy: 'single'`, `rewardRisk: plan.rewardRisk`, `hasStop`: stop finito y positivo.
- `maxLossUsdt: plan.maxLossUsdt`.
- Ganancia esperada = cantidad × |TP − entrada|.
- Comisiones = taker en la entrada (conservador: la límite se puede llenar como taker si la vela abre más allá) + maker en el TP: `cantidad × (entrada × takerFeeRate + TP × makerFeeRate)`. La comisión maker sale de `grid.makerFeeRate`, la misma fuente que usa `costsOf` en el backtest. Es raro que viva en la configuración del Grid, pero moverla no es parte de este ticket.
- Funding sobre el notional de la posición (`fundingNotionalUsdt = plan.notional`), con los 3 cobros de `fundingPeriodsEstimate`.

Con los números de TB-26 (SOL a 4h: stop 4,4%, notional ~$22), los costos son ~1% de la ganancia esperada: `cost_to_profit` (20%) no debería rechazar casi nunca. El rechazo esperable es `reward_risk`, solo si el redondeo lo baja de 2, y el paso 4 lo evita.

**El régimen del resumen.** `evaluateSignal` pide un `regime` y rechaza `dudoso`. Para esta estrategia el régimen que importa es la tendencia diaria, no el detector de 4h: `advise` pasa `tendencia_alcista` o `tendencia_bajista` según la tendencia diaria del plan. Pasar el régimen de 4h metería un filtro por la puerta de atrás (se rechazaría todo breakout con 4h dudoso), y eso es justo lo que la opción 1.B descarta. Se documenta en `docs/risk-and-goals.md`.

### 4. `advise`

Sobre lo que deje TB-32:

- `strategy: 'grid' | 'dca' | 'breakout'`.
- `AdviseInput` suma `candles1d: readonly Candle[]` (velas de 1d cerradas hasta T, para la variante diaria) y `configs.breakout`. La tendencia diaria en T ya la trae TB-32.
- `planBreakoutAdvice` elige las velas según `configs.breakout.timeframe` (`candles4h` o `candles1d`), llama a `planBreakout`, completa `symbol` y arma el resumen.
- Códigos: `no_daily_trend` y `no_breakout` se suman a `NoSetupCode` (no cuentan como señal); los rechazos de la estrategia salen como `breakout:<código>` en `StrategyRejectionCode`.
- `Advice.signal.plan` pasa a ser `GridPlan | DcaPlan | BreakoutPlan`. Conviene un discriminante explícito (`kind: 'breakout'`) en vez de mirar qué campos tiene, como hace hoy `isGridPlan`.

### 5. El simulador directo (`src/backtest/direct-sim.ts`)

Cambios chicos sobre TB-31:

- **`openDirect(order, candle, costs)`** recibe la orden ya dimensionada (`DirectOrder`: la señal, la cantidad, `riskUsdt`, `marginUsdt`, `liquidationPrice`, los filtros y `validUntil`), en vez de calcular la cantidad con `capital` y `riskConfig`. `DirectPendingOrder` ya tiene esa forma: se le suma `validUntil`.
- **Regla del stop** (opción 4.A): antes de intentar llenar, si `dir × (candle.open − stop) <= 0`, devuelve `{ status: 'cancelled', code: 'gap_through_stop' }`. Vale igual en `openDirect` y en `stepDirectPending`.
- **Vencimiento:** `stepDirectPending` devuelve `{ status: 'expired' }` si `candle.openTime >= order.validUntil`, antes de mirar el precio. Con la lógica en el simulador, el motor no repite la regla y se prueba desde la interfaz.
- Los resultados quedan: `DirectOpenResult = cancelled | open | pending` y `DirectPendingResult = pending | open | cancelled | expired`. El `invalid_take_profit` de una entrada a mercado (que se llena más allá del TP) pasa a ser un `cancelled` más.
- `stepDirect`, el funding y los cierres no cambian.
- Se actualizan los tests de TB-31 que pasaban `capital` y `riskConfig`.

### 6. El motor (`src/backtest/engine.ts`)

- **Estrategias:** `RunSpec.strategies: ('grid' | 'dca' | 'breakout')[]` y `RunSpec.configs.breakout`.
- **Posiciones:** `Position = DcaPosition | GridPosition | DirectPosition`. Las cinco funciones de despacho (`stepPosition`, `fundPosition`, `closeAtOpen`, `closeAtClose`, `markToMarket`) suman la rama `'direct'`. `strategy: 'direct'` es el tipo de ejecución; la estrategia que la abrió va en `OpenPosition.strategy` (nuevo campo), y `recordClosed` arma el `BacktestTrade` con esa estrategia: `strategy: 'breakout'`, `id` `<par>-breakout-<openedAt>`, `filledOrders` 1, `totalOrders` 1, `cycles` 0. `rMultiple` no se guarda: las métricas lo calculan con `riskUsdt`.
- **Órdenes pendientes:** `RunState.pending: Map<par, { order, strategy, capital }>`. En cada vela de 1h, en este orden:
  1. Cierres programados (como hoy).
  2. Entradas programadas: el breakout llama a `openDirect`. `open` pasa a `open`, `pending` a `pending`, y `cancelled` se cuenta y no abre nada.
  3. **Pendientes nuevas:** para cada orden puesta en una vela anterior (`placedAt < t`), `stepDirectPending`. `open` mueve la orden a `open`; `expired` y `cancelled` se cuentan y liberan el par.
  4. Funding y avance de las posiciones (como hoy). Una posición que se llenó en esta vela la evalúa `stepDirect` en la misma vela: el stop cuenta y el TP no.
- **Una sola operación a la vez:** `openBots = open.size + entries.length + pending.size`, y el par está ocupado también si tiene una orden pendiente. Una orden de entrada puesta en Binance ocupa el lugar igual que una posición: si no, el bot mandaría otra señal mientras el CEO tiene una orden puesta.
- **Cuándo se evalúa:** el breakout de 4h, solo en los cierres de 4h (`T % 4h === 0`); el de 1d, solo a las 00:00 UTC (`T % 1d === 0`). No depende del régimen de 4h (`strategyApplies` devuelve `true`), sino de que la tendencia diaria no sea `ninguna` (lo filtra `planBreakout`).
- **Huecos:** la ventana de la temporalidad de la señal no puede cruzar un hueco y su última vela tiene que ser la del último cierre (como `latestRegime().fresh` en 4h). Para 1d se usa `starts1d` y el puntero de velas diarias cerradas que agregue TB-32; si no lo agrega, se suma un `closed1d` al cursor igual que `closed4h`. Si cruza un hueco: `skipped_gap`.
- **Cierres por señal:** ninguno para el breakout (`scheduleCloseSignal` no hace nada con posiciones directas).
- **Fin de los datos:** la posición abierta se cierra con `end_of_data`; una orden pendiente se descarta y se cuenta como vencida.
- **Contadores:** `RunResult.dataNotes.breakoutOrders = { placed, filled, expired, cancelledGap }`.

### 7. Estudio, métricas, variantes, informe y comando

- `MetricsStrategy` y `StudyStrategy` suman `'breakout'`. `countSignals` ya agrupa por texto.
- **Estudio (opción 5.B):** el breakout no tiene candidatos. Su "optimización" es una sola corrida en el tramo de optimización, sin elegir nada (se muestra como una fila con la temporalidad). Después, validación con costos normales y ×2, aprobación con los mismos criterios de §6 (expectativa > 0 en validación, drawdown < 30% en los dos tramos, 100 operaciones o más entre los dos) y un **t sobre todo el período**: las operaciones del tramo de optimización más las de validación, con `assessSignificance`. En el JSON va en `significance.breakout.fullPeriod`, junto al t de validación de siempre.
- `BreakoutDetail` (como `DcaDetail`): operaciones por motivo de salida, `lossOverPlanned` y los contadores de órdenes (puestas, llenas, vencidas, canceladas por el stop).
- **Corrida combinada:** si `--strategy all` trae DCA y breakout, se suma la corrida combinada que ya existe (comparten la única posición, como en la realidad).
- **Variantes:** `variants.ts` suma `'breakout'` a las estrategias. Cada corrida que incluye el breakout registra `tried.breakout = 1` y `params.breakoutTimeframe`. Las líneas viejas siguen siendo válidas (el enum solo crece). Correr 4h y 1d sobre el mismo período cuenta 2 variantes solo, sin contar a mano.
- **Informe:** las secciones de validación, aprobación, significancia y detalle suman el breakout. `report.ts` nombra `dca` y `grid` a mano en unos 10 lugares; conviene recorrer la lista de estrategias de la corrida. El cambio del JSON solo agrega campos: no hace falta subir `schemaVersion`.
- **Comando:**
  - `--strategy breakout`.
  - `--strategy all` = las estrategias habilitadas: DCA y breakout (el Grid sigue en pausa).
  - `--breakout-timeframe 4h|1d` (por defecto, `breakout.timeframe` de la configuración). Vale en `study` y en `single`, porque elige la variante, no es un parámetro a optimizar. Da error si el breakout no está entre las estrategias.

### 8. Lo que ve el CEO en la señal

El mensaje lo arma el notificador en otro ticket; el plan ya trae todo. Ejemplo con números de SOL a 4h (ilustrativo):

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

Pérdida si toca el stop: 1,00 USDT (2% de 50) · R:R 2,0
Liquidación estimada: — (1x)
Si antes de llenarse el precio cruza 144,95, cancelá la orden.
```

Dos detalles del mensaje que importan para que el resultado real se parezca al backtest:

- **El TP tiene que ser una orden límite reduce-only.** El TP/SL que se adjunta en el formulario de Binance sale a mercado (taker) por defecto. El backtest supone maker en el TP (TB-31). Si el CEO usa el TP adjunto, cada ganancia paga 0,03% más del notional (poco, pero distinto).
- **El stop se dispara por el último precio (Last).** El backtest usa el último precio y Binance deja elegir entre Mark y Last (`docs/backtest.md` §6).

Campos del plan que usa el mensaje: `side`, `symbol`, `timeframe`, `dailyTrend`, `channelHigh`/`channelLow`, `entry.price`, `entry.validUntil` (se muestra en `America/Asuncion`), `quantity`, `notional`, `leverage`, `stopPrice`, `stopPct`, `takeProfitPrice`, `takeProfitPct`, `riskUsdt`, `rewardRisk` y `liquidationPrice`. Las razones a favor y en contra y el puntaje (`docs/strategy.md` §4) son del ticket del notificador.

### 9. Variantes, hipótesis y cuántas operaciones esperar

**Variantes previstas: dos, y nada más.**

| Variante | `breakout.timeframe` | Resto |
| --- | --- | --- |
| 1 | `4h` | canal 20, ATR 14, stop 2 ATR, TP 2R, orden válida 1 vela, filtro diario Donchian 50 |
| 2 | `1d` | igual |

Comandos (después de commitear la hipótesis):

```bash
pnpm backtest --strategy breakout --breakout-timeframe 4h --symbol all --from 2024-12-01 --to 2026-11-30
pnpm backtest --strategy breakout --breakout-timeframe 1d --symbol all --from 2024-12-01 --to 2026-11-30
```

La hipótesis tiene que decir que el período **ya se miró** (TB-16, con el DCA y el Grid) y que la regla de breakout nunca se probó en él. Es contexto, no evidencia nueva. Las mismas velas también se usaron en TB-30 y TB-32.

**Cuántas operaciones esperar (estimación propia, no medida: el backtest la reemplaza).**

- **4h.** Unas 4.380 velas de 4h por par en dos años, por 5 pares. Del orden del 3–5% de los cierres rompe un canal de 20, y el filtro diario deja la mitad: ~300 a 500 velas con setup, muy agrupadas (una ruptura sigue rota varias velas seguidas). Con una sola posición, cada operación dura ~1 a 3 días (stop a 2 ATR y TP a 4 ATR de 4h), y algunas órdenes no se llenan o caen en `daily_losses`. **Estimo 100 a 190 operaciones en todo el período**, unas 30 a 55 en validación (coincide con las 4–8 por mes de TB-26 §B).
- **1d.** ~3.650 velas diarias. Con el mismo razonamiento, unas 50 a 90 velas con setup, y cada operación dura ~1 a 3 semanas. **Estimo 25 a 50 operaciones en todo el período**, unas 8 a 15 en validación.

**¿Alcanzan las 30 del protocolo?** 4h probablemente sí, en todo el período y quizás en validación. 1d no en validación, y apenas en todo el período. Las 30 son el piso; lo que manda son las **operaciones necesarias** para t > 3: `n ≈ 14,75 · (σ/μ)²`. Con salidas de −1R y +2R:

| Aciertos | Expectativa | σ | Operaciones necesarias |
| --- | --- | --- | --- |
| 40% | 0,20 R | 1,47 R | ~800 |
| 43% | 0,30 R | 1,49 R | ~360 |
| 50% | 0,50 R | 1,50 R | ~130 |

O sea: con 100 a 190 operaciones, solo una ventaja de ~0,5 R por operación (50% de aciertos con R:R 2, mucho más de lo que la investigación hace esperar) saldría concluyente. **Lo más probable es que las dos variantes den "no concluyente".** El backtest igual sirve para tres cosas: descartar la estrategia si la expectativa sale claramente negativa, medir cuántas operaciones da y cuántas órdenes vencen, y comprobar el modelo de ejecución antes del papel. Qué se hace con un "no concluyente" se decide antes de correr (ver "Decisiones para el CEO").

## Datos

- **Base (Neon):** sin cambios. Cuando llegue el seguimiento en vivo, `tracking/` va a tener que guardar la orden de entrada pendiente y la operación directa abierta: es de ese ticket.
- **Caché de velas:** sin cambios. La variante 1d necesita 21 velas diarias para el canal y 15 para el ATR; los 200 días de `historyDays` alcanzan.
- **JSON del backtest:** campos nuevos (`assumptions.configs.breakout`, `validation.breakout`, `approval.breakout`, `significance.breakout`, `breakoutDetail`, `dataNotes.breakoutOrders`). Las corridas viejas no se tocan.
- **`variants.jsonl`:** el enum de estrategias suma `breakout`; las líneas existentes siguen siendo válidas.

## Seguridad y costos

- **El bot no opera (regla 1):** la estrategia arma un plan y nada más. No hay llamadas nuevas a Binance ni endpoints de tipo `TRADE`. Las órdenes las pone el CEO.
- **Sin recursos nuevos:** nada en la nube, sin dependencias, sin consultas a Neon.
- **Riesgo de dinero:** cada señal pasa por `evaluateSignal` (stop obligatorio, 5% de peor caso, R:R ≥ 2, costos, una posición, pérdidas del día). Apalancamiento esperado 1x (2x como mucho en el par de ATR más bajo), con la liquidación lejos.

## Plan de implementación

No hay departamentos de base de datos ni de frontend que intervengan. Todo es backend.

**Recomiendo partirlo en dos tickets.** Juntos tocan unos 15 archivos y dos áreas distintas (la señal y el motor), y los dos chocan con TB-32 en `advise.ts`, `engine.ts` y `data.ts`. La señal se puede revisar y probar sola. El backtest necesita la señal y conviene hacerlo sobre TB-32 ya mergeado.

### Ticket 1 (TB-33): la señal

Se puede empezar ya, salvo el paso 4, que espera a que TB-32 esté en `main`.

1. `src/config/breakout.ts` y su test (valores por defecto, límites, `timeframe` válido).
2. `src/strategies/breakout/` (`types.ts`, `plan.ts`, `index.ts`) y `plan.test.ts`, con fixtures de velas:
   - largo y corto
   - ruptura contra la tendencia diaria
   - cierre igual al canal
   - tendencia `ninguna`
   - pocas velas y velas inválidas
   - redondeo de entrada, stop y TP al tick (R:R ≥ 2 después de redondear)
   - cantidad al `stepSize`
   - rechazos de `risk/` (`min_notional`, `max_leverage`)
   - vencimiento a 4h y a 1d
3. `summarizeBreakoutPlan` en `src/risk/rules.ts`, con test (comisiones taker + maker, funding sobre el notional, rechazo `reward_risk` si el R:R baja de 2).
4. `src/signals/advise.ts` y su test: estrategia `breakout`, `candles1d`, `configs.breakout`, régimen del resumen desde la tendencia diaria, códigos nuevos.
5. Documentación:
   - `docs/strategy.md`: tabla del principio, se reemplaza "Se descartó operar futuros a mano", sección nueva "Breakout de tendencia (TB-33)" con la regla, la salida, la entrada límite con vencimiento y el ejemplo; §4, qué lleva la señal directa; §5, una operación directa también ocupa el único lugar.
   - `docs/risk-and-goals.md`: el resumen del breakout (escenario de referencia, comisión maker en el TP, régimen desde la tendencia diaria).
   - Glosario (ver el reporte).

### Ticket 2 (nuevo): el breakout en el backtest

Después de que TB-32 y el ticket 1 estén en `main`.

1. `src/backtest/types.ts` y `direct-sim.ts`: `DirectOrder` con `validUntil`, `openDirect` con la orden dimensionada, `cancelled` / `expired`, y la regla del stop en las dos funciones. Se actualizan sus tests.
2. `src/metrics/types.ts`: `'breakout'` en `MetricsStrategy`.
3. `src/backtest/engine.ts`: unión `Position`, despacho, `OpenPosition.strategy`, órdenes pendientes, `openBots` con las pendientes, evaluación por temporalidad, huecos de 1d, contadores. Tests del motor con fixtures:
   - orden que se llena en la primera vela
   - orden que vence
   - orden cancelada por hueco a través del stop
   - el stop cuenta en la vela del llenado y el TP no
   - una pendiente bloquea otra señal
   - funding mientras está abierta
   - cierre `end_of_data` y pendiente descartada al final
   - el DCA y el Grid siguen dando lo mismo (los tests actuales no cambian)
4. `src/backtest/study.ts`: estrategia sin candidatos, `BreakoutDetail`, aprobación y t de todo el período. `variants.ts`: `breakout` y `breakoutTimeframe`. `report.ts`: las secciones con el breakout.
5. `src/commands/backtest-args.ts` y `backtest.ts`: `--strategy breakout`, `all` con el breakout, `--breakout-timeframe`. Tests de argumentos.
6. Documentación:
   - `docs/backtest.md`: §1, los datos de 1d también para el breakout; §2, las opciones nuevas; §4, se reemplaza el "Pendiente" por las reglas elegidas (cantidad fija en la señal, cancelación por el stop, vencimiento); §5, lo nuevo del informe y del JSON.
   - La línea del comando `pnpm backtest` en `CLAUDE.md`.
7. **Hipótesis:** se copia la plantilla a `docs/validation/hypotheses/TB-<n>-breakout-de-tendencia.md`, con las dos variantes, el período, los pares, el criterio (incluido qué t decide y qué se hace con "no concluyente") y la advertencia de que el período ya se miró. **Se commitea antes de correr.**
8. Se corren los dos comandos de la sección 9 y los números van a "Resultados" del ticket (período, pares, operaciones, expectativa en R, % de aciertos, drawdown, variantes contadas, t de validación y de todo el período, órdenes vencidas y canceladas, conclusión).

Colección de Postman: no aplica (el proyecto no expone una API HTTP).

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **La muestra no alcanza para concluir** (casi seguro en 1d, probable en 4h) | Se dice antes de correr. Lo que se decide con el resultado y qué se hace con un "no concluyente" se fija en la hipótesis. El papel prueba la ejecución, no la ventaja |
| **Pares correlacionados** (0,5 a 0,85 diario, TB-4): la muestra efectiva es menor que n y un t justo arriba de 3 es optimista | Ya lo advierte `docs/backtest.md` §7; repetirlo en la conclusión |
| **El período ya se miró** con otras estrategias | La hipótesis lo dice; los parámetros salen de la literatura y de valores clásicos, no de estos datos. La evidencia nueva va a ser el tiempo que pase desde hoy |
| **Señales de madrugada:** a 4h los cierres caen a las 21, 01, 05, 09, 13 y 17 de Asunción (UTC−3). Con 4 horas de validez, las de 01 y 05 probablemente se pierdan en la realidad, y el backtest las toma todas | El backtest mide el sistema; "tomadas contra todas" en papel lo va a mostrar. Si pesa, un filtro horario es otra hipótesis. Una orden de 1d vence a las 21 del día siguiente y no tiene este problema |
| **Diferencias entre el backtest y las órdenes a mano:** TP adjunto a mercado en vez de límite, stop por Mark en vez de Last, margen cruzado en vez de aislado | El mensaje lo dice explícito (sección 8). El papel (TB-17) lo verifica |
| **Selección adversa de la entrada límite:** se llenan más las rupturas que vuelven | El llenado exige atravesar la límite (pesimista). El informe muestra cuántas órdenes vencen; si son muchas, comparar con la entrada a mercado sería otra hipótesis |
| **Choques con TB-32** en `advise.ts`, `engine.ts` y `data.ts` | El ticket 1 deja `advise` para el final, y el ticket 2 arranca con TB-32 en `main`. El diseño se apoya en lo que agrega TB-32 y no lo duplica |
| **Funding en operaciones largas** (1d, semanas) | Se cobra con las filas reales. Los huecos de funding se cuentan como siempre (`fundingGaps`) |
| **Liquidación:** el simulador la estima con `maintenanceMarginRate` 1% | Con 1x–2x queda muy lejos del stop; ya lo exige `minLiqToStopRatio` |

## Decisiones para el CEO

1. **Partir TB-33 en dos tickets** (la señal, y después el backtest con la hipótesis). Recomiendo que sí: son dos áreas distintas, y la segunda conviene hacerla con TB-32 ya mergeado.
2. **Salida: TP fijo a 2R** (alternativas: 3R, o trailing con aviso para mover el stop a mano). Recomiendo 2R: es lo que pide el encargo, las tres órdenes se ponen una vez y no hace falta vigilar. 3R o trailing quedan como hipótesis futuras.
3. **Entrada: orden límite al cierre de la vela de la señal, que vence a la vela siguiente** (4 horas en 4h, 24 en diario), en vez de a mercado. Recomiendo la límite: el CEO puede leer tarde, y la límite nunca deja entrar peor que lo planeado.
4. **Vela que abre del otro lado del stop: se cancela la orden** (alternativa: se llena y se cierra en el acto con una pérdida chica). Recomiendo cancelar. Casi no pasa en datos continuos y es lo que haría el CEO.
5. **Qué t decide y qué se hace con "no concluyente".** Recomiendo:
   - Que decida el t de **todo el período** (no se optimiza nada, así que los dos tramos están igual de fuera de muestra), con la aprobación de §6 sin cambios.
   - Fijar ya en la hipótesis que **"no concluyente" no habilita dinero real**: solo papel para probar la ejecución, salvo que el CEO decida otra cosa explícitamente.
   - Que una expectativa negativa con costos normales descarte la variante.
6. **Temporalidad por defecto** (la que corre con `--strategy all` y la que usaría el bot en vivo hasta tener resultados). Recomiendo 4h: da más operaciones para probar la ejecución en papel. Se revisa con el resultado: si la 1d sale mejor, se cambia el valor por defecto.
7. **`--strategy all` incluye el breakout** junto con el DCA (comparten la única posición en la corrida combinada). Recomiendo que sí, porque así se va a operar. Si preferís que `all` siga siendo solo DCA hasta tener resultados, alcanza con una bandera `enabled` como la del Grid.

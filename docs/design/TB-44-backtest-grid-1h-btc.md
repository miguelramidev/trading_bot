# Backtest del grid neutral de 1h en BTCUSDT (rangos de 24 h y 48 h)

- **Estado:** aprobado
- **Fecha:** 2026-12-11
- **Encargo:** TB-44. Implementar en el backtest el grid de 1h de TB-40 (variante 3: rango de 24 velas de 1h; variante 4: rango de 48), tal como lo fija la hipótesis commiteada `docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md`, sin cambiarla, con el veredicto, el informe por año y el contexto de cada grid.

## Contexto

**Lo que ya existe y sirve:**

| Pieza | Qué hace hoy | Qué le falta para el grid de 1h |
| --- | --- | --- |
| `src/backtest/intraday-engine.ts` (TB-43) | Reloj de 5m con punteros sin mirar el futuro, cuenta compuesta, límite diario por `risk/`, funding a 5m con precio de marca de respaldo, huecos, patrimonio cada 15m, fin de datos | Todo está escrito para **una** estrategia (la tendencia): decide en cierres de 15m, abre con `direct-sim` y arma `TrendTrade` |
| `src/backtest/intraday-data.ts` | Carga 5m, 15m, 1h, 1d, funding y filtros, con `starts` por serie y la tendencia diaria | Pide la configuración de la tendencia para saber cuánta historia de 15m traer |
| `src/regime/hourly.ts` | ADX 14 de 1h (con `ADX_LEVEL_EPSILON`) y régimen `grid` si ADX < 20 | Nada: se usa tal cual |
| `src/backtest/trend-report.ts` | Estadísticas por año, veredicto de 5 condiciones, costos ×2, franja de Asunción, tramo de validación, JSON | La mitad es genérica (estadísticas, veredicto, tablas) y la otra mitad es de la tendencia (maker, grupos de descartes) |
| `src/backtest/trend-context.ts` | `localTimeOf` (Asunción, IANA) y `dailyRelation` | Lo demás es de la tendencia |
| `src/backtest/variants.ts` | Cuenta por nombre (`grid`, `dca`, `breakout`, `trend`) | Falta `grid1h` |
| `src/strategies/grid-neutral/plan.ts` (Grid de 4h, en pausa) | Rango redondeado hacia afuera, máximo de grillas por separación, niveles al tick, separación revisada, filtro de rentabilidad en el techo, "una grilla menos" | Todo eso es **privado**, y viene mezclado con los stops por ATR y el dimensionamiento por peor caso, que el grid de 1h no usa |
| `src/backtest/grid-sim.ts` (Grid de 4h) | Llenado solo si se atraviesa, dos recorridos por vela, caja y posición firmada, funding, marca a mercado | Las salidas son por **precio** (stop bottom y stop top) y la vela elige el peor recorrido. El grid de 1h sale por **PnL** (−1,5% y +3%), con stop en cualquier recorrido y TP solo en los dos |

**Por qué hace falta el cambio:** la hipótesis de TB-40 fija cuatro variantes contadas y dos son del grid de 1h. Sin este backtest, TB-40 no tiene veredicto para esas dos, y TB-45 (la curva combinada) no tiene los grids que combinar.

## Alcance

**Incluye:**

- La estrategia como función pura (`src/strategies/grid-hourly/`), su resumen para `risk/` y su rama `grid1h` en `advise`.
- Su configuración (`src/config/grid-hourly.ts`) y las reglas comunes de TB-40 compartidas con la tendencia (`src/config/intraday.ts`).
- Un simulador del grid con salidas por PnL (`src/backtest/grid-hourly-sim.ts`). Comparte con el Grid de 4h el libro de órdenes (`grid-book.ts`) y el cálculo de niveles (`levels.ts`), que se extraen sin cambiar su comportamiento.
- El motor intradía generalizado para recibir una estrategia como dato. La tendencia pasa a ser una de las dos y su salida no cambia.
- El informe y el JSON del grid de 1h, con el informe común extraído de `trend-report.ts`.
- El comando `pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 24|48` y el nombre `grid1h` en `variants.jsonl`.

**Queda afuera:**

- **La curva y las corridas combinadas** (tendencia + grid, un solo lugar, límite común): son de TB-45. El motor generalizado las deja a un paso (ver "Diseño propuesto", sección 4), pero acá no se arman.
- **La exportación a la planilla:** es de TB-45. Acá se deja el JSON con cada columna de la hoja "Grids".
- **El modo papel y Telegram para el grid de 1h.** Las funciones puras quedan listas (regla 7), pero no se conectan. Cuando se conecten, la tabla `signals` necesita una migración (su `check` no admite `grid1h`).
- **El Grid de 4h:** sigue en pausa y no cambia de comportamiento.
- **Las corridas mismas:** se corren después del merge y los números van a "Resultados" de TB-40.

## Referentes

No hubo investigación de referentes, y no hace falta. No es una estrategia diseñada acá: las reglas son del CEO y la hipótesis fija cada detalle de la simulación (las marcadas "(TB-42)"). El diseño del backtest sigue a TB-16 (`docs/research/TB-16-backtest-referentes.md`) y a TB-43. No hay piezas genéricas que justifiquen buscar una librería: todo es lógica del negocio.

## Opciones

### 1. El motor: ¿uno parametrizado o uno aparte para el grid?

| Opción | Ventajas | Desventajas | Costo |
| --- | --- | --- | --- |
| A. Motor del grid aparte (`grid-hourly-engine.ts`), copiando el esqueleto del de la tendencia | No toca lo de TB-43 | Copia unas 200 líneas delicadas: punteros, funding a 5m con sus tres respaldos de precio, huecos, patrimonio, fin de datos. Dos copias que se corrigen por separado. TB-45 necesitaría una tercera (la combinada) o el refactor igual | Medio, y la deuda se paga en TB-45 |
| **B. Un núcleo intradía (`intraday-core.ts`) que recibe la estrategia como dato** (recomendada). El núcleo pone el reloj, los punteros, el lugar único, la cuenta, el funding, los huecos, el patrimonio y el fin de datos. Cada estrategia pone cómo decide y cómo se mueve su posición | Un solo lugar para lo delicado. Con dos implementaciones, el punto de extensión es real. TB-45 suma la segunda estrategia al mismo lugar sin tocar ninguna de las dos | Refactor de un motor recién mergeado. Se protege con una línea base de la tendencia (parte 1) y con los tests de TB-43 sin tocar | Medio |

**Recomiendo B.** La prueba de borrarlo da a favor del núcleo: sin él, la lógica del reloj, el funding y los huecos reaparece entera en cada motor. Además, el diseño de TB-43 ya dejaba el motor "listo para recibir una segunda posición".

### 2. Cómo se reusa el cálculo de niveles sin cambiar el Grid de 4h

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. Extraer a `src/strategies/grid-neutral/levels.ts` las funciones que hoy son privadas en `plan.ts`** (recomendada): redondeos, rango, máximo de grillas por separación, niveles redondeados, intervalo mínimo y rentabilidad por grilla. `plan.ts` las importa, sin cambiar su lógica | Una sola regla de niveles, como pide la hipótesis ("con la regla del Grid actual"). Si alguien la corrige, cambia en los dos | Toca `plan.ts`. Se protege con una línea base de `planGridNeutral` (parte 1) |
| B. Copiar las funciones al grid de 1h | No toca el Grid de 4h | Dos copias de una regla que la hipótesis dice que es la misma |
| C. Llamar a `planGridNeutral` con otra configuración | Nada nuevo | No sirve: pone stops por ATR y dimensiona por peor caso hasta esos stops; el grid de 1h no tiene stop por precio y usa la cantidad mínima |

**Recomiendo A.**

### 3. El simulador del grid

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. Simulador nuevo (`grid-hourly-sim.ts`) que comparte con `grid-sim.ts` el libro de órdenes (`grid-book.ts`: nivel inicial, llenados, caja, posición firmada y marca)** (recomendada) | Las reglas de llenado son idénticas por construcción. Las salidas por PnL quedan en su propio módulo, probado por su interfaz | Toca `grid-sim.ts` para extraer el libro. Lo protegen sus tests actuales |
| B. Un modo nuevo dentro de `stepGrid` | Un archivo menos | Mezcla en una función dos reglas de salida distintas (por precio y peor recorrido, contra PnL con stop en cualquiera y TP en los dos). Pone en riesgo al Grid de 4h |

**Recomiendo A.**

### 4. El informe

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. Informe común (`intraday-report.ts`) con lo genérico de `trend-report.ts`** (recomendada): estadísticas, por año, descartes con grupos como parámetro, veredicto, tablas y patrimonio diario. `trend-report.ts` queda con lo suyo y reexporta los nombres de hoy. `grid-hourly-report.ts` es nuevo | El veredicto y las métricas son los mismos para las cuatro variantes de TB-40, y TB-45 también los va a usar | Mover código de un informe recién mergeado. Lo protege la línea base del JSON de la tendencia |
| B. `grid-hourly-report.ts` importando desde `trend-report.ts` | Menos movimiento | El grid depende de un módulo que se llama "trend" y que hay que abrir (`statsOf` es privada) |

**Recomiendo A.**

### 5. El escenario de `cost_to_profit` para el grid de 1h

La hipótesis exige pasar por `risk/` y contar `cost_to_profit`, pero no dice contra qué ganancia se miden los costos de un grid que sale por PnL. Hay dos lecturas, y el resultado cambia mucho:

| Lectura | Ganancia esperada | Costos | Qué pasa con BTC |
| --- | --- | --- | --- |
| A. La del Grid de 4h (`summarizeGridPlan`): una vuelta en la grilla más angosta | cantidad × intervalo mínimo (≈ 0,4% del precio) | Maker de ida y vuelta (≈ 10% de esa ganancia) + funding estimado sobre medio lado lleno | Con funding típico (0,01%) y 4 grillas, el funding estimado suma ≈ 15%: **rechaza casi todo grid con separación cerca de 0,40%**. Mide algo que no es la meta de esta estrategia |
| **B. El escenario del take profit** (recomendada): el grid llega a +3% del capital del grid | `takeProfitPct × capital del grid` | Maker para llenar un lado entero + taker de la salida sobre ese lado, + funding estimado sobre medio lado lleno (`gridFundingSideFraction`, la misma regla de hoy) | ≈ 10% a 12% de la ganancia: pasa casi siempre. Coherente con cómo la hipótesis mide el grid (stop −1R, TP +2R, "igual que la tendencia") |

**Recomiendo B.** Es la decisión 1 para el CEO.

## Diseño propuesto

```
caché (5m, 15m, 1h, 1d, funding, filtros)
        │  backtest/intraday-data.ts (sin cambios de lógica; la config de la tendencia pasa a ser opcional)
        ▼
IntradayData ──► backtest/intraday-core.ts  runIntradayBacktest(data, spec, strategy)   (reloj de 5m, lugar único, cuenta compuesta)
                   │
                   ├─ strategy = trend   → backtest/intraday-engine.ts  runTrendBacktest (la de TB-43, misma salida)
                   │
                   └─ strategy = grid1h  → backtest/intraday-grid-hourly.ts  runGridHourlyBacktest
                         cada cierre de 1h:  regime/hourly.ts (ADX < 20) ─► signals/advise.ts  strategy 'grid1h'
                                               ├─ strategies/grid-hourly/plan.ts  planHourlyGrid
                                               │     └─ strategies/grid-neutral/levels.ts (niveles del Grid actual)
                                               └─ risk/summarize-grid-hourly.ts ─► risk/rules.ts evaluateSignal
                         apertura 5m siguiente:  backtest/grid-hourly-sim.ts  openHourlyGrid (open_out_of_range)
                         cada vela de 5m:        stepHourlyGrid (dos recorridos, stop en cualquiera, TP en los dos)
                         cada cierre de 15m:     cierre fuera del rango ─► salida en la apertura de 5m siguiente
                         al cerrar:              account.ts (compuesto) + backtest/grid-hourly-context.ts
                   ▼
GridHourlyRunResult ──► backtest/grid-hourly-report.ts (consola + JSON) ◄── backtest/intraday-report.ts (común) ◄── variants.ts ('grid1h')
```

**Nombres:** `grid1h` es la clave en `variants.jsonl`, en `MetricsStrategy`, en `advise`, en el JSON (`kind`) y en el comando. En carpetas y funciones es `grid-hourly` (como `trend` y `trend-pullback`). En la documentación es "grid de 1h". La salida por precio fuera del rango se llama **fuera de rango** (`out_of_range`, que ya existe). No se dice "ruptura": el glosario la reserva para no confundirla con el breakout. La planilla la carga como "Cierre manual (ruptura)".

### 1. Configuración

**`src/config/intraday.ts` (nuevo):** las reglas comunes de TB-40, para que la tendencia y el grid usen exactamente las mismas (TB-45 las va a combinar en un límite diario común).

- `intradayRiskOverrides`: `riskPerTrade: 0.01`, `maxConsecutiveLossesPerDay: 3`, `maxDailyLossPct: 0.03`, `maxLeverage: 5`. Son los valores de `trendRiskOverrides` de hoy, que se mueven acá.
- `scheduleSchema`: la franja informativa (`America/Asuncion`, 9 incluido, 23 excluido), que se mueve de `trend-pullback.ts`.
- `src/config/trend-pullback.ts` importa las dos piezas y reexporta `trendRiskOverrides` con el mismo nombre. Los valores y el `default` parseado quedan idénticos (lo cubre `trend-pullback.test.ts` y la línea base de la parte 1).

**`src/config/grid-hourly.ts` (nuevo):** Zod, `strictObject`, cada valor explicado, `parseGridHourlyConfig`. **No toca `grid.ts`:** el Grid de 4h y el hash del papel no cambian.

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `rangeCandles` | 24 | Velas de 1h del rango, la de la decisión incluida. Solo `24` o `48` (las variantes 3 y 4). El comando lo cambia con `--grid-window` |
| `minRangeWidth` / `maxRangeWidth` | 0.015 / 0.06 | Ancho `(techo − piso) ÷ piso`, extremos incluidos |
| `capitalFraction` | 1 | Capital del grid como fracción del capital realizado al abrir |
| `stopLossPct` | 0.015 | Stop: PnL total ≤ −1,5% del capital del grid. También es el 1R |
| `takeProfitPct` | 0.03 | Take profit: PnL total ≥ +3% del capital del grid |
| `minGridSpacing` | 0.004 | Separación mínima ÷ techo (la regla del Grid actual) |
| `maxGrids` / `minGrids` | 50 / 4 | Tope de grillas y mínimo; por debajo del mínimo se descarta |
| `minProfitToFeeRatio` | 2 | Ganancia por grilla en el techo > 2 × comisión maker |
| `makerFeeRate` | 0.0002 | Comisión maker de las órdenes de la grilla |
| `atrPeriod` | 14 | ATR de 1h del contexto (informativo, no decide) |
| `risk` | `intradayRiskOverrides` sobre `defaultRiskConfig` | Riesgo propio, con los topes duros de `riskConfigSchema` (mismo mecanismo que la tendencia) |
| `initialCapital` | 100 | USDT al inicio, compuesto |
| `minProfitFactor` | 1.3 | Criterio de aprobación (PF en USDT) |
| `schedule` | `scheduleSchema` | Franja informativa del CEO |

Los valores de los niveles repiten los de `grid.ts` a propósito: la hipótesis fija los números, y si mañana alguien cambia el Grid de 4h, el grid de 1h no debe cambiar en silencio. Lo que se comparte es la **regla** (`levels.ts`), no los valores.

Cambiar cualquiera de estos valores es otra variante del protocolo.

### 2. La estrategia: `src/strategies/grid-hourly/`

```ts
interface HourlyGridInput {
  /** Velas de 1h cerradas hasta T; la última cierra exactamente en `decidedAt`. Al menos `rangeCandles`. */
  candles1h: readonly Candle[];
  /** Lectura de la última vela de 1h cerrada en T (`readHourlyTrend`). */
  hourly: HourlyTrendReading;
  decidedAt: number;   // T, ms UTC (un cierre de 1h)
  capital: number;     // capital realizado del momento (compuesto)
  filters: SymbolFilters;
}

type HourlyGridResult =
  | { status: 'no_setup'; code: 'insufficient_candles' | 'regime_not_grid' | 'range_width_out' | 'close_outside_range' }
  | { status: 'rejected'; code: HourlyGridRejectionCode; reason: string }
  | { status: 'plan'; plan: HourlyGridPlan };

// invalid_input | invalid_candles | stale_hourly | range_too_narrow | low_profit | max_leverage
function planHourlyGrid(input: HourlyGridInput, config: GridHourlyConfig, risk: RiskConfig): HourlyGridResult;
```

**La regla, en orden:**

1. **Entrada:** capital no positivo o filtros inválidos dan `invalid_input`. Con menos de `rangeCandles` velas: `no_setup / insufficient_candles`. Velas incoherentes, desalineadas a la hora o no seguidas, o una última que no cierra en `decidedAt`: `invalid_candles`.
2. **1h, solo la última cerrada:** `hourly.closedAt === decidedAt`. Si no, `stale_hourly`. Como el grid decide solo en cierres de 1h, la igualdad es exacta.
3. **Régimen:** `hourly.regime !== 'grid'` (ADX ≥ 20, con el `ADX_LEVEL_EPSILON` de `hourly.ts`): `no_setup / regime_not_grid`.
4. **Rango** sobre las últimas `rangeCandles` velas, con `rangeBounds` de `levels.ts`: piso = mínimo hacia abajo al tick, techo = máximo hacia arriba (la misma función que el Grid de 4h).
5. **Ancho** `(techo − piso) ÷ piso`, con los precios ya redondeados, fuera de `[1,5%, 6%]`: `no_setup / range_width_out`. Los extremos se comparan con una tolerancia de 1e-9, para que 1,5% exacto entre.
6. **Cierre dentro:** el cierre de la vela de la decisión tiene que cumplir `piso < cierre < techo`. Si no: `no_setup / close_outside_range`.
7. **Grillas**, desde `maxGridsBySpacing(piso, techo)` (tope `maxGrids`) hasta `minGrids`, de a una menos. Para cada `N`:
   1. Niveles con `roundedLevels` y separación revisada con los niveles redondeados: si el intervalo más chico queda debajo de `minGridSpacing × techo`, sale `range_too_narrow` y se prueba con `N − 1`.
   2. Rentabilidad en el techo con `profitPerGridRates` (`(1 − c) · paso ÷ (techo − paso) − 2c`): si no supera `minProfitToFeeRatio × c`, sale `low_profit` y se prueba con `N − 1`.
   3. **Cantidad por orden:** `max(minQty, ceil_step(minNotional ÷ piso))`, hacia arriba al `stepSize` con los mismos redondeos de `levels.ts`. No depende de `N`.
   4. **Nocional** = cantidad × suma de los `N` niveles de abajo (`levels[0..N−1]`). **Apalancamiento** = `max(1, ceil(nocional ÷ capital del grid − 1e-9))`. Si supera `risk.maxLeverage` (5), sale `max_leverage` y se prueba con `N − 1`.
   5. Si pasa todo, ese es el plan.

   Si ningún `N ≥ minGrids` pasa, se rechaza con el **último** motivo, como el Grid actual. Si `maxGridsBySpacing < minGrids` de entrada, sale `range_too_narrow`.

**Consecuencia de las reglas que conviene saber:** con separación mínima de 0,40% del techo, 4 grillas piden un ancho de al menos ≈ 1,63% (`4 × 0,004 × techo ÷ piso`). Los rangos de entre 1,5% y ≈ 1,63% pasan el chequeo de ancho y se descartan siempre como `grid1h:range_too_narrow`. Es lo que dice la hipótesis. Se cuenta, y el informe lo muestra.

```ts
interface HourlyGridPlan {
  symbol: string; decidedAt: number;
  lowerPrice: number; upperPrice: number;
  /** (techo − piso) ÷ piso. */
  rangeWidthPct: number;
  /** Cierre de la vela de la decisión. */
  decisionClose: number;
  grids: number;               // N (intervalos), lo que el formulario de Binance llama "cantidad de grillas"
  levels: readonly number[];   // N + 1 niveles, del piso al techo, al tick
  quantityPerGrid: number;
  notional: number; leverage: number;
  gridCapitalUsdt: number;     // capitalFraction × capital
  /** 1R = stopLossPct × capital del grid. */
  riskUsdt: number;
  stopLossUsdt: number;        // −riskUsdt
  takeProfitUsdt: number;      // takeProfitPct × capital del grid
  /** Peor caso para `worst_case_loss`: el stop más la salida taker con deslizamiento de un lado entero. */
  maxLossUsdt: number;
  makerFeeRate: number;
  hourly: HourlyTrendReading;  // va al contexto
  rangeWindowHours: 24 | 48;
}
```

`maxLossUsdt = riskUsdt + (takerFeeRate + slippageRate) × notional` (decisión 6). Con 5x como máximo, es a lo sumo 1,5% + 0,5% del capital. Nunca llega al tope de 5% de `worst_case_loss`, pero se calcula y se pasa igual.

**No hay chequeo de liquidación** (decisión 7). El grid no tiene stop por precio, y el stop por PnL (−1,5% del capital, con margen = 100% del capital) salta mucho antes que una liquidación aislada a 5x, que pide perder el margen entero.

### 3. Resumen para `risk/` y rama de `advise`

**`src/risk/summarize-grid-hourly.ts`:** `summarizeHourlyGridPlan(plan, { capital, fundingRate }, risk)`. Implementa la lectura B de la opción 5 (decisión 1):

- `strategy: 'grid'` (sin `rewardRisk`: la relación 2 la fija la configuración). `regime: 'lateral'`.
- `hasStop: plan.stopLossUsdt < 0`.
- `maxLossUsdt` del plan.
- `expectedProfitUsdt = plan.takeProfitUsdt`.
- `feesUsdt = (makerFeeRate + takerFeeRate) × notional`: llenar un lado entero con maker y cerrarlo con taker.
- `fundingNotionalUsdt`: cantidad × suma de los `ceil(N × gridFundingSideFraction)` niveles más caros de `levels[1..N]`, la misma regla de `summarizeGridPlan`.

**`src/signals/advise.ts`:**

```ts
interface GridHourlyAdviseInput extends AdviseBase {
  strategy: 'grid1h';
  candles1h: readonly Candle[];   // la ventana de 1h cerrada hasta T
  hourly: HourlyTrendReading;
  configs: { gridHourly: GridHourlyConfig; risk: RiskConfig };   // risk = el riesgo propio ya aplicado
}
```

- `SignalPlan` suma `{ kind: 'grid1h' } & HourlyGridPlan`; `GridHourlySignalPlan = Extract<…>`.
- `NoSetupCode` suma `regime_not_grid`, `range_width_out` y `close_outside_range` (`insufficient_candles` ya existe).
- `StrategyRejectionCode` suma `` `grid1h:${HourlyGridRejectionCode}` ``.
- Se agrega la sobrecarga `advise(input: GridHourlyAdviseInput): Advice<GridHourlySignalPlan>`. Las ramas de hoy no cambian.
- `BotSignalPlan` y `BotStrategy` ya usan `Extract<…, 'grid' | 'dca'>` (TB-43), así que el motor de 1h no se entera.

`MetricsStrategy` suma `'grid1h'`. `paper-runner.ts` tiene su lista explícita (`['grid', 'dca', 'breakout']`) y no cambia.

### 4. El núcleo intradía: `src/backtest/intraday-core.ts`

Es determinista y sin E/S. Se saca de `intraday-engine.ts` todo lo que no es de la tendencia:

- los punteros (`advanceCursors`);
- el funding (`runFunding`, `markPriceOf` y sus tres respaldos);
- la lectura de 1h cacheada por hora (`hourlyReadingAt`);
- `windowOf`, el patrimonio cada 15m, la cuenta, el lugar y el fin de datos.

```ts
interface IntradayStrategy<E extends { decidedAt: number }, P, C extends { netPnlUsdt: number; closedAt: number }, T extends ClosedTrade> {
  name: 'trend' | 'grid1h';
  /** Cada cuánto decide: la tendencia en cada cierre de 15m, el grid en cada cierre de 1h. */
  decisionInterval: '15m' | '1h';
  /** Claves iniciales de huecos y de notas de datos (la tendencia declara exactamente las de hoy). */
  initialGapSkips: Record<string, number>;
  initialNotes: Record<string, number>;
  decide(view: DecisionView): StrategyDecision<E>;
  open(entry: E, candle5m: Candle, costs: Costs): { status: 'open'; position: P } | { status: 'cancelled'; note: string };
  fund(position: P, charge: FundingCharge): P;
  step(position: P, candle5m: Candle, costs: Costs): { position: P } | { closed: C };
  /** Al cierre de 15m, con la vela de 15m real: motivo de salida a mercado en la apertura de 5m siguiente, o null. El grid lo usa; la tendencia no. */
  exitOnClose15m?(position: P, candle15m: Candle): ExitReason | null;
  closeAtOpen(position: P, candle5m: Candle, reason: ExitReason, costs: Costs): C;
  closeAtClose(position: P, candle5m: Candle, reason: ExitReason, costs: Costs): C;
  /** Resultado no realizado a `price` (para el patrimonio). */
  mark(position: P, price: number): number;
  /** Arma la operación cerrada con su contexto (después de registrar el cierre en la cuenta). */
  toTrade(closed: C, entry: E, capitalAfterUsdt: number): T;
}

type StrategyDecision<E> =
  | { kind: 'gap'; series: string }                         // skipped_gap, con la serie
  | { kind: 'none'; code: string }                          // sin setup (informativo)
  | { kind: 'rejected'; outcome: 'strategy_rejected' | 'risk_rejected'; code: string }
  | { kind: 'entry'; entry: E };

interface DecisionView {
  T: number; data: IntradayData;
  index15m: number; index1h: number;             // última vela cerrada hasta T de cada serie
  hourly: HourlyTrendReading | { insufficient: true } | null;   // la de la última vela de 1h cerrada (cacheada por hora)
  capital: number;                               // signalCapital(cuenta)
  riskState: RiskState;                          // riskStateOf(cuenta, ocupado ? 1 : 0, T)
  occupied: boolean;
  fundingRate: number;                           // última tasa liquidada hasta T
  dailyTrend: DailyTrendReading;                 // lastClosedDailyIndex(T)
}

function runIntradayBacktest<E, P, C, T>(data: IntradayData, spec: IntradayRunSpec, strategy: IntradayStrategy<E, P, C, T>): IntradayRunResult<T>;
```

**Cada paso `t` (con `T = t + 5m`), en este orden:**

1. Punteros.
2. **Funding** de la franja `t` sobre la posición abierta: filas con `floor5m(fundingTime) ≤ t` y franja posterior a `openedAt`. Es la misma regla de hoy, pero corre antes de las salidas y entradas programadas (ver la nota de abajo).
3. **Salida programada** (fuera de rango): si hay vela de 5m que abre en `t`, `closeAtOpen(…, 'out_of_range')`, con `closedAt = t`. Se registra en la cuenta y libera el lugar. Si falta la vela, la salida queda pendiente para la próxima vela que exista y se cuenta en `openTradeGaps5m`.
4. **Entrada programada:** `open` con la vela de 5m que abre en `t`. Sin vela, `entriesDropped`. Si sale `cancelled`, se cuenta `notes[note]`: `entryCancelledGap` en la tendencia, `openOutOfRange` en el grid.
5. **Avance** de la posición con la vela de 5m (`step`). La posición recién abierta se avanza con esa misma vela, como hoy. Sin vela, `openTradeGaps5m`.
6. **Si `T` cierra una vela de 15m:**
   1. patrimonio = capital realizado + `mark` al cierre de la última vela de 5m;
   2. si hay posición, no hay salida programada y la estrategia tiene `exitOnClose15m`: con la vela de 15m que cierra en `T`, si da un motivo, se programa la salida para `t' = T`. Sin esa vela, `notes.openTradeGaps15m` (solo el grid declara esa clave);
   3. si `T` es además un cierre de `decisionInterval`: `decide`. Con lugar ocupado (posición abierta, salida o entrada programada), si la decisión es `entry` o `rejected`, se cuenta `risk:max_open_bots`, igual que hoy. Si no está ocupado: `entry` programa la entrada para `T`, `rejected` se cuenta por código, `gap` cuenta `skipped_gap` por serie y `none` va a `noSetups`.
7. **Fin de datos:** lo abierto se cierra con `closeAtClose(…, 'end_of_data')` sobre la última vela de 5m; una entrada programada sin vela suma a `entriesDropped`.

**Nota sobre el orden del funding.** Hoy la tendencia hace entrada → funding → avance. Pasar el funding antes de la entrada no cambia nada en la tendencia: una entrada en `t` tiene `openedAt = t` y nunca paga la franja `t`, la cobre antes o después. En el grid hace falta: una salida fuera de rango en la apertura de las 08:00 tiene que pagar la fila de las 08:00, porque la posición estaba abierta en la liquidación (decisión 8). La línea base de la parte 1 prueba que la tendencia da lo mismo.

**`intraday-engine.ts` queda como la tendencia sobre el núcleo.** `runTrendBacktest`, `TrendRunSpec`, `TrendTrade`, `TrendRunResult` y `GapSkips` mantienen nombre y forma. Lo propio de la tendencia se queda en ese archivo: `decide` con `advise('trend')`, los huecos de 15m, 1h y `1h_stale`, `directOrderOf`, el `toTrade` con `buildTrendContext` y el percentil del ATR. Los cuatro archivos de tests de TB-43 (`intraday-engine*.test.ts`) **no se tocan**.

**TB-45** recibe un núcleo con un lugar y una cuenta ya compartidos. La combinada es pasar dos estrategias y fijar qué decide primero en un cierre de 1h. Eso se diseña allá.

**`intraday-data.ts`:** `IntradayHistoryConfigs.trend` pasa a ser opcional. Sin ella, la 15m se carga desde `from` (el grid solo la usa para el fuera de rango). Con ella, todo queda como hoy.

### 5. El simulador: `src/backtest/grid-hourly-sim.ts`

**Libro compartido (`src/backtest/grid-book.ts`, extraído de `grid-sim.ts` sin cambiar nada):**

- `GridBook` tiene `levels`, `quantityPerGrid`, `initialEmpty`, `empty`, `cash`, `feesUsdt`, `fundingUsdt`, `fills` y `cycles`.
- Funciones: `nearestLevelIndex`, `fillBuysDownTo` (compra si `nivel > low`), `fillSellsUpTo` (vende si `nivel < high`), `signedQuantity` y `bookPnl(book, price) = cash + q·price − fees + funding`.
- `GridPosition` (4h) pasa a extender `GridBook`. `grid-sim.ts` usa esas funciones y su comportamiento no cambia.

**Posición del grid de 1h:**

```ts
interface HourlyGridPosition extends GridBook {
  strategy: 'grid1h'; symbol: string; side: 'neutral'; openedAt: number;
  lowerPrice: number; upperPrice: number;
  gridCapitalUsdt: number; stopLossUsdt: number; takeProfitUsdt: number; riskUsdt: number;
}
openHourlyGrid(plan, candle5m): { status: 'open'; position } | { status: 'cancelled'; note: 'openOutOfRange' }
stepHourlyGrid(position, candle5m, costs): { position } | { closed: HourlyGridClosed }
applyHourlyGridFunding(position, charge)          // sobre signedQuantity, como applyGridFunding
closeHourlyGridAtOpen / closeHourlyGridAtClose    // a mercado: deslizamiento en contra y taker sobre |q|
markHourlyGrid(position, price) = bookPnl(position, price)
```

**Apertura.** Si `candle.open ≤ piso` o `candle.open ≥ techo`, sale `cancelled` (decisión 4). Si no, el nivel más cercano a la apertura queda vacío, hay compras debajo y ventas encima, la posición arranca en 0 y la caja en 0 (como `openGrid`). No llena nada: `stepHourlyGrid` evalúa la misma vela.

**PnL total** = `bookPnl` = ganancias realizadas netas de maker + no realizado del inventario + funding. Es lo que la hipótesis llama "PnL del grid" y no descuenta la salida.

**Una vela de 5m (`stepHourlyGrid`).** Cada recorrido se simula **entero** sobre una copia, sin cortarse en el take profit:

1. **Apertura (común a los dos recorridos):** con el inventario actual, si `bookPnl(open) ≤ stopLossUsdt`, sale por **stop en la apertura**, al precio de apertura. Si `bookPnl(open) ≥ takeProfitUsdt`, sale por **TP en la apertura**, al precio en que el PnL llega a +3% (decisión 2). En los dos casos, con deslizamiento y taker.
2. **Recorridos** `[open, high, low, close]` y `[open, low, high, close]`. Cada tramo `desde → hasta` se parte en **sub-tramos** en los niveles que llena (los niveles son los cortes). En cada sub-tramo, con el inventario de **ese** sub-tramo:
   - se busca el primer precio donde `bookPnl` toca el umbral (el PnL es lineal en el precio, así que alcanza con mirar los extremos);
   - si todavía no hubo stop en este recorrido y toca `stopLossUsdt`, se anota el **stop** con ese precio y una copia del estado, y **el recorrido termina**;
   - si todavía no hubo TP y toca `takeProfitUsdt`, se anota el **TP** con ese precio y una copia del estado, y **el recorrido sigue**. Un stop posterior en el mismo recorrido cuenta;
   - al llegar al final del sub-tramo, si es un nivel, se llena su orden y sigue el sub-tramo siguiente con el inventario nuevo.
3. **Precio de cruce** en el sub-tramo `desde → hasta`, con el inventario de ese momento: si el PnL ya cumple el umbral en `desde` (por ejemplo, por la comisión maker de un llenado), el cruce es `desde`; si no, `p* = (umbral − (cash − fees + funding)) ÷ q`, acotado a `[min(desde, hasta), max(desde, hasta)]`. Si el PnL no cumple el umbral en ningún punto del sub-tramo (con `q = 0` no depende del precio), no hay cruce. Una salida con `q = 0` no tiene posición que cerrar, así que no paga taker ni deslizamiento, pero eso solo ocurre cuando el PnL ya estaba en el umbral con el libro sin posición.
4. **Decisión de la vela:**
   - **Stop** si **algún** recorrido lo anotó. Si lo anotaron los dos, se toma el de **menor neto** (decisión 3).
   - Si no, **TP** si lo anotaron **los dos**. Se toma el de menor neto.
   - Si no, **no hay salida**: la posición sigue con el estado del recorrido de **menor patrimonio** al cierre (`bookPnl(close)`). Si empatan, el primero, como `stepGrid`.
5. **Salida:** el precio de referencia (`p*` o la apertura), con deslizamiento en contra según el signo de `q` (`marketFillPrice`), taker sobre `|q| × precio de salida`, y `closedAt = closeTime + 1` (la convención de `grid-sim`). El neto es bruto − comisiones + funding. `rMultiple = neto ÷ riskUsdt`.

**Por qué esto cumple la hipótesis, punto por punto:**

- **Llenado al atravesar:** son las funciones del libro, con desigualdad estricta.
- **Un ciclo por vela:** cada recorrido tiene 3 tramos. Un intervalo puede abrirse, cerrarse y volver a abrirse, pero completa como mucho un ciclo, la misma propiedad que `stepGrid`.
- **Stop en cualquiera y TP en los dos:** es el paso 4.
- **Salida al precio en que el PnL llega al umbral:** la hipótesis dice "sale al precio en que el PnL llega a +3%, con deslizamiento y comisión taker" y "todas las salidas son a mercado". Por eso el cruce se calcula con el inventario que había en ese momento, no con el del final del tramo, y la salida paga deslizamiento y taker sobre ese inventario. Stop y TP son exactos en los dos sentidos.
- **Seguir con el recorrido de menor patrimonio:** es la regla del Grid actual.

**Fuera de rango:** `exitOnClose15m` devuelve `'out_of_range'` si el **cierre** de la vela de 15m real es `> techo` o `< piso`. El máximo o el mínimo fuera no cuentan, y un cierre igual al techo tampoco. La salida es a mercado en la apertura de la vela de 5m siguiente (paso 3 del núcleo). Si en esa apertura el PnL ya estaba debajo del stop, el motivo es igual `out_of_range`, porque la salida ya estaba programada (el precio es el mismo).

### 6. La estrategia sobre el núcleo: `src/backtest/intraday-grid-hourly.ts`

```ts
interface GridHourlyRunSpec {
  period: { from: number; to: number };
  configs: { gridHourly: GridHourlyConfig; hourly: HourlyRegimeConfig; risk: RiskConfig };
  costs: Costs;              // ×2 en la corrida de estrés; el plan usa los normales
  initialCapital: number;
}
function runGridHourlyBacktest(data: IntradayData, spec: GridHourlyRunSpec): GridHourlyRunResult;
```

**`decide`, en cada cierre de 1h `T`:**

1. **Huecos:**
   - la vela de 1h que cierra en `T` no existe, o no es la del último cierre de hora: `gap '1h_stale'`;
   - la ventana de `hourly.windowCandles` (1000) velas de 1h cruza un hueco: `gap '1h'`. Es la misma ventana que necesita el ADX y contiene la del rango.
2. **Lectura insuficiente:** `none / insufficient_candles`.
3. `advise({ strategy: 'grid1h', candles1h: ventana, hourly, fundingRate, filters, capital, riskState, configs })`, que se mapea así:
   - `none` → `none`;
   - `strategy_rejected` y `risk_rejected` → `rejected`;
   - `signal` → `entry`, con el plan, el capital, la tasa de funding y la tendencia diaria de la decisión.

`toTrade` registra el cierre con `buildGridHourlyContext` (sección 7). Las notas propias del grid son `openOutOfRange` y `openTradeGaps15m`, y se suman a las seis de hoy.

**Reapertura:** un grid cerrado libera el lugar. La próxima decisión es el siguiente cierre de 1h en que `T ≥ closedAt` y el lugar está libre.

- **Fuera de rango:** la salida es en la apertura `T`, así que en ese mismo cierre el lugar todavía está ocupado (salida programada) y se cuenta `max_open_bots`. La reapertura es como pronto a `T + 1h`.
- **Stop o TP dentro de la última vela de 5m de la hora:** con `closedAt = T`, ese mismo cierre de 1h ya puede reabrir (decisión 5).

### 7. Contexto de cada grid: `src/backtest/grid-hourly-context.ts`

Es una función pura que arma el contexto al registrar el cierre, con lo que se sabía en la decisión. Reusa `localTimeOf` y `dailyRelation` de `trend-context.ts`, que se importan. Es solo informativo.

| Campo | Definición |
| --- | --- |
| `asuncion.date`, `time`, `hour`, `weekday` | De la **apertura** (`openedAt`, el llenado en la vela de 5m), en `America/Asuncion` |
| `inSchedule` | `fromHour ≤ hour < toHour` (09:00 incluido, 23:00 excluido) |
| `adx1h` | `plan.hourly.adx` |
| `rangeWindowHours` | 24 o 48 |
| `lowerPrice`, `upperPrice`, `rangeWidthPct` | Del plan |
| `grids`, `levels`, `quantityPerGrid`, `notional`, `leverage` | Del plan (`levels` es el arreglo de N + 1 precios) |
| `dailyTrend` | Lectura Donchian 1d en `T` (`alcista`, `bajista`, `ninguna` o `sin_datos`). El grid es neutral: no hay "a favor" ni "en contra" |
| `atr1h`, `atr1hPct` | ATR 14 de 1h de la ventana de la decisión y ATR ÷ cierre. Se elige 1h porque es la temporalidad de la decisión; no decide nada |
| `fundingRateAtDecision`, `fundingUsdt` | Última tasa liquidada en `T` y funding cobrado o pagado en el grid |
| `fills`, `cycles` | Del libro |
| `durationMinutes`, `durationHours` | `(closedAt − openedAt)` |

**`GridHourlyTrade`** = `ClosedTrade` (`strategy: 'grid1h'`, `side: 'neutral'`, `riskUsdt` = 1R = 1,5% del capital del grid) más estos campos:

- `decidedAt`, `gridCapitalUsdt`, `exitPrice`;
- `resultPct` (neto ÷ capital del grid) y `rMultiple`;
- `capitalAfterUsdt` y `context`.

**Columnas de la hoja "Grids" (`docs/strategies/tendencia-btc/planilla.md`) para TB-45:**

| Columna | Campo |
| --- | --- |
| B Apertura | `context.asuncion.date` + `time` (de `openedAt`) |
| C Cierre | `closedAt`, convertido a Asunción en TB-45 |
| D ADX 1h al abrir | `context.adx1h` |
| E Máximo 24-48 h | `context.upperPrice` |
| F Mínimo 24-48 h | `context.lowerPrice` |
| G Ancho del rango % | `context.rangeWidthPct` (la misma fórmula de la planilla) |
| H Niveles | `context.grids` (N, lo que pide el formulario de Binance). `levels.length` es N + 1: TB-45 lo aclara con el CEO |
| I Apalancamiento | `context.leverage` |
| J Capital del grid $ | `gridCapitalUsdt` |
| K Resultado $ | `netPnlUsdt` (neto; la planilla lo carga sin comisiones, así que también va `grossPnlUsdt`) |
| L Resultado % | `resultPct` |
| M Motivo de cierre | `exitReason`: `take_profit` → TP, `stop` → SL, `out_of_range` → "Cierre manual (ruptura)", `end_of_data` → "Cierre manual (otro)" |
| N Duración (horas) | `context.durationHours` |
| O Notas | Libre (TB-45 puede poner `fills` y `cycles`) |

### 8. Informe: `src/backtest/intraday-report.ts` (común) y `src/backtest/grid-hourly-report.ts`

**`intraday-report.ts` recibe, sin cambiar nada:**

- `statsOf`, `statsByYear` y `shortStatsOf`;
- `groupDiscards(counts, groups)`, con los grupos como parámetro;
- `countCodes` y el veredicto (`intradayVerdict`);
- `equityDaily`, las tablas y los formatos;
- las constantes de la hipótesis (ruta y recordatorio).

`trend-report.ts` conserva `makerRepricing`, sus grupos, su informativo, su JSON y su consola, y **reexporta** `TrendStats`, `trendVerdict`, `shortStatsOf`, `groupDiscards` (con los grupos de la tendencia por defecto) y los demás nombres de hoy. Sus tests no se tocan.

**El grid de 1h**, por corrida (costos normales y ×2), en total y por año (año UTC del cierre; el último es parcial):

- `n` (cantidad de grids), % de aciertos (neto > 0), expectativa en USDT y en R, PF en USDT y en R, peor racha, comisiones y funding;
- **cerrados por motivo:** `take_profit`, `stop`, `out_of_range` y `end_of_data`;
- **resultado total en %:**
  - en total, `(capital final − inicial) ÷ inicial`;
  - por año, la suma de los netos del año ÷ el patrimonio al inicio del año (o el inicial);
- **resultado promedio en %:** promedio de `resultPct`;
- **duración promedio**, en horas;
- **drawdown máximo** sobre el patrimonio valuado a mercado (por año, con el pico inicial del inicio del año, como en la tendencia);
- `t` y operaciones necesarias (`assessSignificance` sobre los R).

**Descartes por motivo, en total y por año** (año UTC de la decisión):

| Motivo | Código |
| --- | --- |
| Menos de 4 grillas | `grid1h:range_too_narrow`, `grid1h:low_profit` |
| Apalancamiento > 5x | `grid1h:max_leverage` |
| Apertura fuera del rango | `open_out_of_range` (de `notes.openOutOfRange`) |
| Costos sobre la ganancia | `risk:cost_to_profit` |
| Límite diario | `risk:daily_losses` |
| Lugar ocupado | `risk:max_open_bots` |
| Resto de los rechazos | Por código |
| Huecos | `skipped_gap`, `entries_dropped`, `open_trade_gaps_5m`, `open_trade_gaps_15m` |

Los "sin setup" (`regime_not_grid`, `range_width_out`, `close_outside_range`, `insufficient_candles`) se informan aparte, solo informativos.

**Informativo, sin veredicto:** la franja de 09 a 23 h de Asunción (filtro `context.inSchedule` sobre los mismos grids: n, aciertos, expectativa en R, PF), los costos ×2, el tramo de validación (desde `from + 70%`, a las 00:00 UTC) y `stageDrawdownWouldPauseAt`. No hay "maker informativo": el grid ya es maker en la grilla, y las salidas a mercado son la regla.

**Veredicto:** `intradayVerdict` con `minProfitFactor` de `grid-hourly.ts`. Son las mismas cinco condiciones y el mismo orden que la tendencia, con la frase de "no concluyente".

**JSON:** `data/backtest/<AAAAMMDD-HHmmss>-grid1h-<24|48>-<par>.json`, en una línea, con `schemaVersion: 1` y `kind: 'grid1h'`.

| Campo | Qué tiene |
| --- | --- |
| `createdAt`, `command`, `hypothesis`, `whatItMeasures` | Como la tendencia |
| `symbol`, `rangeWindowHours` | 24 o 48 |
| `assumptions` | `filters` con `fetchedAt`, `costs`, `initialCapital`, `configs` (`gridHourly`, `hourly`, el `risk` efectivo, `dailyTrend`) y `fillRules` (texto con las reglas de la sección 5) |
| `data`, `period`, `variants` | Como la tendencia (`variants.count.grid1h`) |
| `base`, `costsX2` | `total`, `byYear` (con `byExit`, `totalReturnPct`, `avgResultPct`, `avgDurationHours`), `discards`, `noSetups`, `dataNotes`, `gapSkips`, `finalCapital`, `stageDrawdownWouldPauseAt` |
| `informative` | `schedule` y `validationTail` |
| `verdict` | Cada condición y el resultado |
| `grids` | Cada `GridHourlyTrade` de la corrida normal, con `context` (las columnas de la sección 7) |
| `equityDaily` | Un punto por día UTC (el último patrimonio del día): la curva que TB-45 combina |

La consola muestra lo mismo en tablas: Qué mide, Datos, Variantes, Resultado total y por año (con los cuatro motivos de cierre, el resultado total y el promedio en %, la duración, el drawdown y el t), Costos ×2, Descartes, Informativo, Veredicto y la ruta del JSON.

### 9. El comando

```bash
pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 24 --from 2021-01-01 --to <AAAA-MM-DD>
pnpm backtest --strategy grid1h --symbol BTCUSDT --grid-window 48 --from 2021-01-01 --to <AAAA-MM-DD>
```

- **`src/commands/backtest-grid1h-args.ts`:**
  - `--grid-window 24|48` es obligatoria; cualquier otro valor da error.
  - `--symbol` es un solo par en USDT; `all` da error.
  - `--to` es inclusivo y se recorta a la última vela de 5m.
  - `--mode`, `--capital`, `--trend-variant` y las opciones del DCA, el Grid de 4h (`--grid-range` incluida) y el breakout dan error.
- **Helper común:** la validación del par y del período es idéntica a la de `trend`, así que se extrae a `backtest-common.ts` (`singleSymbolPeriod`) y la usan los dos lectores. Los mensajes de `trend` no cambian (lo cubren sus tests).
- **`backtest-args.ts`** deriva `--strategy grid1h` hacia el lector nuevo. `--grid-window` con otra estrategia da error, igual que `--trend-variant`.
- **`--strategy all` no incluye `grid1h`.**
- **Registro de variantes:**
  - `variants.ts` suma `'grid1h'` a `STRATEGIES` y `grid1h?` a `VariantCount` (solo si se pide).
  - `gridHourlyVariantRecordOf` escribe `strategies: ['grid1h']`, `mode: 'single'`, `tried: { grid1h: 1 }` y `params: { gridWindowHours: 24 | 48, capital: 'compound' }`.
  - No se mezcla con `grid`, y las líneas viejas siguen siendo válidas.
- **Datos:** los mismos que ya bajó TB-41 y TB-43 (5m, 15m, 1h, 1d, funding y filtros de BTCUSDT); no hacen falta descargas nuevas. Si falta algo, salen los errores de siempre con el comando a correr.

## Datos

- **Base (Neon):** sin cambios. Sin migraciones.
- **Caché de velas:** sin cambios; usa las series ya descargadas.
- **`variants.jsonl`:** el enum suma `grid1h`; las líneas viejas siguen siendo válidas.
- **JSON del backtest:** un `kind` nuevo. Los JSON de `trend`, `grid`, `dca` y `breakout` no cambian.
- **Configuración del papel:** no se toca `grid.ts`, `risk.ts` ni ninguna configuración que entre en la foto del papel, así que el hash (`dev-start.hash-pin.test.ts`) no cambia.

## Seguridad y costos

- **El bot no opera (regla 1):** todo es backtest local, sin endpoints `TRADE`, sin API key y sin red.
- **Sin recursos nuevos:** nada en la nube, sin dependencias nuevas, sin consultas a Neon.
- **Rendimiento estimado con 6 años de 5m** (2021-01 a 2026-12):
  - **Carga:** unas 630.000 velas de 5m, 210.000 de 15m, 53.000 de 1h (más 1.000 de historia), unos 2.400 días y unas 6.600 filas de funding. Leer y armar los objetos lleva del orden de **3 a 8 s**. En memoria son unos 200 a 300 MB de heap; la carga se hace una vez y la usan las dos corridas.
  - **Por corrida:**
    - unos 630.000 pasos de 5m;
    - con un grid abierto (estimado: 20% a 50% del tiempo), cada paso hace dos recorridos de 3 tramos sobre una copia del libro con 4 a 16 niveles: unos 2 a 5 µs;
    - unas 52.500 decisiones de 1h, cada una con la lectura de 1h sobre 1.000 velas (unos 30 a 60 µs, ya cacheada por hora) y, si hay setup, el rango y hasta 50 pruebas de grillas, que son despreciables;
    - unos 210.000 cierres de 15m, con el patrimonio y el fuera de rango, que cuestan muy poco.

    En total, **3 a 10 s por corrida**.
  - **Por comando** (corrida normal, ×2 e informe): **unos 10 a 30 s**, del mismo orden que la tendencia. El JSON pesa del orden de 1 a 3 MB (cientos de grids con sus niveles y unos 2.200 puntos diarios).
  - Si resultara más lento, el primer lugar para mirar es la copia del libro en cada recorrido. Se puede copiar solo `empty`, `cash`, `fees`, `fills` y `cycles` (los niveles son compartidos y no se copian).

## Plan de implementación

Todo es backend: no intervienen base de datos ni frontend. Colección de Postman: no aplica (el proyecto no expone HTTP). Cada parte se termina sola, deja `pnpm typecheck`, `pnpm lint` y `pnpm test` en verde y tiene hasta unos 8 archivos. Las partes 1 a 3 no cambian ningún comportamiento.

**Parte 1: líneas base antes de tocar nada.**
- `tests/fixtures/trend-intraday-baseline.json` y `src/backtest/trend-parity.test.ts`: `runTrendBacktest` (A y B, costos normales y ×2) y `trendReportJson` (con `createdAt` y `command` fijos) sobre 2 o 3 escenarios de `tests/helpers/intraday-scenarios.ts`, uno con funding y uno con un hueco de 5m. Se generan con el código de `main` (`BASELINE_DUMP=<ruta>`, como `main-parity.test.ts`) y después se comparan campo por campo.
- `tests/fixtures/grid4h-plan-baseline.json` y `src/strategies/grid-neutral/plan.parity.test.ts`: `planGridNeutral` sobre una grilla de entradas (capital, ancho del rango, filtros, funding) que pase por cada rechazo y por planes de 4 a 50 grillas.
- `src/backtest/grid-sim.parity.test.ts`: `stepGrid` sobre una secuencia fija de velas (llenados, stop bottom, stop top, apertura más allá), contra su salida actual guardada en el mismo archivo.

**Parte 2: extraer niveles y libro (Grid de 4h sin cambios).**
- `src/strategies/grid-neutral/levels.ts` y `levels.test.ts`: `snapToStep`, `snapToNearestTick`, `rangeBounds`, `maxGridsBySpacing`, `roundedLevels`, `minInterval` y `profitPerGridRates`.
- `src/strategies/grid-neutral/plan.ts`: los importa (sin cambiar la lógica); `index.ts`.
- `src/backtest/grid-book.ts` y `grid-book.test.ts`; `src/backtest/grid-sim.ts` los usa; `src/backtest/types.ts`: `GridPosition extends GridBook`.
- Verde: la parte 1, `plan.test.ts`, `grid-sim.test.ts` y `main-parity`.

**Parte 3: núcleo intradía (tendencia sin cambios).**
- `src/backtest/intraday-core.ts`: el núcleo de la sección 4.
- `src/backtest/intraday-engine.ts`: la tendencia como `IntradayStrategy`, con los mismos exports.
- `src/backtest/intraday-data.ts` y `intraday-data.test.ts`: `trend` opcional.
- `src/backtest/index.ts`.
- Verde: `trend-parity` y los cuatro `intraday-engine*.test.ts` sin tocarlos.

**Parte 4: configuración.**
- `src/config/intraday.ts`; `src/config/trend-pullback.ts` (importa y reexporta, mismos valores).
- `src/config/grid-hourly.ts` y `grid-hourly.test.ts`: los valores por defecto, `rangeCandles` solo 24 o 48, ancho mínimo menor que el máximo y que el riesgo propio pase por `parseRiskConfig`.
- Verde: `trend-pullback.test.ts`, `trend-parity` y `dev-start.hash-pin.test.ts`.

**Parte 5: la estrategia y su resumen para `risk/`.**
- `src/strategies/grid-hourly/types.ts`, `plan.ts`, `index.ts` y `plan.test.ts`.
- `src/risk/summarize-grid-hourly.ts` y su test; `src/risk/index.ts`.

**Parte 6: la rama `grid1h` de `advise`.**
- `src/signals/advise.ts`, `src/signals/index.ts` y el test de `advise`.
- `src/metrics/types.ts`: `'grid1h'` en `MetricsStrategy`.
- Lo exhaustivo que marque el typecheck (se espera poco: TB-43 ya acotó el motor de 1h con `Extract`).

**Parte 7: el simulador.**
- `src/backtest/grid-hourly-sim.ts`.
- `src/backtest/grid-hourly-sim.test.ts` (apertura, llenados, PnL, salidas en la apertura, fuera de rango, fin de datos, funding).
- `src/backtest/grid-hourly-sim.paths.test.ts` (los dos recorridos: stop en cualquiera, TP en los dos, menor neto, menor patrimonio, ciclo por vela).

**Parte 8: el grid sobre el núcleo y su contexto.**
- `src/backtest/intraday-grid-hourly.ts` y `src/backtest/grid-hourly-context.ts` (con su test).
- `src/backtest/intraday-grid-hourly.test.ts` (decisión, reapertura, límite diario, huecos, funding) y `intraday-grid-hourly.no-future.test.ts`.
- `tests/helpers/intraday-scenarios.ts`: escenarios de rango (ADX bajo, ancho dentro y fuera, salida por cada motivo).
- `src/backtest/index.ts`.

**Parte 9: informe común y del grid.**
- `src/backtest/intraday-report.ts` (lo genérico); `src/backtest/trend-report.ts` (lo suyo, con reexportaciones). Verde: `trend-report*.test.ts` sin tocar y `trend-parity`.
- `src/backtest/grid-hourly-report.ts`, `grid-hourly-report.test.ts` y `grid-hourly-report.json.test.ts`.

**Parte 10: el comando y el registro de variantes.**
- `src/backtest/variants.ts` y `variants.test.ts`: `grid1h`.
- `src/commands/backtest-grid1h-args.ts` y su test; `src/commands/backtest-common.ts` (`singleSymbolPeriod`); `src/commands/backtest-trend-args.ts` (lo usa).
- `src/commands/backtest-args.ts` (derivación y uso) y `src/commands/backtest.ts` (`runGridHourly`: normal y ×2, registro, JSON).

**Parte 11: documentación.**
- `docs/backtest.md`: sección "Grid de 1h (TB-40)" con datos, comando, reglas de la sección 5, informe y JSON.
- `CLAUDE.md`: la línea de `pnpm backtest` con `grid1h` y `--grid-window`.
- `docs/strategy.md`: la regla del grid de 1h (distinta del Grid de 4h, en pausa).
- `docs/glossary.md`: **grid de 1h**, **capital del grid**, **PnL del grid**, **fuera de rango**, y el **motor intradía** actualizado (ahora sirve a la tendencia y al grid de 1h).

**Después del merge,** no en estas partes: correr las variantes de 24 h y 48 h con el período de la hipótesis y anotar los números en "Resultados" de TB-40.

### Casos que el tester tiene que cubrir

| Qué se prueba | Dónde | Casos |
| --- | --- | --- |
| **Orden dentro de la vela: stop** | `grid-hourly-sim.paths.test.ts` | Vela donde solo O→H→L→C llega al stop (O→L→H→C no): sale por stop. Al revés, también. Los dos llegan con netos distintos: se toma el menor. Un recorrido llega al TP y después al stop: stop. Un recorrido llega al TP y el otro al stop: stop |
| **Orden dentro de la vela: TP** | ídem | Solo un recorrido llega al TP: **no** sale, y la posición sigue con el estado del recorrido de menor patrimonio al cierre (no con el que tocó el TP). Los dos llegan al TP sin stop: sale por TP al menor neto. El TP se mira en cada sub-tramo entre llenados, con su inventario: un pico interior del PnL que llega a +3% dispara |
| **Apertura más allá** | `grid-hourly-sim.test.ts` | PnL en la apertura ≤ −1,5%: sale en la apertura, con deslizamiento y taker. PnL en la apertura ≥ +3%: sale al precio de +3% (decisión 2), sin la mejora |
| **Precio de cruce** | ídem | `p*` con un inventario largo y uno corto; con el deslizamiento según el signo; acotado al sub-tramo; un llenado dentro del tramo cambia el inventario del cruce (el cruce usa el inventario de su sub-tramo, con taker y deslizamiento); sin cruce en el sub-tramo no sale |
| **Llenado solo si atraviesa** | `grid-hourly-sim.test.ts`, `grid-book.test.ts` | `low = nivel`: no compra. `low = nivel − tick`: compra a la comisión maker. `high = nivel`: no vende. Varios niveles en un tramo se llenan todos, en orden |
| **Un ciclo por vela** | `grid-hourly-sim.paths.test.ts` | Vela que cruza un intervalo hacia arriba, abajo y arriba: `cycles` sube 1 en ese intervalo, no 2. `fills` cuenta los tres llenados |
| **PnL total** | `grid-hourly-sim.test.ts` | Con caja, inventario, comisiones y funding armados, `bookPnl(p) = caja + q·p − comisiones + funding`. Mismo recorrido de precios, con funding negativo grande: dispara el stop; sin funding, no. Lo no realizado cuenta en el stop y en el TP |
| **Funding** | `intraday-grid-hourly.test.ts` | Un grid abierto en la apertura de las 08:00 no paga la fila de las 08:00. Uno abierto antes, con inventario largo y tasa positiva, paga. Con inventario 0 no paga nada. Una salida fuera de rango en la apertura de las 08:00 paga la fila de las 08:00 (decisión 8) |
| **Descartes por tamaño y apalancamiento** | `plan.test.ts` (grid-hourly) | Cantidad = `ceil(minNotional ÷ piso)` al `stepSize`, y al menos `minQty`. Nocional ÷ capital = 4,01: 5x; 5,01: se prueba con N − 1. Con `stepSize` 0,001, `minNotional` 50 y 100 USDT: con BTC cerca de 100.000, 4 órdenes suman ≈ 400 (4x) y entran; cerca de 130.000 suman ≈ 520 (6x) y sale `grid1h:max_leverage`. Con el capital compuesto que baja, aparecen más `max_leverage`. Con menos de 4 grillas por separación: `range_too_narrow`. Con el filtro de rentabilidad: `low_profit`. Sale siempre el **último** motivo |
| **Niveles iguales al Grid de 4h** | `levels.test.ts`, `plan.test.ts` | Para el mismo piso, techo y N, los niveles del grid de 1h son los mismos que los de `planGridNeutral` |
| **Rango y régimen** | `plan.test.ts` | Ancho de 1,5% exacto pasa el chequeo de ancho (y después sale `grid1h:range_too_narrow`, porque con 0,40% de separación entran 3 grillas); ancho de 6% exacto pasa; de 1,4999% da `range_width_out`. Cierre igual al techo o al piso: `close_outside_range`. ADX 20: `regime_not_grid`; 19,99: sí. La vela de la decisión entra en el rango. `stale_hourly` con una lectura que no es la de `T` |
| **Sin mirar el futuro** | `intraday-grid-hourly.no-future.test.ts` | Cambiar las velas de 1h que cierran después de `T` no cambia la decisión en `T`. Cambiar las velas de 5m posteriores a la apertura no cambia la decisión ni el plan. El fuera de rango usa solo la vela de 15m ya cerrada. **Invariancia por recorte:** con los datos cortados en X, los grids decididos y cerrados antes de X son idénticos campo por campo |
| **Apertura y fuera de rango** | `intraday-grid-hourly.test.ts` | Apertura de 5m ≤ piso o ≥ techo: `open_out_of_range` contado y lugar libre. Cierre de 15m > techo: sale en la apertura de 5m siguiente, con `closedAt` = esa apertura. Máximo de 15m sobre el techo con cierre adentro: no sale |
| **Reapertura** | ídem | Tras un fuera de rango, en el mismo cierre de 1h se cuenta `risk:max_open_bots` y se reabre recién en un cierre posterior. Tras un stop dentro de la última vela de 5m de la hora, se puede reabrir en ese cierre (decisión 5) |
| **Límite diario** | ídem | 3 grids perdedores seguidos bloquean hasta las 00:00 UTC. La suma del día ≤ −3% también bloquea. El límite no cierra un grid abierto |
| **Capital compuesto** | ídem | El capital del grid y la cantidad de grillas del segundo grid salen del capital después del primero. Una caída del 30% no corta y queda en `stageDrawdownWouldPauseAt` |
| **Huecos** | ídem | Falta la vela de 5m de la apertura: `entriesDropped`. Falta una de 5m con el grid abierto: `openTradeGaps5m` y no avanza. Falta la de 15m: `openTradeGaps15m` y no se mira el fuera de rango. Hueco en la ventana de 1h: `skipped_gap '1h'` |
| **Fin de datos** | ídem | El grid abierto cierra al cierre de la última vela de 5m (`end_of_data`) |
| **Paridad (lo que no puede cambiar)** | `trend-parity.test.ts`, `plan.parity.test.ts`, `grid-sim.parity.test.ts`, `main-parity.test.ts`, `dev-start.hash-pin.test.ts`, los tests de TB-43 | Pasan sin tocar ni regenerar ninguna línea base |
| **Informe** | `grid-hourly-report.test.ts` | Conteo por motivo de cierre, resultado total y promedio en %, duración promedio, por año (un grid que cierra el 1 de enero a las 00:00 UTC va al año nuevo), cada rama del veredicto, franja de Asunción (una fecha de julio de 2022, UTC−4, y una de 2025, UTC−3) |
| **JSON** | `grid-hourly-report.json.test.ts` | `kind: 'grid1h'`, `rangeWindowHours`, cada columna de la hoja "Grids" presente en cada grid, `equityDaily` con un punto por día |
| **Comando y variantes** | `backtest-grid1h-args.test.ts`, `variants.test.ts` | `--grid-window` obligatoria y solo 24 o 48. Las opciones de otras estrategias dan error. `--symbol all` da error. `--grid-window` sin `grid1h` da error. `grid1h` cuenta aparte de `grid` |

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **El refactor del núcleo cambia la tendencia sin que se note** | Línea base del JSON de la tendencia antes de tocar nada (parte 1), y los tests de TB-43 sin tocar. Si la línea base cambia, la parte no se cierra |
| **Extraer niveles o el libro cambia el Grid de 4h** | Líneas base de `planGridNeutral` y `stepGrid` (parte 1), más sus tests actuales |
| **Con 100 USDT y BTC caro, casi todo se descarta por apalancamiento** (4 órdenes de 0,001 BTC suman unos 4 × precio × 0,001) | Es lo que la hipótesis prevé ("hasta unos 125.000 USDT"). Se cuenta como `grid1h:max_leverage` por año, así que se ve |
| **Los rangos de 1,5% a ≈ 1,63% nunca abren** (con 0,40% de separación entran 3 grillas) | Es consecuencia de las reglas de la hipótesis, no un error. Se cuenta como `grid1h:range_too_narrow` |
| **`cost_to_profit` decide cuántos grids hay** | Decisión 1. Con la lectura A, el resultado sería casi "sin grids" por un costo estimado que no es el de esta estrategia |
| **Un hueco de 1h bloquea hasta 42 días** (ventana de 1.000 velas del ADX) | Es la regla de hoy. Se cuenta `skipped_gap` por serie |
| **Ambigüedades del orden dentro de la vela** | Decisiones 2 y 3. Con velas de 5m afectan poco |
| **Último precio y no precio de marca, filtros de hoy en todo el período** | Limitaciones conocidas de la hipótesis; el informe las repite |
| **Memoria** (unas 900.000 velas en objetos) | Unos 200 a 300 MB, dentro de lo normal para Node; la carga se hace una sola vez por comando |

## Decisiones para el CEO

Son ambigüedades que la hipótesis no resuelve. Ninguna cambia la hipótesis: precisan cómo se simula lo que ya dice.

1. **Contra qué ganancia mide `cost_to_profit` al grid de 1h.** **Recomiendo el escenario del take profit:** ganancia = +3% del capital del grid; costos = maker para llenar un lado + taker para cerrarlo + funding estimado sobre medio lado. La alternativa (una vuelta en la grilla más angosta, como el Grid de 4h) rechazaría casi todos los grids con funding normal por un costo que no es el de esta estrategia.
2. **TP cuando la vela de 5m abre con el PnL ya por encima de +3%.** La hipótesis dice "sale en la apertura, sin mejora". **Recomiendo** salir al precio en que el PnL llega a +3%, con deslizamiento y taker, sin la mejora del salto, como decidió el CEO para la tendencia en TB-43 (decisión 2). La otra lectura (salir al precio de apertura) da un poco más. En 5m casi no hay diferencia.
3. **Qué salida se toma cuando los dos recorridos llegan al stop (o los dos al TP) con precios distintos.** **Recomiendo la de menor neto** (la conservadora). Además, un recorrido que llega al TP y después al stop cuenta como "toca el stop".
4. **Apertura justo en el borde.** **Recomiendo** contar `open_out_of_range` si la apertura de 5m es ≤ piso o ≥ techo, coherente con "dentro = estrictamente entre piso y techo".
5. **Reabrir en el mismo cierre de 1h en que cerró un grid por stop o TP** (si cerró dentro de la última vela de 5m de esa hora). **Recomiendo permitirlo:** el cierre ocurrió antes de `T`, la decisión en `T` usa solo velas cerradas, y el límite diario ya ve ese resultado. Tras un fuera de rango no puede pasar (sale en la apertura `T`).
6. **Pérdida del peor caso para `worst_case_loss`.** **Recomiendo** `1,5% del capital del grid + (taker + deslizamiento) × nocional`. Nunca pasa del tope de 5%, pero así el chequeo no queda vacío.
7. **Sin chequeo de liquidación** (`liquidation_too_close`) en el grid de 1h. **Recomiendo no hacerlo:** sin stop por precio no hay contra qué compararla, y el stop por PnL (−1,5% del capital, con el 100% del capital como margen) salta mucho antes que una liquidación aislada a 5x.
8. **Funding de una salida fuera de rango en la apertura de una hora de liquidación** (00:00, 08:00, 16:00). **Recomiendo** que pague esa fila: la posición estaba abierta en la liquidación y la orden sale apenas después.

## Decididas por el CEO (2026-12-11)

El CEO aceptó tal cual las 8 recomendaciones de "Decisiones para el CEO":

1. `cost_to_profit` contra el TP de +3%.
2. TP con la vela abriendo arriba: se sale en +3% sin mejora.
3. Si hay ambigüedad entre los dos recorridos, se toma el de menor neto, y TP seguido de stop en el mismo recorrido cuenta como stop.
4. Apertura en el borde del rango: `open_out_of_range`.
5. Se permite reabrir en el mismo cierre de 1h.
6. `worst_case_loss`: 1,5% más taker y deslizamiento.
7. Sin chequeo de liquidación.
8. El funding se aplica antes de las salidas y entradas programadas.

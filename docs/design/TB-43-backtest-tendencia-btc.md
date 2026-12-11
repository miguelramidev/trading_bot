# Backtest de la tendencia de 1h en BTCUSDT (variantes A y B)

- **Estado:** aprobado
- **Fecha:** 2026-12-11
- **Encargo:** TB-43. Implementar en el backtest la estrategia de tendencia de TB-40 (variante A, stop a 2 ATR; variante B, stop en el último swing confirmado), tal como la fija la hipótesis commiteada `docs/validation/hypotheses/TB-40-tendencia-y-grid-btc.md`, sin cambiarla.

## Contexto

**Qué existe hoy:**

- **El motor del backtest (`src/backtest/engine.ts`) avanza de a velas de 1h.** Decide en cierres de 1h y 4h, ejecuta en la apertura de la vela de 1h siguiente y simula las salidas con velas de 1h. Además, el modo papel lo reejecuta (`RunSpec.live`) y `main-parity.test.ts` lo protege.
- **El simulador de la operación directa (`src/backtest/direct-sim.ts`)** ya resuelve:
  - la entrada límite y el stop taker con deslizamiento;
  - el take profit maker, que se llena solo si el precio lo atraviesa;
  - el funding, la liquidación y la marca a mercado.

  No depende de la temporalidad: lee `openTime`, `closeTime` y el OHLC de cada vela.
- **El breakout (`src/strategies/breakout/`) es el modelo a copiar.** Es una función pura con ventana fija (así el backtest y el vivo dan lo mismo), dimensiona con `calculatePositionSize`, se resume para `risk/` como `strategy: 'single'` y entra por `advise`.
- **Indicadores:** `ema`, `adx`, `rsi` y `atr` en `src/indicators/`. La tendencia diaria (Donchian de 50 días) está en `src/regime/daily-trend.ts`.
- **Cuenta y conteo de variantes:**
  - `account.ts` conoce dos modos de capital, `fixed` (constante) y `ladder` (escalera con pausa).
  - `risk/` controla las pérdidas seguidas del día (`daily_losses`), pero no una pérdida diaria en %.
  - `variants.ts` cuenta por nombre de estrategia (`grid`, `dca`, `breakout`).
- **Caché de velas:** `INTERVALS` admite `15m`, `1h`, `4h` y `1d`, pero **no `5m`**.

**Qué pide la hipótesis y lo de hoy no cubre:**

| Pide | Hoy |
| --- | --- |
| Decisiones al cierre de 15m, con el régimen y la dirección de la última vela de 1h cerrada | El motor decide en cierres de 1h |
| Ejecución en la apertura de la primera vela de **5m** posterior y salidas simuladas con velas de **5m** | Ejecución y salidas en velas de 1h; sin velas de 5m en la caché |
| Entrada **a mercado** y objetivo **taker al tocarlo** | `direct-sim` solo tiene entrada límite y TP maker al atravesarlo |
| Capital **compuesto** (100 USDT iniciales, sin escalera ni pausa) | Fija o escalera |
| Riesgo 1%, 3 pérdidas seguidas, **−3% en el día** | 2%, 2 pérdidas seguidas, sin límite en % |
| Contar por motivo de descarte, reportar por año, PF en R, horario de Asunción, maker informativo y veredicto de 4 condiciones | El informe actual es del estudio 70/30 |

## Alcance

**Incluye:**

- La estrategia como función pura (`src/strategies/trend-pullback/`), con su resumen para `risk/` y su rama en `advise`.
- El régimen de 1h por ADX (`src/regime/hourly.ts`), aparte del detector de 4h.
- La configuración propia: `src/config/trend-pullback.ts` y `src/config/hourly-regime.ts`. El riesgo propio no toca los valores por defecto del DCA en papel.
- El límite diario de −3% como regla de `risk/`, apagada por defecto.
- El modo de capital `compound` en `account.ts`.
- En `direct-sim`, la entrada a mercado y el take profit taker al tocarlo.
- Un motor intradía para el backtest (15m de decisiones, 5m de ejecución), con su lector de datos, el contexto de cada operación y su informe (consola y JSON).
- El comando `pnpm backtest --strategy trend` y el nombre propio `trend` en `variants.jsonl`.

**Queda afuera:**

- **El grid de 1h** (variantes 3 y 4) y **las corridas combinadas**: son de otro ticket. Este diseño deja el motor intradía listo para recibir una segunda posición, pero no la arma.
- **La exportación a CSV y la tabla "dónde gana y dónde pierde"**: son de TB-45. Acá se deja el JSON con todos los campos que necesitan (ver "Contexto de cada operación").
- **El trailing stop:** la hipótesis lo deja para otra.
- **El modo papel y Telegram** para esta estrategia. Las funciones puras quedan listas para el papel (regla 7), pero no se conectan. Cuando se conecten, la tabla `signals` necesita una migración, porque su `check` solo admite `dca`, `grid` y `breakout`.
- **Las corridas mismas** (los cuatro comandos de "Corridas" de la hipótesis): se hacen después del merge, con los números en "Resultados" de TB-40.

## Referentes

El encargo no trae investigación de referentes, y no hace falta. No es una estrategia nueva diseñada acá: las reglas son del CEO y la hipótesis ya fija cada detalle de simulación (marcados "(TB-42)"). El diseño del backtest sigue el de TB-16 (`docs/research/TB-16-backtest-referentes.md`) y el patrón del breakout de TB-33. Lo único genérico es el cálculo de pivotes, que son unas pocas líneas y no justifica una librería.

## Opciones

### 1. Dónde corre la simulación de 15m y 5m

| Opción | Ventajas | Desventajas | Costo |
| --- | --- | --- | --- |
| A. Bajar el paso de `engine.ts` de 1h a 5m | Un solo motor | 12 veces más pasos para el DCA y el papel. Toca el código que reejecuta el papel cada hora y los tests de paridad. Mezcla el régimen de 4h, los bots de Binance y las órdenes límite con una estrategia de un solo par que no usa nada de eso | Alto, con riesgo sobre el papel en curso |
| **B. Un motor intradía aparte (`src/backtest/intraday-engine.ts`), que reutiliza el simulador directo, la cuenta, los costos, las métricas, la significancia y el registro de variantes** (recomendada) | No toca el motor de 1h ni el papel. Lo nuevo se prueba por su interfaz. El grid de 1h se suma después al mismo motor | Un segundo bucle de tiempo, de unas 250 líneas | Medio |

**Recomiendo B.** La prueba de borrarlo da a favor: si no existiera, la lógica de 15m y 5m terminaría repartida en ramas de `engine.ts` que el DCA nunca usa. Lo que sí es común (simular la posición, la cuenta, las métricas) ya vive en módulos aparte y se reutiliza tal cual.

### 2. Cómo se calculan los indicadores de la decisión

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. Ventana fija en cada decisión, como el breakout** (recomendada): 1000 velas de 1h para EMA 50/200 y ADX, 200 velas de 15m para RSI, ATR y pivotes | El valor no depende de cuánta historia tenga quien llama: el papel va a dar lo mismo que el backtest (regla 7) | Cálculo repetido (unos segundos en 6 años). Un hueco dentro de la ventana bloquea decisiones mientras dure la ventana (hasta 42 días en 1h), igual que hoy |
| B. Series precalculadas sobre toda la historia cargada | Más rápido | El valor depende del largo de la historia, así que el papel y el backtest podrían diferir |

**Recomiendo A.** Las ventanas tienen estos tamaños por estas razones:

- **1h, 1000 velas** (= `market.historyCandles`, lo que el bot en vivo ya carga). La EMA 200 arranca con la SMA de las primeras 200 velas y, tras 800 pasos, el arranque pesa 0,03%. Con 500 pesaría 5%.
- **15m, 200 velas.** El RSI y el ATR de Wilder, con 186 pasos, quedan con un error menor a 1e-6.

El contexto informativo (percentil del ATR) sí usa una serie precalculada, porque no decide nada.

### 3. Cómo se pide la corrida

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. `pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant a\|b`**, con su propio lector de argumentos (`backtest-trend-args.ts`) (recomendada) | Un solo comando para todo backtest. Las opciones del DCA, el Grid y el breakout dan error con `trend`, y al revés | `backtest.ts` deriva a otro motor según la estrategia |
| B. Un script aparte, `pnpm backtest:trend` | Separación total | Un comando más para recordar. Repite la lectura de la caché y el registro de variantes |

**Recomiendo A, con una variante por comando** (sin `both`): una corrida es una línea en `variants.jsonl` y un JSON, como hoy. El CEO compara A y B en el ticket.

## Diseño propuesto

```
caché (5m, 15m, 1h, 1d, funding, filtros)
        │  backtest/intraday-data.ts (único que lee SQLite)
        ▼
IntradayData ──► backtest/intraday-engine.ts  (reloj de 5m)
                   │  cada cierre de 1h:  regime/hourly.ts  readHourlyTrend(1000 velas 1h) ─► HourlyTrendReading
                   │  cada cierre de 15m: signals/advise.ts  strategy 'trend'
                   │                         ├─ strategies/trend-pullback/plan.ts  planTrendPullback (RSI, ATR, pivotes, stop, 2R)
                   │                         │     └─ risk/position-size.ts (cantidad al stepSize, apalancamiento ceil ≤ 5x, minNotional)
                   │                         └─ risk/summarize-trend.ts ─► risk/rules.ts evaluateSignal (riesgo propio)
                   │  apertura siguiente (5m): backtest/direct-sim.ts openDirect (mercado) / stepDirect (TP taker) / funding
                   │  cierre: account.ts (compound, día UTC) + backtest/trend-context.ts (contexto informativo)
                   ▼
TrendRunResult ──► backtest/trend-report.ts (consola + JSON)  ◄── variants.ts ('trend')
```

### 1. Configuración

**`src/config/hourly-regime.ts`:** el régimen de 1h de la hipótesis. Lo comparten la tendencia y, después, el grid de 1h. Sigue el mismo modelo que `regime.ts` (Zod, `strictObject`, valores por defecto explicados, `parseHourlyRegimeConfig`).

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `adxPeriod` | 14 | ADX de Wilder sobre velas de 1h |
| `adxTrendMin` | 25 | ADX ≥ esto: régimen de tendencia |
| `adxRangeMax` | 20 | ADX < esto: régimen de grid. Entre los dos, nada |
| `emaFastPeriod` / `emaSlowPeriod` | 50 / 200 | Dirección: EMAs exponenciales sobre el cierre |
| `windowCandles` | 1000 | Velas de 1h de la ventana fija (ver la opción 2). Tiene que ser ≥ `emaSlowPeriod` × 4 |

**`src/config/trend-pullback.ts`:** la estrategia y su riesgo propio. No confundir con `src/config/trend.ts`, que es la tendencia diaria (Donchian).

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `stopMode` | `'atr'` | `'atr'` es la variante A y `'swing'` la B. El comando lo cambia con `--trend-variant` |
| `rsiPeriod` | 14 | RSI de Wilder sobre velas de 15m |
| `rsiLongLevel` / `rsiShortLevel` | 40 / 60 | Niveles del cruce |
| `atrPeriod` | 14 | ATR de 15m (variante A y contexto) |
| `stopAtrMultiple` | 2 | Variante A |
| `swingSideCandles` | 2 | Variante B: velas a cada lado del pivote |
| `rewardRiskTarget` | 2 | Objetivo en R. Si queda debajo de `risk.minRewardRisk`, `planTrendPullback` rechaza con `invalid_config` |
| `entryWindowCandles` | 200 | Velas de 15m de la ventana fija. Debe ser ≥ 10 × `max(rsiPeriod, atrPeriod)`. Los pivotes se buscan dentro de ella |
| `risk` | ver abajo | **Riesgo propio:** se aplica sobre `defaultRiskConfig` con `parseRiskConfig`, así que valen los mismos topes duros |
| `initialCapital` | 100 | USDT al inicio, compuesto |
| `minProfitFactor` | 1.3 | Criterio de aprobación de la hipótesis (PF en USDT) |
| `atrPercentileDays` | 30 | N del percentil del ATR del contexto (informativo, ver la sección 6) |
| `schedule` | `{ timeZone: 'America/Asuncion', fromHour: 9, toHour: 23 }` | Franja informativa del CEO: 09:00 incluido, 23:00 excluido |

Valores de `risk`, solo los que cambian respecto del DCA: `riskPerTrade: 0.01`, `maxConsecutiveLossesPerDay: 3`, `maxDailyLossPct: 0.03` y `maxLeverage: 5`. El resto (comisión taker, deslizamiento, `minRewardRisk` 2, `maxCostToProfitRatio` 0,2, `maxWorstCaseLossPct`, `minLiqToStopRatio`) queda con los valores por defecto, que son los de la hipótesis.

**`src/config/risk.ts`:** un campo nuevo, `maxDailyLossPct`. Es una fracción, opcional y **sin valor por defecto** (`z.number().positive().max(0.05).optional()`).

- Sin el campo, la regla está apagada.
- Así `defaultRiskConfig` no cambia ni en su JSON. La foto y el hash de la configuración del papel (`paperConfigSnapshot`) quedan iguales, y **la corrida de papel del DCA en curso no pide `--new-run`**. Con un default `null`, el hash cambiaría.

Cambiar cualquiera de estos valores es otra variante del protocolo.

### 2. Régimen de 1h: `src/regime/hourly.ts`

```ts
type HourlyRegime = 'tendencia' | 'grid' | 'ninguno';
type HourlyDirection = 'alcista' | 'bajista' | 'ninguna';

interface HourlyTrendReading {
  /** Cierre exacto de la vela de 1h leída (openTime + 1 h), ms UTC. */
  closedAt: number;
  close: number; adx: number; emaFast: number; emaSlow: number;
  regime: HourlyRegime;       // ADX ≥ 25 tendencia; ADX < 20 grid; si no, ninguno
  direction: HourlyDirection; // alcista: EMA50 > EMA200 y cierre > EMA200; bajista al revés; si no, ninguna
}

/** Lectura de la última vela de la ventana (velas de 1h cerradas, seguidas, la última es la leída). */
function readHourlyTrend(candles1h: readonly Candle[], config: HourlyRegimeConfig): HourlyTrendReading | { insufficient: true };
```

- Recorta a las últimas `windowCandles` y valida que las velas estén seguidas y alineadas a la hora. Si hay menos velas o algún indicador no es finito, devuelve `insufficient`.
- Las igualdades (`EMA50 = EMA200` o `cierre = EMA200`) dan `ninguna`.
- No sabe qué es "ahora". Quien la usa comprueba que la lectura sea la de la última vela de 1h cerrada (ver la sección 3).

### 3. La estrategia: `src/strategies/trend-pullback/`

Es una función pura con el mismo contrato que `planBreakout`: entran velas, la lectura de 1h, el capital y los filtros; sale un plan, "sin setup" o un rechazo.

```ts
type TrendStopMode = 'atr' | 'swing';

interface TrendInput {
  /** Velas de 15m cerradas hasta T; la última es la de la señal y cierra exactamente en `decidedAt`. */
  candles15m: readonly Candle[];
  /** Lectura de la última vela de 1h cerrada en T. */
  hourly: HourlyTrendReading;
  decidedAt: number;   // T, ms UTC
  capital: number;     // capital realizado del momento (compuesto)
  filters: SymbolFilters;
}

type TrendResult =
  | { status: 'no_setup'; code: 'insufficient_candles' | 'regime_not_trending' | 'trend_not_aligned' | 'no_rsi_cross' }
  | { status: 'rejected'; code: TrendRejectionCode; reason: string }
  | { status: 'plan'; plan: TrendPlan };

// invalid_config | invalid_candles | stale_hourly | no_swing | swing_wrong_side | invalid_take_profit
// + los de calculatePositionSize: min_qty | min_notional | max_leverage | liquidation_too_close | invalid_stop | invalid_input
function planTrendPullback(input: TrendInput, config: TrendPullbackConfig, risk: RiskConfig): TrendResult;
```

**La regla, en orden.** `n` es la cantidad de velas de la ventana, `t = n − 1` es la vela de la señal y `c` es su cierre.

1. **Configuración:** si `rewardRiskTarget < risk.minRewardRisk`, rechaza con `invalid_config`.
2. **Velas de 15m:**
   - Con menos de `entryWindowCandles`: `no_setup / insufficient_candles`. Si llegan más, se usan solo las últimas.
   - Valores no finitos, velas incoherentes, desalineadas a 15m o no seguidas: `invalid_candles`.
   - Si la última no cierra en `decidedAt` (`openTime + 15m !== decidedAt`): `invalid_candles` ("miraría el futuro o usaría datos viejos").
3. **1h, solo la última vela cerrada:** se exige `hourly.closedAt <= decidedAt < hourly.closedAt + 1h`. Si no, `stale_hourly`. Así la función misma impide usar la vela de 1h en curso o una vieja. A las :00 la vela de 1h que cierra en ese instante ya cuenta, como dice la hipótesis.
4. `hourly.regime !== 'tendencia'`: `no_setup / regime_not_trending`. `hourly.direction === 'ninguna'`: `no_setup / trend_not_aligned`.
5. **Cruce del RSI** (sobre los cierres de la ventana):
   - **Long:** dirección alcista, `RSI[t−1] < 40` y `RSI[t] ≥ 40`.
   - **Short:** dirección bajista, `RSI[t−1] > 60` y `RSI[t] ≤ 60`.
   - Si no: `no_setup / no_rsi_cross`.
6. **Stop** (se redondea al `tickSize` hacia afuera con `snap` de `strategies/round.ts`):
   - **A (`atr`):** `c ∓ stopAtrMultiple × ATR14[t]`.
   - **B (`swing`):** el precio del pivote más reciente confirmado, calculado con `lastConfirmedPivot` (en `swing.ts`):
     - Un mínimo de swing es una vela `p` cuyo `low` es **estrictamente menor** que el de las `k` velas anteriores y las `k` posteriores, con `k = swingSideCandles`. Los empates no son pivote. El máximo de swing es lo mismo con el `high`.
     - Solo valen los pivotes con `p ≤ t − k`, porque las `k` velas de la derecha tienen que estar cerradas.
     - Se busca hacia atrás, dentro de la ventana. Si no hay ninguno: `no_swing`.
     - Si el stop queda del lado equivocado (en un long, `stop ≥ c`; en un short, `stop ≤ c`): `swing_wrong_side`.
7. **Objetivo:** `c ± rewardRiskTarget × |c − stop|`, redondeado hacia afuera (más lejos de `c`). Si no queda un precio positivo: `invalid_take_profit`. El R:R se mide en ticks enteros, como en el breakout, y queda ≥ 2 después de redondear.
8. **Cantidad y apalancamiento:** `calculatePositionSize({ capital, entry: c, stop, side, filters, config: risk })`, sin cambios. Hace lo que pide la hipótesis:
   - la cantidad con la comisión taker de entrada y de salida incluida, hacia abajo al `stepSize`;
   - `min_qty` si redondea por debajo del mínimo;
   - `min_notional` si `cantidad × c` no llega a `minNotional`;
   - apalancamiento `ceil(nocional ÷ capital)` (1,7x da 2x), y `max_leverage` si supera 5x;
   - `liquidation_too_close`.

   Sus rechazos salen con el mismo código.

```ts
interface TrendPlan {
  symbol: string; stopMode: TrendStopMode; side: Side; direction: 'alcista' | 'bajista';
  decidedAt: number;
  /** Entrada a mercado en la apertura siguiente; `referencePrice` = c (con él se calcularon stop, objetivo y cantidad). */
  entry: { type: 'market'; referencePrice: number };
  stopPrice: number; takeProfitPrice: number;
  quantity: number; notional: number; leverage: number; marginUsdt: number;
  /** 1R: pérdida al stop con las comisiones taker, la que calcula risk/ con la cantidad ya redondeada. */
  riskUsdt: number; liquidationPrice: number;
  /** 1R + deslizamiento de la entrada y del stop: lo que mira `worst_case_loss`. */
  maxLossUsdt: number;
  stopPct: number; takeProfitPct: number; rewardRisk: number;
  /** Lo que vio la decisión: va al contexto de la operación. */
  rsiPrev: number; rsi: number; atr: number; swingIndexAgo: number | null;
  hourly: HourlyTrendReading;
}
```

`maxLossUsdt = riskUsdt + cantidad × (c + stop) × slippageRate`. La entrada y el stop salen a mercado.

### 4. Resumen para `risk/` y rama de `advise`

**`src/risk/summarize-trend.ts`:** `summarizeTrendPlan(plan, { capital, fundingRate }, risk)`. El escenario de referencia es que se llena a mercado y toca el objetivo.

- `strategy: 'single'`, `rewardRisk: plan.rewardRisk`, `hasStop` y `maxLossUsdt` del plan.
- **Comisiones taker en la entrada y en el objetivo:** `cantidad × (c + objetivo) × takerFeeRate`. El objetivo es taker en esta estrategia; en el breakout era maker.
- Funding sobre `plan.notional`, con los 3 cobros de `fundingPeriodsEstimate`.
- Ganancia esperada: `cantidad × |objetivo − c|`.
- El deslizamiento no entra en el costo, igual que en el breakout y como lo supone la hipótesis (rechaza stops menores a ~0,25%).
- **Régimen del resumen:** `tendencia_alcista` o `tendencia_bajista` según `plan.direction`. Así `evaluateSignal` no rechaza por `regime_doubtful` con un régimen de 4h que esta estrategia no mira (es el mismo criterio que el breakout).

**`src/risk/rules.ts`:**

- `checkDailyLosses` suma la regla del −3%. Con `config.maxDailyLossPct` definido, rechaza con `daily_losses` si la suma de `netPnlUsdt` de los resultados del día UTC de `now` es ≤ `−maxDailyLossPct × state.dayStartCapital`. El motivo dice cuál de los dos límites saltó.
- Si la regla está activa y falta `dayStartCapital` o algún `netPnlUsdt`, responde `invalid_input`: falla cerrado.
- `ClosedResult` suma `netPnlUsdt?: number` y `RiskState` suma `dayStartCapital?: number`. Los dos son opcionales, así que el papel del DCA no cambia.
- La racha de 3 seguidas ya la cubre `maxConsecutiveLossesPerDay: 3`. Se toma la racha más larga del día: una vez alcanzada, bloquea el resto del día, y una ganancia corta la racha.

**`src/signals/advise.ts`:**

```ts
interface TrendAdviseInput {
  strategy: 'trend';
  candles15m: readonly Candle[];
  hourly: HourlyTrendReading;
  fundingRate: number; filters: SymbolFilters; capital: number;
  riskState: RiskState;            // now = T, el cierre exacto de la vela de 15m
  configs: { trend: TrendPullbackConfig; risk: RiskConfig };   // risk = el riesgo propio ya aplicado
}
```

- `SignalPlan` suma `{ kind: 'trend' } & TrendPlan`.
- `NoSetupCode` suma `regime_not_trending` (ya existe), `trend_not_aligned` y `no_rsi_cross`.
- `StrategyRejectionCode` suma `` `trend:${TrendRejectionCode}` ``.
- Se agrega la sobrecarga `advise(input: TrendAdviseInput): Advice<TrendSignalPlan>`.
- **Ajustes de tipos que vienen con esto:**
  - `candles4h` y `dailyTrend` salen de `AdviseBase` y pasan a las entradas que los usan.
  - `BotSignalPlan` pasa a `Extract<SignalPlan, { kind: 'grid' | 'dca' }>`.
  - En `engine.ts`, `BotStrategy` pasa a `Extract<MetricsStrategy, 'grid' | 'dca'>`.

### 5. `direct-sim`: entrada a mercado y objetivo taker

Hay dos cambios chicos en los tipos (`src/backtest/types.ts`), los dos explícitos y no opcionales:

- `DirectSignal.entry: { type: 'limit'; price: number } | { type: 'market' }`.
- `DirectSignal.takeProfitOrder: 'limit' | 'market'`, que se copia a `DirectPosition`. El breakout pasa `'limit'` (una línea en `directOrderOf` del motor de 1h) y su comportamiento no cambia.

**Reglas nuevas:**

- **`openDirect` con entrada `market`:**
  - Si la vela abre en el stop o más allá: `cancelled / gap_through_stop`, la misma regla que la límite (ver la decisión 3 para el CEO).
  - Si no, se llena a la apertura con deslizamiento en contra y comisión taker, y devuelve `open`. Nunca devuelve `pending`, y `validUntil` no se usa.
- **`stepDirect` con `takeProfitOrder: 'market'`:**
  - **Disparo al tocar:** en un long, `high ≥ objetivo`; en un short, `low ≤ objetivo`.
  - **Salida:** al precio del objetivo, con deslizamiento en contra y comisión taker.
  - **Si la vela abre más allá:** sale igual al precio del objetivo con deslizamiento, sin la mejora de la apertura (ver la decisión 2).
  - **Lo que no cambia:**
    - el stop gana si stop y objetivo caen en la misma vela;
    - en la vela de la entrada el objetivo no se evalúa;
    - la liquidación sigue igual (el objetivo nunca es liquidación).
- Con `limit`, todo queda exactamente como hoy.

### 6. El motor intradía: `src/backtest/intraday-engine.ts`

```ts
interface TrendRunSpec {
  period: { from: number; to: number };      // [from, to); to ya recortado a la última vela de 5m
  configs: { trend: TrendPullbackConfig; hourly: HourlyRegimeConfig; risk: RiskConfig; makerFeeRate: number };
  costs: Costs;                              // en la corrida ×2 llegan multiplicados; los planes usan los normales
  initialCapital: number;
}
function runTrendBacktest(data: IntradayData, spec: TrendRunSpec): TrendRunResult;
```

Es determinista y sin E/S. Avanza con un **reloj de 5m regular** sobre `[from, to)`, con punteros sobre cada serie; nunca mira más allá de la vela actual. En cada paso `t`, con `T = t + 5m`:

1. **Entrada programada.** Si hay una entrada decidida en `decidedAt === t` y existe la vela de 5m que abre en `t`, se llama a `openDirect` con la orden a mercado del plan: cantidad, stop, objetivo, `riskUsdt`, margen y liquidación del plan, sin recalcular nada al llenarse.
   - Si falta esa vela de 5m (hueco), la entrada se descarta y suma a `entriesDropped`.
   - Si la orden se cancela (`gap_through_stop`), suma a `entryCancelledGap`.
2. **Funding.** A la posición abierta se le aplican las filas con `floor5m(fundingTime) ≤ t` y `floor5m(fundingTime) > openedAt`. Una posición que se llenó en la apertura de las 08:00 no paga la fila de las 08:00, porque abrió justo después de la liquidación. Una que cerró dentro de la vela de las 07:55 tampoco: ya no está abierta en el paso de las 08:00. El precio de marca se completa como hoy (`markPriceOf`) y se cuentan los `fundingMarkFallbacks`.
3. **Avance de la posición** con la vela de 5m (`stepDirect`). Si se cierra:
   - se registra en la cuenta (`recordClosedTrade`, que actualiza el capital compuesto, los resultados del día y el capital al inicio del día);
   - se arma la operación con su contexto.

   Si falta la vela de 5m con la posición abierta, no se avanza y se cuenta (`openTradeGaps5m`). La vela siguiente que sí existe aplica la regla de "abre más allá del stop".
4. **Si `T` es un cierre de 15m** (`T % 15m === 0`):
   1. **Patrimonio:** capital realizado más la marca a mercado al cierre de la vela de 5m. Es la curva del drawdown, valuada a mercado como pide la hipótesis.
   2. **Si `T` es además un cierre de 1h:** se calcula una sola vez `readHourlyTrend` con las 1000 velas de 1h que cierran hasta `T` (la que cierra en `T` incluida). La lectura se guarda para los tres cierres de 15m siguientes.
   3. **Decisión en `T`**, si existe la vela de 15m que cierra en `T`. La precedencia del conteo es esta:
      1. **Huecos:** se cuenta `skipped_gap` (con la serie) si pasa alguna de estas:
         - la ventana de 200 velas de 15m cruza un hueco (`starts15m`);
         - la ventana de 1000 velas de 1h cruza un hueco (`starts1h`);
         - la última vela de 1h cerrada no es la del último cierre de hora (`lectura.closedAt !== floor(T / 1h) × 1h`).
      2. **Lugar ocupado** (posición abierta o entrada programada): se llama a `advise` igual. Si devuelve algo distinto de `none`, se cuenta `risk:max_open_bots`. Es lo que pide la hipótesis ("las señales con la operación abierta se cuentan como `max_open_bots`").
      3. **Si no:** `advise({ strategy: 'trend', … })` con:
         - `capital` = el capital realizado (compuesto);
         - `riskState = riskStateOf(cuenta, 0, T)`;
         - `fundingRate` = la última tasa liquidada hasta `T`.

         Si da `signal`, la entrada se programa para la apertura `T`. Los rechazos se cuentan por código (`trend:…`, `risk:…`) y los "sin setup", por código en `noSetups` (informativo).
5. **Fin de los datos:** lo abierto se cierra al cierre de la última vela de 5m (`closeDirectAtClose`, `end_of_data`), y una entrada programada sin vela suma a `entriesDropped`.

**Por qué no mira el futuro (regla 5):**

- La 1h solo entra por la lectura de la vela que cierra hasta `T`, y `planTrendPullback` rechaza una lectura que no sea la última cerrada.
- La 15m entra como ventana que termina en la vela que cierra en `T`.
- Los pivotes se confirman con las 2 velas de la derecha ya dentro de esa ventana.
- La ejecución usa la vela de 5m que abre en `T`.
- El funding de decisión es el último liquidado.
- La tendencia diaria del contexto usa `lastClosedDailyIndex(T)`.

**Datos (`src/backtest/intraday-data.ts`):** es el único módulo nuevo que lee la caché, como `data.ts`.

- **`IntradayData`:** `symbol`, `filters` con `fetchedAt`, `candles5m/15m/1h/1d`, `funding`, `candleGaps` y `fundingGaps` por serie, los `starts` de cada serie (`segmentStarts`) y `dailyTrends` (con la misma función de `assemble.ts`).
- **Historia antes de `from`:**
  - 1h: `windowCandles` horas (1000 h, unos 42 días);
  - 15m: `max(entryWindowCandles × 15m, atrPercentileDays)` (30 días);
  - 1d: `trend.historyDays` (200 días);
  - funding: 24 h;
  - 5m: desde `from`.
- `to` se recorta a la última vela de 5m de la caché, que es la fecha final que pide la hipótesis. El informe la publica como `period.lastCandle5m`.
- Si falta algo, salen los errores de siempre (`MissingCandlesError`, `MissingFundingError`, `MissingFiltersError`), con el comando a correr.

**Resultado:**

```ts
interface TrendRunResult {
  trades: TrendTrade[];
  signals: SignalEvent[];                 // strategy 'trend'
  noSetups: Record<string, number>;
  equity: EquityPoint[];                  // un punto por cierre de 15m
  finalCapital: number;
  stageDrawdownWouldPauseAt: number | null;
  dataNotes: { entriesDropped: number; entryCancelledGap: number; openTradeGaps5m: number; fundingMarkFallbacks: number };
}
```

**La cuenta:** `account.ts` suma el modo `compound`, que funciona así:

- `signalCapital` y `currentCapital` son el capital realizado.
- En el `RiskState`, `stageStartCapital` es igual al capital realizado, así `stage_drawdown` nunca corta la corrida, como pide la hipótesis.
- `stageDrawdownWouldPauseAt` se anota igual que en la corrida fija: la primera vez que el capital realizado cae un 30% desde los 100 iniciales.
- La cuenta guarda `dayStart = { day, capital }`, el capital realizado a las 00:00 UTC del día de la última operación. `riskStateOf` lo entrega como `dayStartCapital`: si `now` es de otro día, es el capital realizado actual.
- `recordClosedTrade` guarda `netPnlUsdt` en el resultado del día.

`MetricsStrategy` suma `'trend'`. Hay que revisar los `Record<MetricsStrategy, …>` exhaustivos de `study.ts`, `report.ts` y `tracking/`: la tendencia no llega al papel ni a `signals_strategy_check`.

### 7. Contexto de cada operación: `src/backtest/trend-context.ts`

Es una función pura que arma el contexto al registrar el cierre, con lo que se sabía en la decisión `T` (el plan trae lo de la estrategia). Va en el JSON, en `trades[].context`, y es solo informativo.

| Campo | Definición |
| --- | --- |
| `asuncion.date`, `asuncion.time`, `asuncion.hour`, `asuncion.weekday` | Fecha, hora y día de la semana del **llenado de la entrada** (`openedAt`) en `America/Asuncion` (IANA, con `Intl.DateTimeFormat`). Antes de oct-2024 hay horario de verano e invierno y la base IANA lo resuelve sola |
| `inSchedule` | `fromHour ≤ hour < toHour` (09:00 incluido, 23:00 excluido) |
| `adx1h`, `ema50`, `ema200` | De `plan.hourly` |
| `priceToEma200Pct` | `(c − EMA200) / EMA200`, con signo, como fracción (`c` = cierre de la vela de 15m de la señal) |
| `emaSpreadPct` | `(EMA50 − EMA200) / EMA200`, con signo |
| `dailyTrend`, `dailyTrendRelation` | Lectura Donchian 1d en `T` y su relación con el lado: `a_favor`, `en_contra`, `ninguna` o `sin_datos` |
| `atr15m`, `atr15mPct`, `atr15mPercentile` | ATR 14 de la señal, ATR ÷ `c` y su percentil (0 a 100: porcentaje de las velas de 15m de los últimos **N = 30 días** hasta `t` inclusive cuyo ATR% es ≤ el actual). Sale de una serie de ATR% precalculada por tramo contiguo. Si el tramo no tiene 30 días: `null` |
| `rsi`, `rsiPrev` | RSI de 15m en `t` y en `t − 1` |
| `fundingRateAtDecision`, `fundingUsdt` | Última tasa liquidada en `T` y funding cobrado o pagado en la operación |
| `stopPct`, `takeProfitPct`, `rewardRisk` | Del plan |
| `swingIndexAgo` | Variante B: cuántas velas atrás estaba el pivote |
| `atrStopPrice`, `atrTakeProfitPrice` | Stop y objetivo que daría la variante A, también en las operaciones de B (columnas W y X de la planilla) |
| `barsToExit15m`, `durationMinutes` | `ceil((closedAt − openedAt) / 15m)` y la duración en minutos |

**Por qué N = 30 días:** son unas 2.880 velas de 15m, un mes de volatilidad. Es lo bastante largo para que el percentil diga "volatilidad alta o baja para este régimen", y lo bastante corto para seguir los cambios de régimen de BTC entre 2021 y 2026. No decide nada, así que no es una variante.

**`TrendTrade`** = `ClosedTrade` (con `strategy: 'trend'` y `riskUsdt` = el 1R del plan) más estos campos:

- `decidedAt`, `entryPrice` (el llenado), `exitPrice`;
- `signalClose`, `stopPrice`, `takeProfitPrice`;
- `quantity`, `notional`, `leverage`;
- `rMultiple`, `capitalAfterUsdt` y `context`.

**Formato listo para TB-45.** Cada columna de la pestaña Operaciones sale de un campo:

| Columna | Campo |
| --- | --- |
| B Fecha | `context.asuncion.date` + `time` |
| C Dirección | `side` (Long o Short) |
| D Tipo de mercado | `plan.direction` (Alcista o Bajista) |
| E Precio entrada | `entryPrice` |
| F Stop loss | `stopPrice` |
| G Precio salida | `exitPrice` |
| H ¿Respeté? | Siempre "Sí" |
| I Notas | `exitReason` |
| J Riesgo $ | `riskUsdt`. La planilla usa capital inicial × 1%: TB-45 lo aclara |
| K Tamaño | `quantity` |
| L Bruto | `grossPnlUsdt` |
| M Comisiones | `feesUsdt` |
| N Neto | `netPnlUsdt` |
| O R | `rMultiple` |
| P Capital | `capitalAfterUsdt` |
| T ADX | `context.adx1h` |
| U RSI | `context.rsi` |
| V ATR | `context.atr15m` |
| W y X | `atrStopPrice` y `atrTakeProfitPrice` |
| Z Apalancamiento | `leverage` |

Q, R y S (pico, drawdown y racha) se derivan del orden por `closedAt`. El funding va en una columna extra.

### 8. Informe: `src/backtest/trend-report.ts`

Son funciones puras: de los resultados salen el texto de la consola y el JSON. Se corren dos corridas por comando, la de **costos normales** y la de **costos ×2** (`scaleCosts` con `stressCostMultiplier`; los planes se arman con los costos normales, como hoy).

**Por corrida, en total y por año** (año UTC del cierre de la operación; el último año es parcial):

- `n`, % de aciertos (neto > 0), expectativa en USDT y en R;
- PF en USDT (`computeMetrics`) y PF en R (helper nuevo `profitFactorR` en `metrics.ts`, sin tocar `Metrics`);
- drawdown máximo sobre el patrimonio valuado a mercado. Por año, con la curva de ese año y el patrimonio al inicio del año como pico inicial;
- peor racha (`longestLosingStreak`), comisiones y funding;
- `t` y operaciones necesarias (`assessSignificance` sobre `resultsInR`).

**Descartes por motivo, en total y por año** (año UTC de `T`):

| Motivo | Código |
| --- | --- |
| Apalancamiento > 5x | `trend:max_leverage` |
| Cantidad por debajo del mínimo | `trend:min_notional` y `trend:min_qty` |
| Costos sobre la ganancia | `risk:cost_to_profit` |
| Límite diario | `risk:daily_losses` |
| Lugar ocupado | `risk:max_open_bots` |
| Swing del lado equivocado o sin swing | `trend:swing_wrong_side` y `trend:no_swing` |
| Liquidación cerca | `trend:liquidation_too_close` |
| Resto de los rechazos | Por código |
| Huecos | `skipped_gap`, `entriesDropped`, `entryCancelledGap` y `openTradeGaps5m` |

También se listan los motivos de salida (`take_profit`, `stop`, `liquidation`, `end_of_data`).

**Informativo, sin veredicto:**

- **Franja de 09 a 23 h de Asunción:** filtro `context.inSchedule` sobre las mismas operaciones. Muestra n, % de aciertos, expectativa en R y PF.
- **Maker:** cada operación se recalcula con `makerRepricing(trade, costs)`, una función pura sobre las mismas operaciones:
  - la entrada pasa a `signalClose`, sin deslizamiento y con comisión maker;
  - si salió por objetivo, sale a `takeProfitPrice` con comisión maker y sin deslizamiento;
  - el stop y `end_of_data` quedan iguales;
  - el 1R no cambia.

  Muestra n, expectativa en R y PF.
- **Costos ×2:** la segunda corrida completa: n, expectativa en USDT y en R, drawdown y t.
- **Tramo de validación:** expectativa en R y n de las operaciones abiertas desde el corte `from + 70%` (redondeado hacia abajo a las 00:00 UTC, la misma regla que el estudio).
- `stageDrawdownWouldPauseAt`.

**Veredicto** (`trendVerdict`, sobre la corrida de costos normales). Lleva cada condición con su valor y si pasa:

| Condición | Pasa si |
| --- | --- |
| Expectativa | Expectativa en R > 0 |
| Profit factor | PF en USDT > `minProfitFactor` (1,3) |
| Significancia | `t > minTStatistic` (3), `n ≥ minTradesForSignificance` (30) y `n ≥` operaciones necesarias |
| Operaciones | `n ≥ minTradesForApproval` (100) |
| Drawdown | Drawdown < `maxDrawdownForApproval` (30%) |

El resultado se decide en este orden:

1. Expectativa en R < 0: **"descartada"**.
2. Pasan las cinco: **"aprobada"**.
3. Falla la significancia o las operaciones: **"no concluyente"**, con las demás condiciones listadas.
4. Si no: **"no aprobada"**, con la que falla (PF, drawdown o expectativa exactamente 0).

Siempre sale también la frase de la hipótesis: "no concluyente no habilita dinero real".

**JSON:** `data/backtest/<AAAAMMDD-HHmmss>-trend-<a|b>-<par>.json`, en una sola línea, con `schemaVersion: 1` y `kind: 'trend'`.

| Campo | Qué tiene |
| --- | --- |
| `createdAt`, `command`, `hypothesis` | La ruta de la hipótesis de TB-40 |
| `whatItMeasures` | La aclaración de "Qué mide y qué no" |
| `assumptions` | `filters` con `fetchedAt`, `costs`, `configs` (`trend`, `hourly`, el `risk` efectivo, `dailyTrend`) y `fillRules` |
| `data` | Velas por serie, huecos por serie, filas y huecos de funding |
| `period` | `from`, `to`, `lastCandle5m` y `validationCut` |
| `variants` | Conteo de `trend` y regla del protocolo |
| `base` y `costsX2` | `total`, `byYear`, `significance`, `discards` (total y por año), `exitReasons`, `dataNotes` y `stageDrawdownWouldPauseAt` |
| `informative` | `schedule`, `maker` y `validationTail` |
| `verdict` | Cada condición y el resultado |
| `trades` | De la corrida normal, con `context` |
| `equityDaily` | Un punto por día |

La consola muestra lo mismo en tablas, con este orden de secciones: Qué mide, Datos, Variantes, Resultado total, Por año, Costos ×2, Descartes, Informativo, Veredicto y la ruta del JSON.

### 9. El comando

```bash
pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant a --from 2021-01-01 --to <AAAA-MM-DD>
pnpm backtest --strategy trend --symbol BTCUSDT --trend-variant b --from 2021-01-01 --to <AAAA-MM-DD>
```

- `--strategy trend` deriva en `parseBacktestArgs` hacia `parseTrendBacktestArgs`, en `src/commands/backtest-trend-args.ts`. Cada opción se maneja así:
  - **`--trend-variant a|b`:** obligatoria; `a` es `atr` y `b` es `swing`.
  - **`--symbol`:** un solo par en USDT. `all` da error.
  - **`--from` y `--to`:** `--to` es inclusivo y el motor lo recorta a la última vela de 5m de la caché.
  - **Las opciones del DCA, el Grid y el breakout, `--mode` y `--capital`:** dan error con `trend`. La corrida es siempre continua y compuesta.
- **`--strategy all` no incluye `trend`.** No es una estrategia habilitada del bot en vivo.
- **Registro de variantes:**
  - `variants.ts` suma `'trend'` a `STRATEGIES` y a `VariantCount` (solo si se pide, como el breakout).
  - Cada corrida escribe una línea con `strategies: ['trend']`, `mode: 'single'`, `tried: { trend: 1 }` y `params: { trendStop: 'atr' | 'swing', capital: 'compound' }`.
  - Correr A y B sobre el mismo período cuenta 2 variantes de `trend`, sin mezclarse con `grid`, `dca` ni `breakout`.
  - Las líneas viejas siguen siendo válidas (el enum solo crece).
  - El grid de 1h va a usar otro nombre (`grid1h`) en su ticket.
- **Datos de la caché que necesita.** Con `--from 2021-01-01`, algunos ya los baja TB-41:

```bash
pnpm candles:sync --symbol BTCUSDT --interval 15m --interval 1h --from 2020-11-01
pnpm candles:sync --symbol BTCUSDT --interval 1d --from 2020-06-15
pnpm candles:sync --symbol BTCUSDT --interval 5m --from 2021-01-01
pnpm funding:sync --symbol BTCUSDT --from 2020-12-31
```

Hacen falta 5m, 15m, 1h, 1d, el funding y los filtros. **No hacen falta velas de 4h.**

**Sobre las velas de 5m.** El encargo dice "5m no", pero la hipótesis commiteada las exige en tres lugares:

- "lo decidido al cierre de una vela se ejecuta en la apertura de la vela siguiente (la primera vela de 5m posterior)";
- "las salidas se simulan con velas de 5m";
- "la fecha final es la de la última vela cerrada de 5m".

Simular con 15m sería otra hipótesis. Ver la decisión 1 para el CEO. El motor no depende de que sean 5m: recibe la serie de ejecución como dato.

## Datos

- **Base (Neon):** sin cambios. Sin migraciones.
- **Caché de velas:** suma la serie de 5m de BTCUSDT, unas 630.000 velas para 2021 a 2026 (del orden de 60 a 100 MB en SQLite).
  - Si TB-41 no agregó `5m`, la parte 0 del plan suma `'5m'` a `INTERVALS` e `INTERVAL_MS` (`src/exchange/types.ts`), al mapa del SDK (`src/exchange/rest.ts`) y a `candles:sync`.
  - **Ojo:** `market.ts` valida `intervals` del bot en vivo con el mismo enum. Conviene un enum aparte para el vivo, para que `5m` siga sin aceptarse ahí.
- **`variants.jsonl`:** el enum suma `trend`.
- **JSON del backtest:** es un archivo nuevo, de otro `kind`. Los JSON de `grid`, `dca` y `breakout` no cambian.
- **`RiskConfig`:** campo opcional sin valor por defecto, así que la foto y el hash del papel no cambian (ver la sección 1).

## Seguridad y costos

- **El bot no opera (regla 1):** todo es backtest local. Sin endpoints `TRADE` y sin API key; la descarga de velas usa los endpoints públicos de siempre.
- **Sin recursos nuevos:** nada en la nube, sin dependencias, sin consultas a Neon.
- **Costo de la descarga:** de 5m son unos 420 pedidos de 1.500 velas, dentro del control de peso actual (`weight-gate.ts`). Una sola vez; después, solo lo que falta.
- **Disco local:** unos 100 MB más en `data/candles/` (ignorada por git).
- **Tiempo de corrida estimado:**
  - el reloj de 5m da unos 630.000 pasos;
  - las decisiones de 15m, unas 210.000, cada una con RSI, ATR y pivotes sobre 200 velas;
  - las lecturas de 1h, unas 52.000 sobre 1000 velas.

  Del orden de 10 a 60 segundos por corrida, el doble con costos ×2.

## Plan de implementación

Todo es backend: no intervienen base de datos ni frontend. Colección de Postman: no aplica (el proyecto no expone HTTP). Cada parte se termina sola, deja `pnpm typecheck`, `pnpm lint` y `pnpm test` en verde y tiene hasta unos 8 archivos.

**Parte 0, solo si TB-41 no lo hizo: velas de 5m en la caché.**
- `src/exchange/types.ts`, `src/exchange/rest.ts`: `'5m'` en `INTERVALS`, `INTERVAL_MS` y el mapa del SDK.
- `src/config/market.ts`, `src/config/market.test.ts`: enum de temporalidades en vivo sin `5m`.
- `src/commands/candles-sync-args.ts` y su test: `--interval 5m`.
- `docs/candles.md`.

**Parte 1: riesgo propio en `risk/` y capital compuesto.**
- `src/config/risk.ts` (y `risk.test.ts`): `maxDailyLossPct` opcional, sin valor por defecto. Test: `defaultRiskConfig` no lo trae.
- `src/risk/rules.ts` y `rules.test.ts`: la regla del −3%, `dayStartCapital`, `netPnlUsdt` y el fallo cerrado si faltan.
- `src/backtest/account.ts` y `account.test.ts`: modo `compound`, `dayStart` y `netPnlUsdt` en los resultados.
- `docs/risk-and-goals.md`: el límite diario en % (apagado por defecto) y el capital compuesto del backtest de TB-40.

**Parte 2: `direct-sim` con entrada a mercado y objetivo taker.**
- `src/backtest/types.ts`: `entry` como unión y `takeProfitOrder`.
- `src/backtest/direct-sim.ts` y `direct-sim.test.ts`: los casos nuevos, y los de hoy sin cambios.
- `src/backtest/engine.ts`: `directOrderOf` pasa `takeProfitOrder: 'limit'`.
- `docs/backtest.md` §4: las reglas de la entrada a mercado y del objetivo taker.

**Parte 3: configuración y régimen de 1h.**
- `src/config/hourly-regime.ts` y su test.
- `src/config/trend-pullback.ts` y su test (incluido que el `risk` propio pasa por `parseRiskConfig` y respeta los topes).
- `src/regime/hourly.ts` y `hourly.test.ts`.
- `src/regime/index.ts`.

**Parte 4: la estrategia y su resumen para `risk/`.**
- `src/strategies/trend-pullback/types.ts`, `swing.ts`, `plan.ts`, `index.ts`.
- `src/strategies/trend-pullback/plan.test.ts` y `swing.test.ts`.
- `src/risk/summarize-trend.ts` y `summarize-trend.test.ts`; la exportación en `src/risk/index.ts`.

**Parte 5: la rama `trend` de `advise`.**
- `src/signals/advise.ts`, `src/signals/index.ts` y el test de `advise`.
- `src/metrics/types.ts`: `'trend'` en `MetricsStrategy`.
- `src/backtest/engine.ts`: `BotStrategy` y `BotSignalPlan` con `Extract`.
- Lo exhaustivo de `study.ts`, `report.ts` y `tracking/` que el typecheck marque. Si suma más de 8 archivos, `MetricsStrategy` pasa a la parte 6.

**Parte 6: datos y motor intradía.**
- `src/backtest/intraday-data.ts`, `src/backtest/intraday-engine.ts`.
- `src/backtest/trend-context.ts` y `trend-context.test.ts`.
- `src/backtest/intraday-engine.test.ts`.
- `tests/helpers/intraday-scenarios.ts`: velas de 5m, 15m y 1h coherentes armadas desde una sola serie de 5m.
- `src/backtest/index.ts`.

**Parte 7: informe, veredicto y registro de variantes.**
- `src/backtest/trend-report.ts` y `trend-report.test.ts`: tablas, JSON, por año, descartes, informativo, `makerRepricing` y `trendVerdict`.
- `src/metrics/metrics.ts` y `metrics.test.ts`: `profitFactorR`.
- `src/backtest/variants.ts` y `variants.test.ts`: `trend`.

**Parte 8: el comando y la documentación.**
- `src/commands/backtest-trend-args.ts` y su test.
- `src/commands/backtest-args.ts`: la derivación con `--strategy trend` y el uso.
- `src/commands/backtest.ts`: corre el motor intradía, normal y ×2, registra la variante y escribe el JSON.
- `docs/backtest.md`: sección nueva "Tendencia de 1h (TB-40)" con datos, comando, reglas, informe y JSON.
- La línea de `pnpm backtest` en `CLAUDE.md`.
- `docs/strategy.md`: la regla de la tendencia de 1h.
- `docs/glossary.md`: los términos del reporte.

**Después del merge,** no en estas partes: correr las variantes A y B con el período de la hipótesis, y anotar los números en "Resultados" de TB-40 con los campos que pide la hipótesis.

### Tests clave

| Qué se prueba | Dónde | Casos |
| --- | --- | --- |
| **Sin mirar el futuro: 1h** | `hourly.test.ts`, `plan.test.ts`, `intraday-engine.test.ts` | Con decisiones en T = 10:15, 10:30 y 10:45, la lectura es la de la vela 09:00–10:00, y a las 11:00 ya es la de 10:00–11:00. Cambiar valores de la vela de 1h en curso (la que cierra después de T) no cambia la decisión. `planTrendPullback` rechaza con `stale_hourly` una lectura del futuro (`closedAt > T`) o vieja (`T ≥ closedAt + 1h`) |
| **Sin mirar el futuro: pivotes** | `swing.test.ts`, `plan.test.ts` | Un mínimo en `p` no vale en `t = p + 1`: se usa el pivote anterior o da `no_swing`. Sí vale en `t = p + 2`. Los empates con los vecinos no son pivote. En el short, lo mismo con los máximos |
| **Invariancia por recorte** | `intraday-engine.test.ts` | Correr el motor con los datos cortados en un instante X y con los datos completos da las mismas señales y operaciones decididas antes de X. Cubre 1h, 15m, pivotes, funding y 5m de una vez |
| **Cruce del RSI** | `plan.test.ts` (con velas armadas para RSI conocidos) | Long con `RSI[t−1] = 39,9` y `RSI[t] = 40`: sí. Con `RSI[t−1] = 40`: no. Con `RSI[t] = 39,99`: no. Short simétrico con 60. Dirección bajista con cruce de 40 hacia arriba: no. ADX 24,9 con cruce: `regime_not_trending`. EMAs alineadas pero cierre del otro lado de la EMA 200: `trend_not_aligned` |
| **Redondeo y apalancamiento** | `plan.test.ts` | Stop y objetivo redondeados hacia afuera al tick, con R:R ≥ 2 en ticks. Cantidad hacia abajo al `stepSize`. Nocional ÷ capital = 1,7 da 2x. 5,01 da `max_leverage`. Nocional < 50: `min_notional`. Cantidad que redondea a 0: `min_qty`. Stop de 0,2% en BTC: `cost_to_profit` en `advise` |
| **Límite diario** | `rules.test.ts`, `account.test.ts`, `intraday-engine.test.ts` | 3 pérdidas seguidas bloquean hasta las 00:00 UTC. Una ganancia en el medio corta la racha. La suma del día ≤ −3% del capital a las 00:00 bloquea, y exactamente −3% también. La pérdida cuenta en el día del cierre. El límite no cierra lo abierto. Al día siguiente vuelve a abrir. Sin `maxDailyLossPct` (DCA), nada cambia. Con la regla activa y sin `dayStartCapital`: `invalid_input` |
| **Paridad con `direct-sim`** | `direct-sim.test.ts`, `intraday-engine.test.ts` | (1) Los tests actuales del breakout (límite y TP maker) pasan sin cambios. (2) Entrada a mercado: llenado a la apertura con deslizamiento y comisión taker; si abre más allá del stop, `gap_through_stop`. (3) Objetivo taker: `high = objetivo` dispara (con maker no dispararía); sale con deslizamiento; si la vela abre más allá, sale al objetivo con deslizamiento, sin mejora; si caben stop y objetivo, gana el stop; en la vela de la entrada el objetivo no se evalúa. (4) Para una secuencia de velas de 5m armada, la operación del motor intradía es idéntica campo por campo a llamar a mano a `openDirect`, `applyDirectFunding` y `stepDirect` |
| **Funding a 5m** | `intraday-engine.test.ts` | La fila de las 08:00 no la paga una posición llena en la apertura de las 08:00, y sí una abierta a las 07:55 que sigue abierta. La paga el largo con tasa positiva |
| **Capital compuesto** | `account.test.ts`, `intraday-engine.test.ts` | La cantidad de la segunda operación sale del capital después de la primera. Una caída del 30% no corta la corrida y queda en `stageDrawdownWouldPauseAt` |
| **Informativo y veredicto** | `trend-report.test.ts` | 09:00 de Asunción entra y 23:00 no. Una fecha de julio de 2022 (UTC−4) y una de 2025 (UTC−3) caen en la hora correcta. `makerRepricing` cambia solo la entrada y el objetivo. Cada rama del veredicto. Por año: una operación que cierra el 1 de enero a las 00:00 UTC cuenta en el año nuevo |
| **Comando y variantes** | `backtest-trend-args.test.ts`, `variants.test.ts` | `--trend-variant` obligatoria. Las opciones de otras estrategias dan error. `--symbol all` da error. La línea de `trend` cuenta aparte, y las líneas viejas siguen siendo válidas |

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **El encargo dice "5m no" y la hipótesis exige 5m** | Decisión 1 para el CEO. El motor recibe la serie de ejecución como dato, así que cambiarla no cambia el diseño |
| **Un hueco de 1h bloquea hasta 42 días** de decisiones, por la ventana de 1000 velas | Es la regla de hoy ("igual que hoy", dice la hipótesis). El informe cuenta `skipped_gap` y publica los huecos por serie; si hay muchos, se ve |
| **Pivotes dentro de la ventana de 200 velas:** la hipótesis dice "sin límite de antigüedad" | Que no haya ningún mínimo estricto de 2 velas en 50 horas no pasa en la práctica. Si pasa, sale como `trend:no_swing` y se cuenta (decisión 4) |
| **Choque de nombres:** ya existe `src/config/trend.ts` (la tendencia diaria) | La estrategia se llama `trend-pullback` en carpetas y archivos, y "tendencia de 1h" en la documentación. En `variants.jsonl` y en las métricas es `trend` |
| **El hash del papel cambia si se toca `RiskConfig`** | Campo opcional sin valor por defecto, con un test que lo protege |
| **Tipos que se ensanchan** (`MetricsStrategy`, `SignalPlan`): el typecheck marca lugares del motor de 1h, del estudio y de `tracking/` | La parte 5 los acota con `Extract`. La tabla `signals` de Neon no admite `trend` y no hace falta: el papel no corre esta estrategia |
| **Rendimiento** (630.000 pasos y ventanas repetidas) | Una lectura de 1h por hora, no por cada 15m. Si `advise` en cada cierre de 15m resultara lento, el motor puede saltear la llamada cuando la lectura de 1h no es de tendencia: no cambia ningún conteo de la hipótesis, solo `noSetups` informativo |
| **Neto exactamente 0:** la cuenta marca "pérdida" si el neto es ≤ 0 y la hipótesis dice < 0 | Con comisión taker de ida y vuelta, un neto de 0 exacto no ocurre. No se toca `account.ts` por eso |
| **Cierres a las 00:00 UTC exactas** (fin de la vela de 23:55) cuentan en el día nuevo | Es la convención actual (`closedAt = closeTime + 1`). Se documenta |
| **Muestra no independiente y período ya mirado por el CEO** | Lo dice la hipótesis. El informe repite que un t apenas arriba de 3 es optimista |

## Decisiones para el CEO

1. **Velas de 5m.** La hipótesis commiteada dice que la ejecución y las salidas se simulan con velas de 5m y que la fecha final es la de la última vela de 5m. El encargo dice "5m no". **Recomiendo 5m.**
   - Simular con 15m es otra hipótesis (un archivo nuevo), y además más ambigua dentro de la vela.
   - Costo de las 5m: una descarga de unos 420 pedidos y unos 100 MB locales, más la parte 0 si TB-41 no agregó la temporalidad.
2. **Objetivo taker cuando la vela abre más allá.** La hipótesis dice "sale con deslizamiento y comisión taker" y "si la vela abre más allá, sale al precio del objetivo, sin mejora". **Recomiendo leerlo así:** en los dos casos, el precio del objetivo con el deslizamiento en contra y comisión taker. Es lo pesimista y lo coherente con el stop. La otra lectura (sin deslizamiento en el gap) cambia muy poco.
3. **Entrada a mercado con la vela abriendo más allá del stop.** La hipótesis no lo dice; solo pasa con un hueco o un salto real. **Recomiendo cancelar sin abrir y contarlo** (`entryCancelledGap`), la misma regla que el breakout. Se espera 0.
4. **Pivotes buscados dentro de la ventana de 200 velas de 15m** (unas 50 h), en lugar de "sin límite de antigüedad". **Recomiendo aceptarlo:** mantiene la ventana fija que hace iguales al backtest y al papel, y si alguna vez no hay pivote se cuenta como `trend:no_swing`. Si el CEO prefiere sin límite, se pasa el último pivote precalculado sobre toda la historia, y el papel tendría que cargar más historia.
5. **Una variante por comando** (`--trend-variant a|b`) en lugar de `both`. **Recomiendo una por comando:** una línea en `variants.jsonl` y un JSON por variante, como el resto del protocolo. La comparación A contra B va en el ticket.

### Decididas por el CEO

El CEO aceptó las recomendaciones de arquitectura:

- **Decisión 2:** el objetivo taker sale al precio del objetivo con deslizamiento en contra, también si la vela abre más allá.
- **Decisión 3:** si la vela abre más allá del stop, la entrada se cancela y se cuenta (`entryCancelledGap`).
- **Decisión 4:** los pivotes se buscan en la ventana de 200 velas de 15m; si no hay, se cuenta `trend:no_swing`.
- **Decisión 5:** una variante por comando (`--trend-variant a|b`).
- **Decisión 1 (5m):** TB-41 ya agregó `5m` a `INTERVALS`, al SDK y a `candles:sync` (con `LIVE_INTERVALS` para el vivo) y las velas ya están descargadas, así que la parte 0 no hace falta.

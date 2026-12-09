# Backtest de 1 a 2 años con métricas

- **Estado:** aprobado
- **Fecha:** 2026-12-09
- **Encargo:** TB-16 (más el cálculo de métricas de TB-15, sin el reporte semanal por Telegram). Simular de 1 a 2 años el Grid neutral y el DCA, con las mismas funciones de `strategies/` y `risk/` que usa el bot, comisiones, funding histórico real y deslizamiento, y decidir con números si cada estrategia se aprueba (expectativa positiva en validación, drawdown < 30%, ≥ 100 operaciones).

## Contexto

- **Lo que ya existe y se reutiliza tal cual:** la caché de velas (`src/market/candle-cache.ts`: `openCandleCache`, `loadCandles`, `MissingCandlesError`, huecos `gap`/`listing`) y su descarga (`candle-sync.ts`, `pnpm candles:sync`); el detector (`detectRegime`, causal: la lectura de la vela `t` usa solo datos hasta `t`); `planGridNeutral` y `shouldCloseGrid`; `buildDcaPlan` y `shouldCloseDca`; `calculatePositionSize`, `evaluateSignal`, `summarizeGridPlan` y `summarizeDcaPlan`. Todos son funciones puras.
- **Lo que falta:** no hay `src/backtest/` ni `src/signals/`. La cadena "régimen → plan → resumen → `evaluateSignal`" todavía no está escrita en ningún lado: el bot en vivo la va a necesitar igual que el backtest.
- **Funding:** solo existe `getFunding` (premiumIndex, la tasa actual). No hay funding histórico.
- **Filtros del par:** salen de `getExchangeInfo` (red). El backtest corre sin red.
- Las decisiones del CEO que trae el encargo (simular que se toman todas las señales que pasan `evaluateSignal`, velas de 1h y 4h, reglas pesimistas de llenado, cierre en la apertura siguiente, funding real, la optimización chica 70/30, las dos corridas, las métricas y la salida sin base de datos) se toman como fijas y no se repiten acá.

## Alcance

**Incluye:**
- Funding histórico (`GET /fapi/v1/fundingRate`) y filtros del par guardados en la caché local, con el comando `pnpm funding:sync`.
- `src/metrics/`: métricas como funciones puras, las mismas para backtest, papel y real (TB-15).
- `src/signals/advise.ts`: la cadena pura régimen → plan → resumen → reglas, compartida con el bot en vivo.
- `src/backtest/`: datos, línea de régimen, simulación del Grid y del DCA, estado de la cuenta, motor, estudio (optimización, validación, costos ×2, escalera) y el informe.
- `pnpm backtest`: tabla en consola y JSON en `data/backtest/`.

**Queda afuera:**
- El reporte semanal por Telegram (TB-15), el modo papel (TB-17) y escribir en la base (Neon no se toca).
- Desempatar velas ambiguas con velas de 15m. La investigación lo deja como "considerar". Con la regla del peor caso ya se cubre el riesgo, y queda como mejora si las métricas muestran muchas velas ambiguas.
- Optimizar otra cosa que el TP del DCA y el rango del Grid. Los parámetros de riesgo y las comisiones se fijan.
- Walk-forward con varias ventanas: con 100 a 300 operaciones quedarían muy pocas por ventana (ver la investigación).
- Pares deslistados o elegidos con otro criterio (ver "Riesgos": sesgo de supervivencia).

## Referentes

Base: [`docs/research/TB-16-backtest-referentes.md`](../research/TB-16-backtest-referentes.md).

| Tema | Qué hace este diseño | Por qué |
| --- | --- | --- |
| Stop y TP en la misma vela | **Se toma** (freqtrade, vectorbt): gana el stop | Es lo conservador, y lo que decidió el CEO |
| Llenado de órdenes límite | **Se adapta**: se llena solo si el precio **atraviesa** el nivel (compra: `low < nivel`; venta: `high > nivel`). freqtrade llena al tocar | Decisión del CEO; la bibliografía dice que tocar sobreestima los llenados |
| Stops | Se disparan al **tocar** (`low <= stop` / `high >= stop`) y salen a mercado, al peor entre el stop y la apertura de la vela, con `slippageRate` en contra | Un stop es un disparo, no una orden límite en cola. El peor precio cubre las velas que abren con salto |
| Varios niveles del Grid en una vela | **Se adapta**: se simulan los dos recorridos posibles de la vela (O→H→L→C y O→L→H→C) y se queda el de **menor resultado**. Con tres tramos, cada intervalo hace como mucho un ciclo por vela | Hummingbot permite un llenado por vela, y la investigación proponía no permitir la compra y su venta en la misma vela. El CEO fijó "como mucho un ciclo por nivel y por vela" y "gana el peor resultado": esta regla cumple las dos y se puede probar |
| DCA: llenado y TP en la misma vela | En la vela en que se llena una orden (la base incluida), el TP no se evalúa | La orden de TP nueva se arma después del llenado. Es el equivalente pesimista de "la compra y su venta no en la misma vela" |
| Comisiones | **Se toman** de la config: maker (`grid.makerFeeRate`) para las órdenes de la grilla y las DCA límite; taker (`risk.takerFeeRate`) para la base, los stops, los cierres a mercado y el TP del DCA (igual que supone `risk/` hasta confirmarlo en la app) | Una sola fuente, la misma que usa `risk/` |
| Deslizamiento | **Se agrega** (freqtrade no lo aplica): `risk.slippageRate` en contra en todo lo que sale a mercado | La regla 5 lo exige |
| Funding | **Se agrega** con las filas reales de `fundingRate`, sin suponer 8 h | El intervalo cambió con el tiempo (TB-2) |
| Sobreajuste | **Se toma**: corte cronológico 70/30, dos parámetros (uno por estrategia), se prefiere la meseta y se muestra el caso con costos ×2 | Punto 3 de la investigación |
| Librerías | **Se descartan**: el motor y las métricas son propios | Punto 4: ninguna modela Grid ni DCA, y las reglas 4, 5 y 7 piden control total |

## Diseño propuesto

```
data/candles/candles.db ─(lee)─ backtest/data.ts ──► BacktestData (velas 1h/4h, funding, filtros, huecos)
  velas · funding · filtros                                   │
        ▲                                                     ▼
  candles:sync / funding:sync              backtest/study.ts ──► engine.ts ──► dca-sim.ts / grid-sim.ts
                                               │             │      │
                                               │             │      ├─► signals/advise.ts ─► regime/ · strategies/ · risk/
                                               │             │      └─► account.ts (estado de riesgo y capital)
                                               ▼             ▼
                                         metrics/ (puro)   report.ts ──► consola + data/backtest/<archivo>.json
```

Solo `data.ts`, `report.ts` y el comando tocan disco. Todo lo demás es puro: datos y configuración entran, resultados salen. No hay reloj del sistema, red ni logs, igual que en `strategies/` y `risk/` (regla 7).

### 1. Datos de funding y filtros en la caché

**Adaptador (`src/exchange/`).** Se agrega un método, solo de lectura y sin key:

```ts
interface FundingRateRow {
  symbol: string;
  fundingTime: number;        // ms UTC, tal cual lo entrega Binance
  fundingRate: number;        // fracción (0.0001 = 0,01%)
  markPrice: number | null;   // null si Binance la manda vacía (pasa en filas viejas)
}
interface ExchangeAdapter {
  // ...lo que ya está
  getFundingRateHistory(symbol: string, opts: { startTime: number; endTime: number; limit: number }): Promise<FundingRateRow[]>; // ascendente
}
```

En `rest.ts` se suma el método del SDK al `Pick` (el developer confirma el nombre, probablemente `getFundingRateHistory`). Usa los mismos reintentos y la misma validación con Zod que el resto. Un `markPrice` vacío se convierte en `null`, nunca en 0. El peso se cuenta como 1 en `weight-gate`. Binance limita este endpoint aparte (500 pedidos cada 5 min por IP, y 100 con `limit > 200`), pero con unos 3 pedidos por par no se acerca, y un 429 ya lo maneja el ban existente.

**Caché (`src/market/`).** Tres tablas nuevas en el mismo archivo. Se agregan al `SCHEMA` de `openCandleCache`, que ya hace `CREATE TABLE IF NOT EXISTS`, así que una caché vieja se completa sola:

```sql
CREATE TABLE IF NOT EXISTS funding_rates (
  symbol TEXT NOT NULL, funding_time INTEGER NOT NULL,
  funding_rate REAL NOT NULL, mark_price REAL,           -- NULL si Binance no la trae
  PRIMARY KEY (symbol, funding_time)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS funding_coverage (             -- rango ya bajado por par (contiguo)
  symbol TEXT PRIMARY KEY, from_time INTEGER NOT NULL, to_time INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS symbol_filters (               -- exchangeInfo del momento del sync
  symbol TEXT PRIMARY KEY, tick_size REAL NOT NULL, tick_decimals INTEGER NOT NULL,
  step_size REAL NOT NULL, step_decimals INTEGER NOT NULL, min_qty REAL NOT NULL,
  min_notional REAL NOT NULL, fetched_at INTEGER NOT NULL) WITHOUT ROWID;
```

- **Por qué hay una tabla de cobertura:** las filas de funding no siguen una grilla fija (hay pares de 8 h, 4 h y 1 h, y el intervalo cambió con el tiempo). Por eso no se puede deducir qué falta mirando las filas, como hace `missingRanges` con las velas. `funding_coverage` guarda el rango confirmado. Un sync nuevo solo baja lo que queda antes de `from_time` o después de `to_time`, así que el rango cubierto sigue siendo uno solo.
- `src/market/funding-cache.ts` tiene cuatro funciones:
  - `saveFundingBatch(cache, symbol, rows, covered)`: las filas con `ON CONFLICT DO NOTHING` y la cobertura extendida, en una sola transacción.
  - `fundingMissingRanges(cache, symbol, from, to)`: devuelve cero, uno o dos rangos.
  - `loadFunding(cache, symbol, from, to)`: devuelve `{ rows, gaps }`. Lanza `MissingFundingError` ("Falta funding de SOLUSDT entre ... y .... Corré pnpm funding:sync --from ... para descargarlo.") si el rango no está cubierto.
  - `saveSymbolFilters` y `loadSymbolFilters`: la segunda devuelve los filtros y `fetchedAt`, o lanza `MissingFiltersError` con el comando a correr.
- **Huecos de funding:** dentro del rango cubierto, dos filas seguidas separadas por más de `maxFundingGapMs` (9 h por defecto: el intervalo más largo, 8 h, más 1 h de margen) cuentan como hueco. No se inventan filas: el hueco se informa en el JSON (`data.<par>.fundingGaps`) y en ese tramo no se cobra funding, que es lo optimista. Por eso se muestra la cantidad. Un hueco más corto en un par de 1 h o 4 h no se detecta (ver "Riesgos").
- **Sync (`src/market/funding-sync.ts`):** `syncFunding({ adapter, cache, logger, pageSize }, { symbols, from, to })`. Por cada par y cada rango que falta, pide de a una página (`limit` 1000) desde `startTime` y sube a `último fundingTime + 1` hasta recibir menos filas que `limit` o pasar `endTime`. Cada página se guarda con la cobertura confirmada hasta su última fila, y hasta `to` en la última página. Si se corta a la mitad, lo guardado sirve. Al final llama una vez a `getExchangeInfo(symbols)` y guarda los filtros con `fetchedAt`. Registra un log `funding_sync_series` por par (filas nuevas, total, desde, hasta, huecos, pedidos) y uno `symbol_filters_saved`.
- **Comando:** `pnpm funding:sync --from <AAAA-MM-DD> [--to <AAAA-MM-DD>] [--symbol <PAR>]...`. Sigue el patrón de `candles-sync.ts`. Para leer los argumentos, `parseCandlesSyncArgs` recibe una opción `allowInterval` (por defecto `true`). `funding:sync` la pasa en `false`, y un `--interval` da error con el uso correcto.

**Supuesto sobre los filtros:** todo el período usa el `exchangeInfo` **de hoy** (el del último `funding:sync`). Se toma a propósito: la pregunta es cómo le iría a la estrategia con las reglas actuales de Binance, que son las que va a encontrar con $20. El JSON guarda los filtros y su `fetchedAt`. Ver "Riesgos" para los filtros que cambiaron.

### 2. La cadena compartida: `src/signals/advise.ts`

Es la prueba de borrarlo: sin este módulo, el backtest y el bot en vivo repetirían cada uno el orden "régimen → plan → resumen → `evaluateSignal`", la forma de separar "no hay setup" de "rechazo" y los códigos. Cualquier diferencia entre las dos copias rompería la regla 7. Es una función pura:

```ts
type AdviseInput = {
  strategy: 'grid' | 'dca';
  candles1h: readonly Candle[];      // cerradas, hasta T; ventana de market.historyCandles (1000), como en vivo
  candles4h: readonly Candle[];      // cerradas, la última termina en o antes de T
  regime: RegimeReading;             // lectura de la última 4h cerrada
  fundingRate: number;               // la última tasa conocida en T
  filters: SymbolFilters;
  capital: number;                   // capital de la etapa
  riskState: RiskState;              // lo arma quien llama (backtest: account.ts; vivo: tracking/)
  configs: { grid: GridConfig; dca: DcaConfig; risk: RiskConfig };
};
type Advice =
  | { kind: 'none'; code: 'not_lateral' | 'regime_not_trending' | 'no_pullback' | 'insufficient_candles' }
  | { kind: 'strategy_rejected'; code: GridRejectionCode | DcaRejectionCode; reason: string }
  | { kind: 'risk_rejected'; code: RuleRejectionCode; reason: string; pause?: true }
  | { kind: 'signal'; plan: GridPlan | DcaPlan; summary: RiskSignalSummary };
export function advise(input: AdviseInput): Advice;
```

- **Grid:** `planGridNeutral` → `summarizeGridPlan` → `evaluateSignal`. **DCA:** `buildDcaPlan` → `summarizeDcaPlan` → `evaluateSignal`. Usa los mismos `config`/`riskConfig` en el plan y en el resumen.
- `kind: 'none'` significa que no hay setup, y no cuenta como señal. Todo lo demás es una **señal emitida**: si la rechaza la estrategia (por ejemplo `min_notional_per_grid`, `risk_budget`, `funding_extreme`) o `risk/`, cuenta como rechazada con su código, con el prefijo `grid:`/`dca:`/`risk:` en las métricas.
- El backtest la llama en cada evaluación. `signals/` en vivo (TB-13/TB-14) la usa igual y le agrega razones, puntaje y el bloque "Configurar en Binance".

**Refactor chico en `strategies/dca/`** (mismo motivo: un solo modelo de "cómo arma Binance las órdenes"). Hoy `orderPrices`, el precio del stop desde el SL% y `buildOrders` son privados de `plan.ts`. Pasan a `src/strategies/dca/levels.ts`, exportados:

```ts
dcaLevels(side, referencePrice, fields: Pick<BinanceDcaFields, 'priceDeviation' | 'stopLossPct' | 'maxDcaOrders'>, filters)
  → { dcaPrices: number[]; stopPrice: number }   // mismos redondeos que hoy: DCA hacia el lado en contra, stop hacia afuera
armDcaOrders(margins, prices, leverage, filters) → DcaOrder[]   // = buildOrders actual
dcaTakeProfitPrice(side, averagePrice, takeProfitTarget, filters) → number
```

`plan.ts` los usa sin cambiar resultados, y sus tests actuales tienen que pasar sin tocarlos. El simulador los llama con el **precio real de llenado de la base**, porque Binance coloca las DCA y el stop relativos a la base.

### 3. Línea de régimen (`src/backtest/regime-timeline.ts`)

`buildRegimeTimeline(candles4h, regimeConfig)`: una lectura por vela de 4h.

- `detectRegime` se llama **una sola vez sobre toda la serie**, no una vez por vela con una ventana de 1000. Es causal (documentado y probado en TB-23), así que no mira el futuro. La ventana deslizante costaría unas 5.000 llamadas por par, cada una con una mediana móvil que ordena 100 valores en cada vela: varios minutos.
- **Diferencia con el vivo:** solo la semilla de la EMA200, que con 1000 velas de historia pesa alrededor de e⁻⁸ (despreciable). Un test lo comprueba: en una fixture, la lectura confirmada de la serie completa es igual a la de `detectRegime(últimas 1000)` en una muestra de velas. Si el test muestra diferencias, se vuelve a la ventana deslizante solo en las velas de 4h donde se evalúa.
- **Huecos de Binance:** `detectRegime` falla si la serie no es contigua. La serie se parte en tramos contiguos y cada tramo se calcula por separado: el calentamiento empieza de nuevo después de un hueco, con régimen dudoso, como le pasaría al bot.
- La línea no depende de los parámetros que se optimizan: se calcula una vez por par y la comparten todas las corridas.

### 4. Simulación de posiciones

Las dos tienen la misma interfaz chica. Cada una es un reductor puro que se prueba vela por vela:

```ts
open(plan, openCandle, costs, filters) → Position             // llena lo que corresponde en la apertura de la vela
step(position, candle1h, costs) → { position } | { closed: ClosedPosition }
applyFunding(position, row: { rate, markPrice }) → Position   // cobro con signo
closeAtOpen(position, candle1h, reason, costs) → ClosedPosition
markToMarket(position, price) → number                        // resultado no realizado
```

`costs = { makerFeeRate, takerFeeRate, slippageRate }` sale de la config. En la corrida de costos ×2 se multiplica **solo acá**: los planes se arman con los costos normales, así que se comparan las mismas señales con una ejecución más cara.

**DCA (`dca-sim.ts`), orden por orden con los campos de Binance:**
1. **Apertura** en la vela siguiente a la señal. La base sale a mercado: `open × (1 ± slippage)`, con comisión taker. Su cantidad es `baseOrderMargin × leverage / precio`, truncada al `stepSize` (`armDcaOrders`). Con ese precio real: `dcaLevels` da los precios de las DCA y el stop, y las cantidades salen de los márgenes (`dcaOrderMargin × multiplicador^(k−1)`).
2. **En cada vela de 1h** (se describe el long; el short es el espejo):
   - Si la vela **abre del otro lado del stop** (`open <= stop`), se llenan a su precio todas las DCA pendientes por encima del stop (lo pesimista) y se sale en `open × (1 − slippage)`.
   - Si no, y `low <= stop`, se llenan las DCA pendientes y se sale en `stop × (1 − slippage)`. El stop gana sobre el TP.
   - Si no, se llenan las DCA que el precio atravesó (`low < precio_k`), con comisión maker, y se recalculan el promedio y el TP (`dcaTakeProfitPrice`).
   - Si en esta vela no se llenó nada (ni la base ni una DCA) y `high > TP`, se sale en el TP con comisión taker (TP como taker, igual que `risk/`).
3. **Pérdida máxima:** en margen aislado, la pérdida **bruta** de una posición nunca supera el margen puesto; las comisiones y el funding se suman aparte. Si un salto deja el llenado del stop más allá de la liquidación estimada, la pérdida bruta se corta en el margen y el motivo de salida pasa a `liquidation`.
4. **Motivos de salida:** `take_profit`, `stop`, `liquidation`, `close_signal` (`shouldCloseDca`), `end_of_data`.

**Grid neutral (`grid-sim.ts`), nivel por nivel:**
1. **Apertura:** usa los niveles del plan (`plan.levels`, ya redondeados al tick) y la cantidad por orden `plan.quantityPerGrid` (la máxima que puede armar Binance, la que usa `maxLossUsdt`). Con el precio de apertura `p0`, el nivel más cercano queda vacío (`e0`): compras en los niveles de abajo y ventas en los de arriba. La posición arranca en 0.
2. **Estado:** el índice vacío `e`, la caja y la posición `pos = q × (e0 − e)`. Si una compra se llena en `L[e−1]`, `e` baja uno (la venta queda en `L[e]`). Si una venta se llena en `L[e+1]`, `e` sube uno. Cada llenado paga comisión maker y mueve la caja `∓ q × nivel`. El resultado se calcula con la caja: no hace falta emparejar operaciones. Los **ciclos** (llenados que achican `|pos|`) se cuentan para el informe.
3. **En cada vela de 1h** se simulan los dos recorridos, O→H→L→C y O→L→H→C, en tres tramos rectos:
   - En un tramo que baja hasta `b`, se llenan las compras con `L[e−1] > b` (atravesar).
   - Si el tramo toca `stopBottom` (`b <= stopBottom`), se llenan todas las compras que cruzó, a su precio, y se cierra todo a mercado en `stopBottom × (1 − slippage)`, o en `open × (1 − slippage)` si la vela abrió por debajo, con comisión taker.
   - Los tramos que suben son el espejo, con `stopTop`.
   - Se queda el recorrido con **menor patrimonio** al final de la vela: la caja si cerró, o la caja más `pos × close`. Si empatan, el primero.
   - Con tres tramos, cada intervalo se cruza como mucho tres veces, así que hace como mucho un ciclo por vela, y un test lo verifica.
4. **Motivos de salida:** `stop_bottom`, `stop_top`, `out_of_range` y `adx_trend` (de `shouldCloseGrid`), `end_of_data`.

**Funding (las dos):** en cada fila con `fundingTime` dentro de `[apertura, cierre)` de la posición: `funding -= pos_firmada × markPrice × fundingRate` (un long paga si la tasa es positiva). La posición que cuenta es la que había en ese momento. Las filas caen en el borde de una vela de 1h y se aplican al empezar esa vela, después de las aperturas y los cierres programados. Si la fila no trae `markPrice`, se usa la apertura de la vela de 1h que empieza en esa hora (queda registrado en `data.<par>.fundingMarkFallbacks`).

### 5. Estado de la cuenta (`src/backtest/account.ts`)

Es un reductor puro que arma el `RiskState` que espera `evaluateSignal`. No duplica ninguna regla: solo guarda los datos que en vivo guardaría `tracking/`.

| | Corrida **fija** | Corrida **escalera** |
| --- | --- | --- |
| Capital de la señal (con el que se arma el plan) | $20 siempre | El inicio de la etapa: $20, y después lo que haya al llegar a $25 + $15 |
| `currentCapital` / `stageStartCapital` | 20 / 20 (constantes) | Capital realizado / inicio de la etapa |
| `stage_drawdown` | No se dispara nunca (capital constante). El JSON informa en qué fecha se habría disparado, con el patrimonio de la corrida (ver la decisión 1) | La primera vez que `evaluateSignal` devuelve `pause: true`: se registra, no se toman más señales, el bot abierto termina por sus propias reglas y la corrida termina (`endReason: 'paused'`) |
| Subir de etapa | — | Al cerrar una operación con capital realizado >= meta: etapa 2 = capital + $15 de depósito, meta $50. Al llegar a $50, la corrida termina (`goal_reached`: la etapa 3 está "por definir") |
| `daily_losses`, `max_open_bots` | Activos | Activos |

- `closedResults` lleva las operaciones del día UTC (`win` si el neto > 0, `loss` si no) con `closedAt` = cierre de la vela donde se cerró.
- `openBots` cuenta los bots abiertos **más** las entradas programadas para la apertura siguiente.
- `now` = T, el cierre de la vela que se evalúa.
- Los montos se guardan en USDT como número, igual que en todo el proyecto (por eso no se usan enteros en centavos). Se redondean solo al mostrarlos.

### 6. Motor (`src/backtest/engine.ts`)

```ts
runBacktest(data: BacktestData, run: RunSpec) → RunResult
RunSpec = {
  period: { from, to };                    // las velas anteriores a `from` solo se usan como historia
  strategies: ('grid' | 'dca')[]; symbols: string[];
  configs: { grid; dca; risk; regime };    // con el TP o el rango de la corrida ya aplicados
  costs; capitalMode: 'fixed' | 'ladder';
}
RunResult = { trades: ClosedTrade[]; signals: SignalEvent[]; equity: EquityPoint[]; planStats; ladder?; dataNotes }
```

Recorre la grilla de 1h de `period`, vela por vela. Para la vela que empieza en `t` (y cierra en `T = t + 1h`), en este orden:

1. **Acciones programadas en la apertura de `t`:** primero los cierres (`closeAtOpen`), después las aperturas (`open`).
2. **Funding** con `fundingTime` en `[t, t + 1h)` sobre las posiciones abiertas.
3. **`step`** de cada posición con su vela de 1h. Lo que cierra en esta vela se registra con `closedAt = T` y actualiza la cuenta (y la etapa, si corresponde).
4. **Patrimonio** a precio de cierre: capital realizado más resultado no realizado.
5. **Decisiones en T, con datos hasta T:**
   - Si T es un cierre de 4h, se evalúa `shouldCloseGrid` (con las velas de 4h hasta T) o `shouldCloseDca` (con la lectura de régimen de esa 4h) para cada posición abierta. Si recomiendan cerrar, el cierre queda programado para la apertura de T.
   - Se llama a `advise` por cada par en el orden de la config, salteando los pares con un bot abierto. El Grid se evalúa solo en los cierres de 4h y el DCA en cada cierre de 1h. Las dos estrategias no compiten en el mismo par, porque el régimen las separa.
   - Una `signal` (que ya pasó `evaluateSignal`) se toma: queda programada para la apertura de T con el plan tal cual. Cada evaluación con setup queda como `SignalEvent` (`taken`, `strategy_rejected` o `risk_rejected`, con el código).
6. **Al final de `period`:** lo que siga abierto se cierra al cierre de la última vela, a mercado (`end_of_data`).

**Cómo se garantiza que no mira el futuro (regla 5):**
- En T, el motor solo les pasa a `advise` y a `shouldClose*` ventanas cortadas con `openTime + intervalo <= T`, y la tasa de funding con `fundingTime <= T` (la última **liquidada**: en vivo `premiumIndex.lastFundingRate` es la tasa estimada del próximo cobro, ver "Riesgos").
- Lo decidido en T se ejecuta recién en la apertura siguiente.
- Un test lo verifica directamente: correr el motor con los datos cortados en una fecha D y con los datos completos da las mismas operaciones cerradas antes de D.

**Huecos de velas:** si la ventana de una evaluación cruza un hueco de 1h o de 4h, no se evalúa y se cuenta como `skipped_gap` (no cuenta como señal). Las posiciones abiertas no se mueven durante el hueco. La primera vela después del hueco aplica la regla del salto en la apertura, y el funding del hueco se cobra con la posición que había.

**Costo de cálculo (estimado):** el DCA arma su plan con ventanas de 1000 velas en cada hora con tendencia confirmada (unas 90.000 evaluaciones por corrida con 5 pares en 2 años, solo las que tienen tendencia llegan a calcular indicadores). Son segundos por corrida y alrededor de un minuto el estudio completo. Si fuera lento, la mitigación es cachear el resultado de la estrategia por (par, T, TP), que con capital fijo se repite entre corridas. No se hace de entrada.

### 7. Estudio (`src/backtest/study.ts`)

`runStudy(data, request, configs) → StudyResult`, puro. Hace esto:

1. **Corte:** `split = from + 70% de (to − from)`, redondeado hacia abajo a las 00:00 UTC. Optimización: `[from, split)`. Validación: `[split, to]`. La validación arranca con la cuenta nueva ($20, sin estado de riesgo) y usa como historia las velas anteriores al corte, que ya son pasado.
2. **Optimización** (corrida fija, solo el tramo de optimización, cada estrategia sola). Los dos parámetros son independientes: el TP solo afecta al DCA y el rango solo al Grid. Por eso son 4 + 3 = 7 corridas, no 12.
   - DCA: `takeProfitPct` ∈ {0.01, 0.015, 0.02, 0.03}.
   - Grid: `rangeCandles` ∈ {30, 40, 50}.
3. **Elección con meseta:** para cada valor, el puntaje es el promedio de la expectativa por operación (USDT) del valor y de sus vecinos en la lista. Se elige el mayor puntaje entre los valores con `n >= 30`. Si ninguno llega a 30, no se elige por meseta: queda el valor por defecto de la config y se marca `lowSample` (decisión del CEO). Si empatan, gana el valor por defecto de la config. La tabla de optimización muestra los cuatro TP y los tres rangos: eso cubre el criterio de TB-7 de comparar TP 1/1,5/2/3%, sin mirar la validación.
4. **Validación**, una sola vez y con los valores elegidos:
   - Por estrategia, con costos normales y con costos ×2.
   - Con `--strategy all`, además una corrida combinada (las dos estrategias comparten la cuenta, como en la realidad).
5. **Escalera:** con los valores elegidos, sobre **todo el período** y con las estrategias pedidas (ver la decisión 2).
6. **Aprobación, por estrategia:** expectativa > 0 en validación (costos normales), drawdown máximo < 30% en la corrida de optimización con el valor elegido y en la de validación, y n(optimización con el valor elegido) + n(validación) >= 100. Se informa `pass` y cada condición por separado. Los umbrales salen de `src/config/backtest.ts`.

### 8. Métricas (`src/metrics/`)

Es una carpeta nueva al nivel de `indicators/` (ver la decisión 4). Son funciones puras sin dependencias del backtest: TB-15 las va a usar con las operaciones de papel y real que registre `tracking/`.

```ts
interface ClosedTrade {
  id: string; strategy: 'grid' | 'dca'; symbol: string; side: 'long' | 'short' | 'neutral';
  openedAt: number; closedAt: number;                       // ms UTC
  capitalAtOpen: number;                                    // capital de la señal
  riskUsdt: number;                                         // 1R = maxLossUsdt del plan
  grossPnlUsdt: number; feesUsdt: number; fundingUsdt: number;   // funding con signo (+ cobrado, − pagado)
  netPnlUsdt: number;                                       // bruto − comisiones + funding
  exitReason: string;
}
interface Metrics {
  n: number; wins: number; winRate: number; avgWinUsdt: number; avgLossUsdt: number;
  expectancyUsdt: number; expectancyPctCapital: number; expectancyR: number;
  profitFactor: number | null;             // null si no hubo pérdidas
  netPnlUsdt: number; maxDrawdownUsdt: number; maxDrawdownPct: number;
  longestLosingStreak: number; feesUsdt: number; fundingUsdt: number;
  significant: boolean;                    // n >= minTradesForSignificance
}
computeMetrics(trades, { startCapital, equity?: EquityPoint[] }): Metrics
groupMetrics(trades, by: 'strategy' | 'symbol' | 'strategy_symbol', opts): Record<string, Metrics>
countSignals(events: SignalEvent[]): { emitted; taken; rejected: Record<string, number> }   // por estrategia también
```

- **Drawdown:** si viene `equity` (el backtest pasa el patrimonio valuado al cierre de cada vela de 1h), se mide sobre esa curva. Si no viene (papel y real, solo con operaciones cerradas), se mide sobre el capital realizado. En los grupos por par o por estrategia siempre se usa el realizado, porque la cuenta es compartida. En la escalera, los depósitos no cuentan como ganancia: el patrimonio que se mide es el patrimonio menos los depósitos.
- `expectancyPctCapital` es el promedio de `neto / capitalAtOpen`, y `expectancyR` el promedio de `neto / riskUsdt`.

### 9. Lo que se informa además de las métricas

Estos datos responden los criterios que vinieron de TB-7 y TB-8:

- **Señales con $20:** emitidas, tomadas y rechazadas por código (`grid:min_notional_per_grid`, `dca:risk_budget`, `risk:cost_to_profit`, `risk:max_open_bots`, etc.), más `skipped_gap`. Además, un histograma de grillas (Grid) y de `dcaOrderCount` (DCA) de los planes armados, y cuántos salieron **con el mínimo** (`grids == minGrids`, `dcaOrderCount == minDcaOrders`).
- **DCA en el peor caso:** operaciones por motivo de salida, histograma de órdenes llenas, cuántas tocaron el stop con todas las órdenes llenas, y cuántas perdieron **más** que el `maxLossUsdt` del plan (por saltos). Esa última también se informa para el Grid, porque valida el modelo de riesgo.
- **Grid con comisiones y funding:** ciclos por operación, comisiones y funding por separado.

**Cómo se cuentan las señales:** se cuenta cada evaluación con setup. Un mismo retroceso del DCA que se cumple dos horas seguidas, o un Grid que se rechaza por `max_open_bots` en cada cierre de 4h, suma una vez por vela. Mientras el bot en vivo no defina cómo evita mandar dos veces la misma señal (TB-13/TB-14), es la cuenta más simple y está documentada en la tabla (ver la decisión 5).

## CLI (contrato)

No hay API HTTP ni colección de Postman (el proyecto no las usa). El contrato es el comando:

```
pnpm backtest --strategy <grid|dca|all> --symbol <PAR|all> --from <AAAA-MM-DD> --to <AAAA-MM-DD>
              [--mode study|single] [--dca-tp <fracción>] [--grid-range <30-50>] [--capital fixed|ladder]
```

| Opción | Qué hace |
| --- | --- |
| `--strategy`, `--symbol`, `--from`, `--to` | Obligatorias. `--to` es inclusive y no pasa de hoy. `--symbol all` usa los pares de `src/config/market.ts` y todos comparten una cuenta |
| `--mode study` (por defecto) | El estudio completo de la sección 7 |
| `--mode single` | Una sola corrida sobre `[from, to]` con la config, o con `--dca-tp` / `--grid-range` si vienen (validados con `parseDcaConfig` / `parseGridConfig`), y `--capital fixed` (por defecto) o `ladder`. Sirve para depurar y para mirar un caso. Con `study` esas tres opciones dan error |

- **Datos necesarios:** el backtest lee la caché desde `from − 1000 velas de 4h` (alrededor de 167 días, la misma historia que carga el bot en vivo) y el funding desde `from − 24 h`. Si falta algo, termina en 1 con el mensaje de `MissingCandlesError`, `MissingFundingError` o `MissingFiltersError`, que dice qué comando correr y con qué fecha.
- **Salida en consola:** una tabla de optimización (cada valor con n, % de aciertos, expectativa y meseta, más el elegido), una tabla de validación (por estrategia: n, % de aciertos, ganancia y pérdida promedio, expectativa en USDT, en % y en R, PF, DD%, racha, comisiones, funding, más la columna de costos ×2 y APROBADA/NO), una tabla de señales por código, el resumen de la escalera (etapas, fechas y motivo de fin) y la ruta del JSON. Si n < 30, se muestra "sin significancia".
- **Archivo:** `data/backtest/<AAAAMMDD-HHmmss>-<strategy>-<symbol>.json` (hora UTC de la corrida). `data/` ya está en `.gitignore`. El comando crea la carpeta si no existe.
- **Códigos de salida:** 0 si terminó (aunque una estrategia no se apruebe), 1 si hay un argumento inválido o faltan datos.

**Formato del JSON** (`schemaVersion: 1`):

```jsonc
{
  "schemaVersion": 1,
  "createdAt": "2026-12-10T14:03:22Z",
  "command": { "strategy": "all", "symbol": "all", "from": "2024-12-01", "to": "2026-11-30", "mode": "study" },
  "assumptions": {
    "filters": { "SOLUSDT": { "tickSize": 0.01, "stepSize": 0.01, "minQty": 0.01, "minNotional": 5, "fetchedAt": "..." } },
    "costs": { "makerFeeRate": 0.0002, "takerFeeRate": 0.0005, "slippageRate": 0.0005 },
    "configs": { "grid": {}, "dca": {}, "risk": {}, "regime": {}, "backtest": {} },
    "fillRules": "texto corto con las reglas de la sección 4"
  },
  "data": { "SOLUSDT": { "historyFrom": "...", "candles1h": 0, "candles4h": 0, "candleGaps": [], "fundingRows": 0, "fundingGaps": [], "fundingMarkFallbacks": 0 } },
  "split": { "optimization": { "from": "...", "to": "..." }, "validation": { "from": "...", "to": "..." } },
  "optimization": {
    "dca":  [ { "takeProfitPct": 0.01, "metrics": {}, "plateauScore": 0.0 } ],
    "grid": [ { "rangeCandles": 30, "metrics": {}, "plateauScore": 0.0 } ],
    "chosen": { "dca": 0.015, "grid": 40, "lowSample": { "dca": false, "grid": true } }
  },
  "validation": { "dca": { "base": "RunReport", "costsX2": "RunReport" }, "grid": {}, "combined": {} },
  "ladder": { "...RunReport": "", "stages": [ { "stage": 1, "start": "...", "startCapital": 20, "end": "...", "endCapital": 25.4 } ], "endReason": "goal_reached | paused | end_of_data" },
  "approval": { "dca": { "expectancyPositive": true, "drawdownBelowMax": true, "minTrades": true, "trades": 134, "pass": true }, "grid": {} }
}
```

`RunReport` = `{ params, capitalMode, period, metrics: { all, byStrategy, bySymbol, byStrategySymbol }, signals, planStats: { gridsHistogram, gridsAtMin, dcaOrderCountHistogram, dcaAtMin }, dcaDetail: { byExitReason, filledOrdersHistogram, stoppedAllFilled, lossOverPlanned }, gridDetail: { byExitReason, cyclesTotal, lossOverPlanned }, stageDrawdownWouldPauseAt, trades: ClosedTrade[], equityDaily: [{ t, equity }] }`. El patrimonio se guarda con un punto por día para que el archivo no pese (el drawdown se calcula con la curva de 1h en memoria). Cada operación guarda su resumen, no cada llenado del Grid.

## Configuración (`src/config/backtest.ts`)

Sigue el mismo modelo que las otras: `backtestConfigSchema` (`strictObject`), `defaultBacktestConfig` y `parseBacktestConfig`.

| Parámetro | Por defecto | Explicación |
| --- | --- | --- |
| `optimizationFraction` | 0.7 | Fracción más vieja del período para elegir parámetros |
| `dcaTakeProfitCandidates` | 0.01, 0.015, 0.02, 0.03 | TP del DCA a comparar |
| `gridRangeCandidates` | 30, 40, 50 | Rango del Grid a comparar (cada uno dentro de 30–50, como `grid.rangeCandles`) |
| `fixedCapital` | 20 | Capital de la corrida fija |
| `ladderStages` | `[{ target: 25 }, { deposit: 15, target: 50 }]` | Escalera de `docs/risk-and-goals.md`; la etapa 1 arranca con `fixedCapital` |
| `stressCostMultiplier` | 2 | Multiplicador de comisiones y deslizamiento en la corrida de costos ×2 |
| `minTradesForSignificance` | 30 | Por debajo, "sin significancia" y `lowSample` |
| `minTradesForApproval` | 100 | Criterio de TB-16 |
| `maxDrawdownForApproval` | 0.3 | Criterio de TB-16 (es distinto de `risk.stageDrawdownPause`, aunque valga lo mismo) |
| `outputDir` | `data/backtest` | Carpeta del JSON (ignorada por git) |

En `src/config/candle-cache.ts`: `fundingPageSize` 1000 (el máximo de Binance) y `maxFundingGapMs` 32 400 000 (9 h).

## Datos

- **Neon:** sin cambios. El backtest no usa la base.
- **Caché local (SQLite, no Drizzle):** las tres tablas de la sección 1, creadas con `CREATE TABLE IF NOT EXISTS` al abrir. No se borra ni se transforma nada de lo que ya hay. Tamaño estimado: unas 2.200 filas de funding por par cada 2 años con cobros de 8 h. Con cobros de 1 h serían unas 17.500: menos de 1 MB en total.

## Seguridad y costos

- **Regla 1:** el método nuevo es un endpoint público de mercado, sin key, dentro del `Pick` de `rest.ts`. No se agrega nada de tipo `TRADE`. El backtest no tiene red.
- **Regla 2:** no hay secretos nuevos ni variables de entorno.
- **Costo: US$0.** Datos públicos. `funding:sync` hace unos 3 pedidos por par más un exchangeInfo. El JSON pesa unos cientos de KB por corrida, en local.
- **Dependencias nuevas:** ninguna.

## Plan de implementación

Todo lo hace dept-backend en la rama `task/TB-16-backtest-de-1-a-2-anos`, en partes. Cada una se termina sola y deja `pnpm typecheck`, `pnpm lint` y `pnpm test` en verde. Las partes 1–2 y 3 se pueden hacer en cualquier orden. La 4 necesita la 3 y la 5 necesita la 4. La 6 necesita la 2, la 3 y la 5, y la 7 necesita la 6.

**Parte 1: funding histórico en el adaptador**
- `src/exchange/types.ts` (`FundingRateRow`, método nuevo), `rest.ts` (+ `rest.test.ts`), `binance-adapter.ts`.
- `tests/helpers/fake-exchange.ts` (implementa el método con una fixture), `tests/fixtures/binance/fundingRate-SOLUSDT.json` (sintética, con el formato oficial, incluida una fila con `markPrice` vacío).
- **Se prueba:** conversión y Zod (rechaza una respuesta mal formada, `""` → `null`), parámetros enviados, reintentos de 5xx y que un 400 no se reintente.

**Parte 2: caché de funding y filtros, y `pnpm funding:sync`**
- `src/market/candle-cache.ts` (tablas nuevas en `SCHEMA`), `funding-cache.ts` (+test), `funding-sync.ts` (+test).
- `src/commands/funding-sync.ts`, `candles-sync-args.ts` (+test: `allowInterval`), `src/config/candle-cache.ts` (+test), `package.json` (script `funding:sync`).
- **Se prueba** con `openCandleCache(':memory:')` y el adaptador falso:
  - paginación por `startTime` hasta una página corta;
  - repetir el sync no duplica y solo pide lo que falta, antes y después de la cobertura;
  - un corte a la mitad conserva lo bajado y la cobertura parcial;
  - un hueco > 9 h aparece en `gaps`;
  - `loadFunding` fuera de la cobertura lanza `MissingFundingError` con el comando;
  - filtros guardados y leídos con `fetchedAt`, y `MissingFiltersError`;
  - una caché vieja sin las tablas nuevas se abre sin perder velas.

**Parte 3: métricas (`src/metrics/`)**
- `src/metrics/types.ts`, `metrics.ts` (+test), `signals.ts` (+test), `index.ts`.
- **Se prueba** con operaciones a mano y resultados calculados en el test:
  - % de aciertos, promedios, expectativa en USDT, en % y en R;
  - PF (`null` sin pérdidas);
  - drawdown en USDT y en % con curva y sin curva;
  - racha perdedora;
  - comisiones y funding con signo;
  - grupos por estrategia y por par;
  - `significant`;
  - lista vacía (n = 0 sin NaN);
  - conteo de señales por código.

**Parte 4: cadena compartida y niveles del DCA**
- `src/strategies/dca/levels.ts` (+test), `plan.ts` (usa `levels.ts`; sus tests actuales sin cambios).
- `src/signals/advise.ts` (+test), `src/signals/index.ts`.
- **Se prueba:**
  - `plan.test.ts` da lo mismo que antes;
  - `dcaLevels` con long y short y su redondeo;
  - `advise` devuelve cada `kind` (sin setup, rechazo de estrategia con código, rechazo de riesgo con `max_open_bots`, `daily_losses` y `stage_drawdown` con `pause`, señal con su resumen), usando las fixtures de velas de los tests del Grid y del DCA.

**Parte 5: simuladores de posición**
- `src/backtest/types.ts`, `costs.ts` (+test: llenado a mercado con deslizamiento, comisiones, funding con signo), `dca-sim.ts` (+test), `grid-sim.ts` (+test).
- **Se prueba con velas armadas a mano. DCA:**
  - la base en la apertura con deslizamiento;
  - DCA que se llena solo si el precio atraviesa (`low == precio` no llena);
  - stop y TP en la misma vela → stop;
  - salto en la apertura por debajo del stop → sale en la apertura;
  - el TP no se evalúa en la vela con llenado;
  - el TP se recalcula con el promedio;
  - corte por liquidación.
- **Grid:**
  - nivel vacío inicial;
  - una vela que solo toca un nivel no llena;
  - oscilación de varias velas con los ciclos y la caja esperados;
  - se elige el peor de los dos recorridos;
  - ningún intervalo hace más de un ciclo por vela;
  - stop bottom con todas las compras llenas: la pérdida es menor o igual que `maxLossUsdt` del plan sin salto, y mayor con salto;
  - funding con posición larga y corta.

**Parte 6: datos, línea de régimen, cuenta y motor**
- `src/backtest/data.ts` (+test con caché en memoria), `regime-timeline.ts` (+test de equivalencia con la ventana de 1000 y partición por huecos), `account.ts` (+test), `engine.ts` (+test), `src/config/backtest.ts` (+test).
- **Se prueba:**
  - `account`: corrida fija sin pausa; escalera que sube de etapa con el depósito, que termina en `goal_reached` y que termina en `paused`;
  - `daily_losses` por día UTC;
  - **sin mirar el futuro:** los datos cortados en D y los completos dan las mismas operaciones antes de D;
  - **determinismo:** dos corridas iguales dan el mismo resultado;
  - una entrada programada cuenta para `max_open_bots`;
  - el cierre por `shouldClose*` se ejecuta en la apertura siguiente;
  - `skipped_gap`;
  - `end_of_data`.

**Parte 7: estudio, informe y `pnpm backtest`**
- `src/backtest/study.ts` (+test), `report.ts` (+test), `src/commands/backtest-args.ts` (+test), `src/commands/backtest.ts`, `package.json` (script `backtest`).
- **Se prueba:**
  - el corte 70/30 alineado a las 00:00 UTC;
  - la meseta elige el valor con buenos vecinos antes que un pico aislado;
  - `lowSample` y el desempate con el valor por defecto;
  - la validación se corre una vez y con costos ×2 solo cambian los costos (mismas señales);
  - las condiciones de aprobación;
  - el JSON cumple `schemaVersion` 1 y la tabla tiene sus columnas;
  - los argumentos inválidos y la combinación `study` + `--dca-tp` dan error con el uso.

**Documentación (dept-docs), al final:**
- `docs/backtest.md` (guía nueva): cómo preparar los datos, cómo correrlo, las reglas de llenado y cómo leer la tabla y el JSON.
- `docs/candles.md`: sección de funding y filtros.
- `CLAUDE.md`: los comandos `funding:sync` y `backtest` con sus opciones, y `src/metrics/` en "Estructura".
- `docs/strategy.md` sección 6: dónde está el backtest y las reglas de llenado.
- `docs/risk-and-goals.md` "Métricas": dónde viven las funciones.
- `docs/project-map.md` y `docs/glossary.md` (ver abajo).

**Prueba del CEO:**
1. `pnpm candles:sync --from <from − 170 días>`
2. `pnpm funding:sync --from <from − 1 día>`
3. `pnpm backtest --strategy all --symbol all --from <from> --to <to>`

Los números van a "Resultados" de TB-16.

**QA:** `pnpm lint`, `pnpm typecheck` y `pnpm test` sin `.env` y sin internet.

**Glosario** (lo agrega el PM o dept-docs; yo solo escribo en `docs/design/`):
- **operación:** en métricas, un bot desde que se abre hasta que se cierra (un Grid o una ronda de DCA), con su resultado neto. No se dice "trade" ni "orden" para el bot entero.
- **tramo de optimización / tramo de validación:** el 70% más viejo del período, donde se eligen los parámetros, y el 30% más nuevo, que se mira una sola vez.
- **corrida fija / corrida escalera:** backtest con $20 constantes, o con la escalera de metas.
- **señal emitida:** evaluación con setup, la tome o la rechace la estrategia o `risk/`.
- Ajuste a **caché de velas:** también guarda el funding histórico y los filtros de los pares.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **Sesgo de supervivencia:** los 5 pares se eligieron hoy porque siguen vivos y líquidos | Se documenta en el JSON y en la guía. Los resultados son una cota optimista. No se agregan pares deslistados (fuera de alcance) |
| **Filtros que cambiaron:** `minNotional` y `tickSize` de hoy aplicados a 2 años, con precios distintos (un tick relativo distinto cuando el precio era otro) | Supuesto explícito y `fetchedAt` en el JSON. La métrica "cuántas salen con el mínimo con $20" responde a las reglas de hoy, que son las que importan para operar |
| **Liquidez:** NEAR y AAVE son más finos, un stop en vela rápida puede deslizar más que 0,05% | La corrida con costos ×2 y la métrica `lossOverPlanned`. Con $20 el impacto propio en el mercado es nulo |
| **Ambigüedad dentro de la vela de 1h** | Peor recorrido, stop primero, atravesar para llenar, sin TP en la vela con llenado. El desempate con 15m queda como mejora |
| **Stops por mark price en Binance** (el backtest usa el último precio) | Diferencia chica en pares líquidos. Se documenta |
| **El funding de las decisiones es el último liquidado,** no el estimado del próximo cobro (`premiumIndex.lastFundingRate`) | Es la única tasa histórica disponible sin mirar el futuro. Puede cambiar algún rechazo `funding_extreme` o `cost_to_profit` en el borde |
| **Huecos de funding no detectados** en pares de 1 h o 4 h (un hueco < 9 h) | Se informa la separación mínima, la máxima y la típica por par. Si un par cambió de intervalo, se ve |
| **Entrada en la apertura siguiente:** el CEO tarda minutos en cargar el bot | Pesimismo ya incluido en el deslizamiento. Se documenta |
| **Sobreajuste** a pesar del 70/30 | Solo 7 variantes, meseta, `lowSample`, costos ×2 y validación mirada una sola vez (el JSON guarda la fecha y la config) |
| **El orden de los pares** en una misma vela decide quién toma el único bot | Orden fijo de la config, documentado. El efecto es menor (coincidencias en la misma hora) |
| **El refactor de `strategies/dca/`** cambia un resultado | Los tests actuales de `plan.test.ts` tienen que pasar sin tocarlos |
| **Corridas lentas** | Línea de régimen una vez por par. Si hiciera falta, caché del plan por (par, T, TP) |

## Decisiones para el CEO

1. **Corrida fija sin pausa por drawdown.** Con el capital fijo en $20, `stage_drawdown` no se puede disparar. Si se disparara, la corrida terminaría antes de juntar 100 operaciones. El JSON informa en qué fecha se habría pausado. Recomiendo confirmarlo.
2. **Período de la corrida escalera.** Propongo todo el período, con los parámetros elegidos en el 70%. Incluye el tramo de optimización, así que es informativa y no decide la aprobación. La alternativa es correrla solo en la validación (unos 7 meses, menos camino para ver la escalera). Recomiendo todo el período.
3. **Criterio de elección en la optimización:** la expectativa por operación (USDT) promediada con los vecinos (meseta), con n >= 30, y si empatan, el valor por defecto. La alternativa es la ganancia neta total, que premia la frecuencia. Recomiendo la expectativa, porque es el criterio de aprobación.
4. **Dos carpetas nuevas:**
   - `src/metrics/`, porque TB-15 la reutiliza sin depender del backtest;
   - `src/signals/advise.ts`, la cadena pura que va a usar también el bot en vivo, para que no haya dos copias (regla 7).
   Hay que agregar `src/metrics/` a la estructura de `CLAUDE.md`. Recomiendo aprobarlo.
5. **Conteo de señales por evaluación**, sin quitar repetidas, hasta que TB-13/TB-14 definan cómo el bot evita mandar dos veces la misma señal. Recomiendo confirmarlo.
6. **`funding:sync` como comando aparte** de `candles:sync` (con el mismo patrón y los mismos argumentos, sin `--interval`). La alternativa es que `candles:sync` también baje el funding. Recomiendo el comando aparte, por nombre claro y sin tocar lo que ya funciona.

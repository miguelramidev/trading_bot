# Hipótesis: tendencia de 1h con entrada en 15m y grid de 1h en BTCUSDT (TB-40)

Plantilla del protocolo de validación (`docs/backtest.md`, sección 7). Una hipótesis commiteada no se edita: cualquier cambio, incluida una variante no prevista o una regla que se aclare después, es una hipótesis nueva (otro archivo). Se commitea antes de correr nada.

- **Ticket:** TB-40 (hipótesis escrita en TB-42)
- **Fecha de escritura:** 2026-12-11 (UTC)
- **Estrategia:** la del CEO, `docs/strategies/tendencia-btc/estrategia.md` (transcripción del PDF v1; si difiere, manda el PDF). Las diferencias con la planilla están en `docs/strategies/tendencia-btc/planilla.md`; esta hipótesis las resuelve como se indica abajo.

Las reglas marcadas **(TB-42)** no las fijó el CEO: las definió esta hipótesis para que la simulación no tenga ambigüedades. El resto son decisiones del CEO.

## Qué se cambia

Se prueban por primera vez dos estrategias que no existían en el bot, así que no hay valor anterior:

1. **Tendencia:** tendencia en 1h (EMA 50/200 y ADX), entrada en 15m por cruce del RSI, stop por ATR (variante A) o por swing (variante B), objetivo 2R. Se opera a mano, sin bots de Binance.
2. **Grid de 1h:** Futures Grid neutral sobre el rango de las últimas 24 h o 48 h de velas de 1h, con stop y take profit sobre el PnL del grid. Es una regla nueva, distinta del Grid de 4h de TB-8 (rango de 30 a 50 velas de 4h, stops por precio a 1 ATR), que sigue en pausa.

### Reglas comunes

- **Par y mercado:** BTCUSDT, futuros USDⓈ-M de Binance. Opera las **24 h**.
- **Capital:** 100 USDT al inicio, **compuesto**: cada decisión usa el capital realizado del momento (suma de los netos de las operaciones ya cerradas). Sin escalera de metas ni depósitos. La pausa por caída del 30% de la etapa (`stageDrawdownPause`) **no corta la corrida**: se informa dónde habría pausado (como `stageDrawdownWouldPauseAt`).
- **Resultados en USDT y en R.** 1R es el riesgo planeado de cada operación (ver cada estrategia).
- **Una sola estrategia activa a la vez**, y una sola operación (o un solo grid) abierta.
- **Régimen** con el ADX 14 (Wilder) de la última vela de 1h cerrada (la de `closeTime` menor o igual al momento de decidir: al cierre de las :00, la vela de 1h que cierra en ese instante ya cuenta):
  - ADX ≥ 25: tendencia (la estrategia de tendencia puede entrar);
  - ADX < 20: grid (el grid puede abrir);
  - 20 ≤ ADX < 25: no se abre nada.
  - El régimen solo decide **aperturas**. Lo que está abierto sale solo por sus propias salidas (stop, objetivo, take profit, fuera de rango o fin de datos); un cambio de régimen no lo cierra **(TB-42: así lo describe el documento del CEO, que no tiene salida por régimen; el Grid de 4h sí la tenía, `adx_trend`, y aquí no se usa)**.
- **Noticias de alto impacto: no se filtran.** El documento del CEO dice no operar durante datos de inflación de EE. UU. y decisiones de la Fed; el CEO decidió no filtrarlas en este backtest. **El resultado las incluye**: las operaciones abiertas en esos momentos cuentan igual que las demás.
- **Costos, con los valores actuales del backtest:** comisión taker 0,05% por lado (`risk.takerFeeRate` 0,0005), comisión maker 0,02% (`grid.makerFeeRate` 0,0002), deslizamiento 0,05% en contra en cada orden a mercado (`risk.slippageRate` 0,0005) y funding con las filas reales de `fundingRate` (`− posición firmada × precio de marca × tasa`), igual que `docs/backtest.md` sección 4. Además se muestra la corrida con costos ×2 (`stressCostMultiplier` 2), **solo informativa**.
- **Filtros del par:** cantidades y precios redondeados con `tickSize`, `stepSize` y `minQty` de `exchangeInfo`, y `minNotional` respetado. Si la cantidad no alcanza el mínimo, la operación **se descarta y se cuenta**. Se usan los filtros del último `funding:sync` en todo el período (limitación conocida, `docs/backtest.md` sección 6). Hoy BTCUSDT pide `minNotional` 50 USDT (`docs/research/TB-2-binance-futures-minimos-comisiones-funding.md`).
- **Apalancamiento:** nocional ÷ capital, **redondeado hacia arriba** al entero (1,7x → 2x), como ya hace `calculatePositionSize`. Si el entero supera 5x, la operación **se descarta y se cuenta**.
- **Toda señal pasa por `risk/`** (regla 3 del `CLAUDE.md`), con los parámetros de esta hipótesis (riesgo 1%, límite diario de abajo). Los rechazos de `risk/` también **se descartan y se cuentan por código**: `no_stop`, `worst_case_loss`, `reward_risk`, `cost_to_profit`, `max_open_bots`, `daily_losses`, y los de tamaño (`min_notional`, apalancamiento, `liquidation_too_close`). Ver la duda 1 del reporte sobre `cost_to_profit`.
- **Límite diario (las dos estrategias juntas):** después de **3 pérdidas seguidas** o de una pérdida realizada del **3%** en el día, no se abre nada más hasta el día siguiente.
  - **Día = día UTC (00:00 a 24:00 UTC)** **(TB-42)**, el mismo que ya usa `risk/` (`daily_losses`). En Asunción el día empieza a las 21:00 (UTC−3).
  - **Pérdida** = operación o grid cerrado con neto (después de comisiones, deslizamiento y funding) menor que 0. Cuenta en el día en que **se cierra**. Una ganancia (neto ≥ 0) corta la racha; la racha no pasa de un día al otro.
  - **−3% en el día** = suma de los netos de lo cerrado ese día UTC ≤ −3% del capital realizado a las 00:00 UTC de ese día **(TB-42)**.
  - El límite solo impide **abrir**; lo que ya está abierto sigue con sus salidas.
- **Ejecución:** todo lo decidido al cierre de una vela se ejecuta en la **apertura de la vela siguiente** (la primera vela de 5m posterior). Las salidas se simulan con **velas de 5m**.
- **Huecos de velas:** si la ventana de una decisión o de una operación abierta cruza un hueco de 5m, 15m o 1h, esa decisión no se evalúa (`skipped_gap`) y se cuenta, igual que hoy.
- **Fin de datos:** lo abierto se cierra a mercado al cierre de la última vela, con deslizamiento y comisión taker (`end_of_data`).

### Tendencia

- **Dirección (1h, última vela cerrada):** alcista si EMA 50 > EMA 200 **y** cierre > EMA 200; bajista si EMA 50 < EMA 200 **y** cierre < EMA 200. Si no están alineadas, no se opera. EMAs exponenciales sobre el cierre.
- **Entrada (15m, al cierre de la vela):** con régimen de tendencia (ADX ≥ 25) y dirección alcista, **long** si el RSI 14 de 15m cruza hacia arriba el 40; con dirección bajista, **short** si cruza hacia abajo el 60. Cruce **(TB-42)**: long si RSI(t−1) < 40 y RSI(t) ≥ 40; short si RSI(t−1) > 60 y RSI(t) ≤ 60, con velas de 15m cerradas.
- **Orden de entrada:** a mercado en la apertura de la vela siguiente, con deslizamiento en contra y comisión taker.
- **Plan (con el cierre de la vela de la señal, como hace el CEO antes de entrar) (TB-42):**
  - **Variante A:** stop a 2 × ATR 14 de 15m (el de la vela de la señal) del cierre.
  - **Variante B:** stop en el último swing confirmado de 15m. Mínimo de swing (para el long): una vela cuyo mínimo es **estrictamente menor** que el de las 2 velas anteriores y el de las 2 posteriores; máximo de swing (para el short), al revés **(TB-42: con empates no hay pivote)**. Se confirma recién cuando cerraron las 2 velas de la derecha: en la vela de la señal `t` solo valen pivotes con índice ≤ `t − 2`. Se toma el más reciente, sin límite de antigüedad. El stop va en el precio del pivote, redondeado al tick hacia afuera. Si queda del lado equivocado (en un long, el pivote ≥ cierre; en un short, ≤ cierre), **no se opera y se cuenta** (`swing_wrong_side`).
  - **Objetivo:** 2R, a 2 veces la distancia entre el cierre y el stop, redondeado al tick **hacia afuera** (para que el R:R del plan no quede debajo de 2 y `risk/` no lo rechace por redondeo).
  - **Cantidad:** riesgo del **1% del capital del momento**, con la comisión taker de entrada y de salida incluida (`calculatePositionSize` con `riskPerTrade` 0,01), hacia abajo al `stepSize`. No se recalcula al llenarse. **1R** = la pérdida al stop que calcula `risk/` con esa cantidad (`riskUsdt` del plan).
- **Salidas (velas de 5m):**
  - **Stop:** se dispara al **tocarlo**; sale a mercado con deslizamiento y comisión taker; si la vela abre más allá, sale en la apertura.
  - **Objetivo:** también **taker** (como el take profit que se adjunta desde el formulario de Binance, que sale a mercado): se dispara al tocarlo y sale con deslizamiento y comisión taker; si la vela abre más allá, sale al precio del objetivo, sin mejora **(TB-42)**.
  - Stop y objetivo en la misma vela: **gana el stop**. En la vela de 5m de la entrada el stop cuenta y el objetivo no se evalúa (la regla actual).
  - **El stop nunca se mueve en contra.** En esta hipótesis tampoco se mueve a favor: **el trailing stop no se prueba ahora**; va en una hipótesis futura (decisión abierta del documento del CEO: "comparar el objetivo fijo de 2R contra un trailing stop").
- **Una operación a la vez.** Las señales con la operación abierta se ignoran (se cuentan como `max_open_bots`).
- **Comisiones:** taker en la entrada y en las dos salidas, en las dos variantes. **Informativo, no cuenta:** las mismas operaciones con comisión maker (0,02%) en la entrada y en el objetivo (el stop sigue taker con deslizamiento). Es optimista: supone que una límite se habría llenado igual.

### Grid de 1h

- **Apertura (al cierre de una vela de 1h):** régimen de grid (ADX < 20) y **rango claro**:
  - Rango = máximo y mínimo de las últimas **24** (variante 1) o **48** (variante 2) velas de 1h cerradas, la de la decisión incluida. Piso redondeado hacia abajo y techo hacia arriba al tick (como el Grid actual).
  - El cierre de la vela de la decisión está **dentro** del rango (estrictamente entre piso y techo).
  - Ancho = (techo − piso) ÷ piso, entre **1,5% y 6%**, extremos incluidos **(TB-42: la misma fórmula que la planilla del CEO, columna G de Grids)**.
- **Ejecución:** se ponen las órdenes en la apertura de la vela de 5m siguiente. Grid neutral (sin posición inicial: compras límite debajo del precio, ventas límite encima). Si esa apertura ya está fuera del rango, **no se abre y se cuenta** (`open_out_of_range`) **(TB-42)**.
- **Capital del grid (TB-42):** el **100% del capital realizado del momento** de la apertura. Ver la justificación abajo.
- **Niveles, con la regla del Grid actual** (`src/strategies/grid-neutral/plan.ts`): grillas aritméticas; cantidad máxima de grillas con separación ≥ 0,40% del techo (`minGridSpacing` 0,004), tope 50 (`maxGrids`); niveles redondeados al tick y separación revisada con los niveles ya redondeados; filtro de rentabilidad por grilla en el techo > 2 veces la comisión maker (`minProfitToFeeRatio` 2); si una cantidad de grillas falla, se prueba con una menos; por debajo de **4** grillas (`minGrids`) **se descarta y se cuenta** con el último motivo.
- **Tamaño y apalancamiento (TB-42):** la cantidad por orden es la **mínima que permite el par**: `minNotional` ÷ piso, hacia arriba al `stepSize`, y al menos `minQty` (así la orden más barata, en el piso, llega al mínimo). Nocional = cantidad × suma de los N niveles de abajo (la misma cuenta que usa el plan actual para la inversión). Apalancamiento = nocional ÷ capital del grid, hacia arriba al entero. Si supera 5x, se prueba con una grilla menos; por debajo de 4 grillas, se descarta y se cuenta. Es distinto del dimensionamiento del Grid actual, que reparte un presupuesto de peor caso hasta stops por precio: acá el stop es sobre el PnL y no hay stop por precio.
- **1R del grid** = 1,5% del capital del grid (la pérdida planeada en el stop).
- **Salidas, lo que ocurra primero:**
  - **Stop:** PnL total del grid ≤ −1,5% del capital del grid.
  - **Take profit:** PnL total ≥ +3% del capital del grid.
  - **Fuera de rango:** una vela de 15m **cierra** por encima del techo o por debajo del piso; se cierra a mercado en la apertura de la vela siguiente (`out_of_range`).
  - PnL total **(TB-42)** = ganancias realizadas de las grillas, netas de comisión maker, + resultado no realizado del inventario abierto, + funding cobrado o pagado. Es lo que muestra Binance como PnL del grid.
  - Todas las salidas son a mercado: deslizamiento en contra y comisión taker.
- **Simulación con velas de 5m y orden dentro de la vela (TB-42, conservador):**
  - Las órdenes límite del grid se llenan solo si el precio las **atraviesa** (compra: `low` < nivel; venta: `high` > nivel), con comisión maker; tocar no alcanza. Cada intervalo hace como mucho un ciclo por vela.
  - Se simulan los dos recorridos de cada vela: apertura → máximo → mínimo → cierre y apertura → mínimo → máximo → cierre. En cada tramo primero se llenan los niveles que el tramo atraviesa y después se mira el PnL en el extremo del tramo.
  - **Stop:** si se alcanza en **cualquiera** de los dos recorridos, se toma el stop. Sale al precio en que el PnL llega a −1,5% (con el inventario de ese momento), con deslizamiento y comisión taker; si la vela abre con el PnL ya debajo, sale en la apertura.
  - **Take profit:** se toma solo si se alcanza en **los dos** recorridos y ninguno toca el stop en esa vela. Sale al precio en que el PnL llega a +3%, con deslizamiento y comisión taker; si la vela abre ya por encima, sale en la apertura, sin mejora.
  - Si no hay salida, la vela sigue con el recorrido de menor patrimonio (la regla actual del Grid).
  - El fuera de rango se mira solo en los cierres de 15m (velas de 15m reales de la caché).
  - **Funding** sobre la posición neta del inventario, con las filas reales.
- **Después de cerrar:** se reabre solo si en un cierre de 1h **posterior** se cumplen otra vez todas las condiciones (rango recalculado, límite diario y lugar libre).
- **Comisión maker** en las órdenes de la grilla; taker en las salidas.

#### Por qué el capital del grid es el 100% del capital (TB-42)

- **Riesgo comparable:** el stop pierde 1,5% del capital, frente al 1% de la tendencia: el mismo orden, y dentro del tope de 5% del peor caso de `risk/`. En R quedan en la misma escala (stop −1R, take profit +2R, igual que la tendencia), y los resultados en USDT muestran la diferencia. Dos stops del grid en el mismo día llegan al −3% del límite diario.
- **La alternativa de igualar el riesgo** (capital del grid ≈ 67% del capital, para que el stop pierda 1%) no es viable con BTC: con `stepSize` 0,001 BTC, cuatro órdenes de 0,001 piden un nocional de unos 4 × 0,001 × precio, y con 66,7 USDT a 5x (333 USDT) solo entran si BTC vale menos de unos 83.000 USDT. Gran parte de 2025 y 2026 quedaría sin grid por el tamaño mínimo, no por la regla. Con 100 USDT entran hasta unos 125.000 USDT.
- **El capital se compone:** si el capital cae, el grid se achica y puede quedar sin lugar a precios altos; esos descartes se cuentan.

## Qué se espera y por qué

- **Operaciones (estimación propia, sin medir):** tendencia, unas 600 a 1.500 por variante en todo el período; grid, unas 300 a 900 por variante. Puede ser bastante menos por los descartes de tamaño (ver riesgos).
- **Expectativa: no se fija un número.** La estrategia sale de reglas clásicas, no de datos medidos; el proyecto no tiene investigación que respalde una ventaja en BTC a 15m.
- **Los costos pesan mucho en la tendencia.** Con un stop típico del 0,5% (2 ATR de 15m en BTC), una ganadora deja unos **+1,33R** (2R menos deslizamiento de ida y vuelta y comisiones taker) y una perdedora unos **−1,17R** (el deslizamiento no entra en el 1R de `risk/`). Hace falta **cerca de 47% de aciertos para empatar**. Con stops más cortos es peor.
- **Operaciones necesarias para t > 3** con esas salidas (`n ≈ 14,75 · (σ/μ)²`):

| Aciertos | Expectativa | Operaciones necesarias |
| --- | --- | --- |
| 50% | +0,08 R | unas 3.600 |
| 52% | +0,13 R | unas 1.360 |
| 55% | +0,21 R | unas 540 |
| 60% | +0,33 R | unas 200 |

- Con 600 a 1.500 operaciones, solo una ventaja de 0,15 a 0,2 R por operación o más (unos 53% a 55% de aciertos) saldría concluyente. **Lo más probable es "no concluyente" o expectativa negativa** en la tendencia.
- **Grid:** el Grid de 4h quedó en pausa por falta de ventaja neta de costos (TB-28). Con separación ≥ 0,40% y comisión maker 0,04% por ciclo, cada grilla deja margen, pero las salidas a mercado (taker y deslizamiento) y el stop de −1,5% pueden comerse la ganancia. No se espera un número; **lo más probable es "no concluyente"**.
- **Variante B frente a A:** el swing de 2 velas suele quedar más cerca que 2 ATR, así que se esperan más descartes por apalancamiento > 5x y por `cost_to_profit`, y stops más chicos con más costo relativo. Es una expectativa, no un criterio.

## Período y pares

- **Período (2021-01-01 a la última vela disponible):** la fecha final es la de la última vela cerrada de 5m en la caché al correr; se anota en el ticket. Con el calentamiento que ya baja TB-41 (velas desde 2020-06/07 y funding desde 2020-12-31), la EMA 200 y el ADX de 1h tienen valor desde el primer día.
- **Datos nuevos:** BTCUSDT **nunca se usó en un backtest del proyecto** (quedó afuera de TB-16, TB-30, TB-32 y TB-34 por el `minNotional`). Las reglas tampoco se probaron. Contexto que le resta independencia: el CEO diseñó la estrategia mirando gráficos de BTC, y su backtest manual con Replay (`estrategia.md`, "Cómo se prueba") usa meses del 2026-05-17 al 2026-12-06, dentro de este período. Hoy la planilla está vacía, así que no hay resultados manuales previos; el que se haga después no es independiente de este.
- **Pares:** BTCUSDT.

## Corridas

Los comandos los define la implementación de TB-40. Se corren todas sobre el mismo período, después de commitear esta hipótesis:

1. **Por variante, cada estrategia sola (las que deciden) (TB-42):** tendencia A, tendencia B, grid 24 h y grid 48 h, cada una en una corrida continua de todo el período, con costos normales y ×2 (como la corrida continua del breakout de TB-34: no se optimiza nada, así que no hace falta cortar en 70/30 para elegir parámetros). El límite diario se aplica a las operaciones de esa corrida.
2. **Combinadas, informativas (no cuentan ni llevan veredicto, como la combinada actual):** las 4 combinaciones (A + 24 h, A + 48 h, B + 24 h, B + 48 h), con un solo lugar compartido y el límite diario común, que es como operaría el CEO.

## Criterio de aprobación

Se fija ahora, no después de ver los números. Se aplica **a cada estrategia y variante por separado**, sobre la corrida continua de todo el período con costos normales:

- **Expectativa positiva después de costos:** expectativa en R > 0 (la misma métrica del t).
- **Profit factor > 1,3**, en USDT netos (la definición de `src/metrics/` y de la planilla del CEO). El profit factor en R se informa al lado.
- **Significancia:** t > `minTStatistic` (hoy 3), con `t = media / (desvío / √n)` sobre el resultado por operación en R. Además, `n` de al menos `minTradesForSignificance` (30) y de al menos las "Operaciones necesarias" del informe. Si no, el resultado es **"no concluyente"**, no "casi aprobado".
- **Operaciones mínimas:** las del protocolo de arriba (30 y las necesarias) y las 100 de `minTradesForApproval` (`docs/strategy.md` sección 6).
- **Drawdown máximo < 30%** (`maxDrawdownForApproval`, `docs/strategy.md` sección 6), medido sobre el patrimonio valuado a mercado.
- **Tramo de validación (sección 6):** se informa además la expectativa en R del último 30% del período (la regla de `docs/strategy.md`), sin cambiar el veredicto de arriba.
- **Las cuatro condiciones juntas** (expectativa > 0, PF > 1,3, t > 3 con las operaciones mínimas y drawdown < 30%) dan "aprobada". Expectativa en R negativa con costos normales **descarta** la variante.
- **El criterio del CEO de "90% de operaciones que respetan las reglas"** aplica solo al backtest manual y al papel, **no a este backtest** (acá todas las respetan por construcción).
- **"No concluyente" no habilita dinero real:** a lo sumo papel, que prueba la ejecución y no la ventaja, salvo una decisión explícita del CEO.
- **Elegir la mejor variante** de cada estrategia no es evidencia por sí mismo: por eso cada una cuenta.

## Variantes previstas

| Variante | Estrategia | Valor |
| --- | --- | --- |
| 1 | Tendencia | A: stop a 2 × ATR 14 de 15m |
| 2 | Tendencia | B: stop en el último swing confirmado de 15m (pivote de 2 velas a cada lado) |
| 3 | Grid de 1h | Rango de las últimas 24 velas de 1h |
| 4 | Grid de 1h | Rango de las últimas 48 velas de 1h |

El resto, fijo en todas: lo de "Reglas comunes" y lo de cada estrategia (RSI 14 con 40/60, EMA 50/200, ADX 14 con 25 y 20, objetivo 2R, riesgo 1% compuesto, ancho 1,5% a 6%, stop −1,5%, take profit +3%, separación 0,40%, tope 5x, límite diario de 3 pérdidas o −3%).

**Variantes contadas: 4** (2 de tendencia y 2 de grid de 1h).

- **Umbral:** el protocolo **no ajusta** `minTStatistic` por la cantidad de variantes; el umbral de 3 ya es el exigente de Harvey, Liu y Zhu (pensado para muchas pruebas). Se cuentan y se informan, y el umbral queda en 3.
- **Variantes ya registradas:** el registro local (`data/backtest/variants.jsonl`, 5 líneas al escribir esto) tiene 3 corridas de DCA y 2 de breakout, de 2024-12-01 a 2026-11-30, en SOL, XRP, BNB, NEAR y AAVE. Son otras reglas, así que **no se suman** a estas. El breakout es de la misma familia (seguir la tendencia) y queda como contexto. El Grid de 4h de TB-16 no figura en el registro local (es anterior a TB-29) y es otra regla.
- **El registro cuenta por nombre de estrategia** (hoy `grid`, `dca` y `breakout`). La implementación tiene que registrar estas variantes con nombres propios para la tendencia y para el grid de 1h. Si el grid de 1h se registra como `grid`, el conteo automático lo mezcla con el Grid de 4h.

### Informativo (no cuenta como variante ni lleva veredicto)

- **Horario del CEO:** el subconjunto de operaciones (y grids) **abiertas** entre las **09:00 y las 23:00 de Asunción** (09:00 incluido, 23:00 excluido), con la hora del llenado de la entrada. Se convierte con la zona `America/Asuncion` de la base IANA, que ya tiene el cambio de 2024 a UTC−3 fijo (antes había horario de verano e invierno) **(TB-42)**. Es un **filtro sobre las mismas operaciones**, no una corrida aparte: no es lo mismo que operar solo en ese horario (el lugar ocupado y el límite diario cambiarían).
- **Tendencia con comisión maker** en la entrada y el objetivo.
- **Costos ×2.**
- **Combinadas** (ver "Corridas").
- **Descartes por motivo:** `min_notional`, apalancamiento > 5x, `swing_wrong_side`, `open_out_of_range`, menos de 4 grillas, cada rechazo de `risk/` por código, límite diario y huecos.

## Riesgos

- **Tamaño grueso con 100 USDT en BTC:** con `stepSize` 0,001 BTC (unos 90 a 125 USDT por paso a los precios de 2025 y 2026) y un riesgo de 1 USDT, la tendencia solo entra con stops de menos de ~1% (con más, la cantidad redondea a 0) y de más de ~0,2% (con menos, pide más de 5x). Entre esos dos, la cantidad redondeada hacia abajo deja el riesgo real bastante por debajo del 1%. El resultado en R no se deforma (1R es el riesgo del plan ya redondeado), pero el resultado en USDT sí. A precios de 2021 y 2022 el paso es más fino.
- **`cost_to_profit` de `risk/`:** rechaza si las comisiones y el funding estimado superan el 20% de la ganancia esperada. Con objetivo 2R y comisión taker de ida y vuelta (0,10%), rechaza los stops menores a ~0,25%. Filtra operaciones que el CEO tomaría a mano.
- **Orden dentro de la vela:** con velas de 5m la ambigüedad es chica, pero las reglas pesimistas (stop en cualquier recorrido, take profit solo en los dos) bajan algo el resultado del grid.
- **Último precio y no precio de marca** para stops y PnL (limitación conocida).
- **Filtros de hoy** en todo el período (limitación conocida).
- **La entrada a mercado** en la apertura siguiente supone que el CEO entra apenas cierra la vela de 15m; en la realidad tarda.
- **Muestra efectiva:** las operaciones seguidas de la tendencia no son del todo independientes (mismo tramo de tendencia); un t apenas arriba de 3 es optimista.
- **Noticias incluidas:** pueden sumar pérdidas (o ganancias) que el CEO evitaría a mano.

## Resultado (se llena después de correr)

Va en la sección "Resultados" del ticket: [TB-40](https://ippo-team.atlassian.net/browse/TB-40). Campos, por variante (A / B / 24 h / 48 h):

- Período (con la fecha de la última vela):
- Par:
- Operaciones y descartes por motivo:
- Expectativa en USDT y en R, costos normales y ×2:
- Profit factor (USDT y R):
- % de aciertos:
- Drawdown máximo:
- Variantes contadas:
- t y operaciones necesarias:
- Subconjunto 09:00 a 23:00 de Asunción (n, expectativa en R):
- Tendencia con maker (expectativa en R):
- Combinadas (n, expectativa en R, drawdown):
- Conclusión:

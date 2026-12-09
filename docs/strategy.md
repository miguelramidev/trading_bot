# Estrategia

El bot no inventa operaciones: detecta en qué **régimen** está el mercado y, según eso, recomienda uno de los bots de futuros de Binance con parámetros calculados. Todos los valores de este documento son **iniciales**: se ajustan con el backtest (TB-16) y viven en `src/config/`.

| Régimen | Herramienta | Ticket |
| --- | --- | --- |
| Lateral | Futures Grid **neutral** | TB-8 |
| Tendencia alcista | Futures DCA **long** | TB-7 |
| Tendencia bajista | Futures DCA **short** | TB-7 |
| Dudoso | Nada: no se emiten señales | — |

Se descartó operar futuros a mano y los grids long y short.

## 1. Detector de régimen (TB-23)

Se calcula en velas de **4h** cerradas.

- **Tendencia alcista:** precio > EMA200, EMA50 > EMA200 y ADX(14) > 25.
- **Tendencia bajista:** precio < EMA200, EMA50 < EMA200 y ADX(14) > 25.
- **Lateral:** ADX(14) < 20 y ancho de las bandas de Bollinger (20, 2) por debajo de su mediana de las últimas 100 velas.
- **Dudoso:** cualquier otro caso (por ejemplo, ADX entre 20 y 25). No se recomienda nada.

Para no saltar de un régimen a otro con cada vela, un cambio se confirma recién con **2 velas de 4h seguidas** en el régimen nuevo. Aplica a todo cambio (también hacia y desde dudoso); al principio el régimen confirmado es dudoso, y una vela distinta en medio corta la cuenta. Si falta algún dato para calcular un indicador (la EMA200 necesita 200 velas), la vela es dudosa. Además, hasta tener 500 velas (`warmupCandles`, las que carga el mercado al arrancar) el régimen es dudoso: la EMA200 arranca con la SMA de las primeras velas y su valor depende de cuántas se pasen. El bot guarda 1000 velas de 4h por par, así el régimen confirmado tiene margen; con 500 velas justas nunca se confirma nada. El detector rechaza velas con valores no finitos, repetidas, desordenadas o separadas de la anterior por algo distinto de 4h. La mediana del ancho incluye la vela actual y exige 100 anchos válidos.

## 2. Futures Grid neutral (lateral, TB-8)

**Cuándo:** régimen lateral confirmado y sin funding extremo (se rechaza si |funding| ≥ 0,05% por período). Código: `planGridNeutral` y `shouldCloseGrid` en `src/strategies/grid-neutral/`; parámetros en `src/config/grid.ts`.

**Parámetros que sugiere:**

- **Rango:** máximo y mínimo de las últimas 40 velas de 4h cerradas (configurable de 30 a 50), redondeados hacia afuera al `tickSize`.
- **Stop:** 1 ATR(14) de 4h por fuera de cada extremo del rango (stop bottom y stop top).
- **Grillas:** son intervalos (N grillas = N+1 niveles), de 4 a 50. Se elige la mayor cantidad que respete una separación mínima de 0,40% medida contra el techo, **después de redondear los niveles al tick**. Si las grillas quedan muy juntas al redondear al tick, la orden más chica no llega al mínimo del par o la ganancia por grilla no alcanza, se prueba con una grilla menos, hasta el mínimo; los demás rechazos (apalancamiento, liquidación, datos inválidos) cortan la búsqueda y se devuelven con su motivo, igual que si ninguna cantidad sirve.
- **Peor caso** (todas las órdenes de un lado llenas y toca el stop, con comisiones): ≤ 5% del capital. Se calcula orden por orden con los niveles ya redondeados.
- **Apalancamiento:** el mínimo que haga falta, hasta 5x (TB-11), con la liquidación al menos 2 veces más lejos que el stop.
- **Inversión:** no es el capital. El plan da la inversión que hay que cargar en Binance, calculada para que la cantidad por orden que deduce Binance (con N o N+1 niveles, y coeficiente 0,8 o 1) nunca supere la del plan. `expectedQuantityPerOrder` es la cantidad máxima: la app puede mostrar menos.
- **Ganancia por grilla:** se informa como rango, mínimo (contra el techo) y máximo (contra el piso), con comisión maker. La mínima tiene que superar 2 veces la comisión; si no, se rechaza con `low_profit` (las grillas quedan muy juntas).

**Ejemplo** (valores del test de `plan.test.ts`): capital $20 en SOL, rango 148–152 → 4 grillas, 2x, inversión $11,96, pérdida máxima ≈ $0,90 (el tope del 5% es $1).

**Pendiente de confirmar en la app:** la fórmula exacta con la que Binance deduce la cantidad por orden.

**Recomendar cerrar cuando** (se evalúa en cada vela de 4h cerrada):

- la última vela cierra fuera del rango (`out_of_range`), o
- ADX(14) > 25 (`adx_trend`: empezó una tendencia).

## 3. Futures DCA (tendencia, TB-7)

**Cuándo:** tendencia confirmada, y solo **a favor**: long en alcista, short en bajista.

**Entrada:** se arranca en un retroceso, nunca en cualquier momento. En velas de **1h**:

- Long: el precio toca la zona entre la EMA20 y la EMA50, con RSI(14) entre 40 y 50, y la vela de confirmación cierra al alza.
- Short: lo mismo al revés, con RSI(14) entre 50 y 60.

**Parámetros que sugiere (protección obligatoria):**

- Orden base + **máximo 2 órdenes de seguridad**.
- Separación entre órdenes: 1 ATR y 2 ATR de 1h desde la entrada (no porcentajes fijos).
- Multiplicador de volumen ≤ 1,5. **Nunca 2x**: eso es martingala.
- **Take profit: % fijo sobre el precio promedio de entrada**, no un precio fijo. Así, cada orden de seguridad que se llena mejora el promedio y acerca el objetivo. Valor inicial: 1,5–2% de movimiento de precio; el definitivo sale del backtest (comparar 1%, 1,5%, 2% y 3%).
  - Ojo: % de precio no es % de ROI. Con 3x, un 1,5% de precio es ~4,5% de ROI. Confirmar en la app cuál pide Binance y armar el bloque "Configurar en Binance" con el que corresponda.
- **Stop loss obligatorio** donde la tendencia deja de valer: cierre de 4h al otro lado de la EMA50, o más allá del último swing.
- Apalancamiento: 2–3x.
- **Peor caso** (todas las órdenes llenas y toca el stop): ≤ 5% del capital. Si no se cumple, se achica la orden base; si aun así no llega al `minNotional`, se rechaza.

**Recomendar cerrar cuando:** ADX(14) < 20, o el régimen pasa a lateral.

## 4. La señal

Cada señal que sale por Telegram lleva:

- Par, régimen, herramienta (Grid neutral o DCA long/short).
- **Por qué sí** (✅), **precauciones** (⚠️) y **por qué no** (❌), con una frase en español cada una, y un puntaje de confianza de 0 a 100. Ninguna señal sale sin al menos 3 razones a favor y la lista de riesgos.
- Pérdida máxima en USDT si toca el stop.
- Bloque **"Configurar en Binance"** con los campos en el mismo orden que la app, listo para copiar.
- Botones "Lo abrí" / "Lo ignoré" para el registro.

## 5. Seguimiento

Binance no tiene una API pública para crear ni leer los Futures Grid y Futures DCA, así que el CEO avisa cuando abre o cierra uno (`/abierto`, `/cerrado` en Telegram). El bot vigila el régimen de cada bot abierto y avisa cuando conviene cerrarlo. Un solo bot abierto a la vez mientras el capital sea menor a $50.

## 6. Cómo se aprueba una estrategia

En el backtest de 1–2 años (TB-16), con comisiones, funding y slippage:

- Se ajusta en el 70% de los datos y se valida en el 30% restante, sin tocarla.
- Expectativa positiva en el tramo de validación.
- Al menos 100 operaciones.
- Drawdown máximo < 30%.

Después, 4 semanas en papel (TB-17) con expectativa positiva y no peor que la mitad de la del backtest. Si una estrategia no pasa, no se usa con dinero real.

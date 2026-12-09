# Futures DCA de Binance (USDⓈ-M): campos, fórmulas y reglas para el bloque "Configurar en Binance"

- **Fecha:** 2026-12-09
- **Pedido por:** TB-7
- **Profundidad:** normal (no repite lo de TB-2 ni TB-3: mínimos por par, comisiones base y descuento BNB siguen valiendo)

## Respuesta corta

- Los campos son: precio de desviación, objetivo de take profit, margen de la orden base, margen de las órdenes DCA, máximo de órdenes DCA (tope 50), apalancamiento, multiplicadores de desviación y de monto, auto-añadir margen, condición de inicio/parada y stop loss. **No hay rangos numéricos publicados** (salvo 50 órdenes y 10 bots).
- Fórmula de precios (ejemplo oficial, multiplicador 2): DCA#1 = 1%, DCA#2 = 3% = (1 + 1x2^1), DCA#3 = 7%. O sea, el paso n es `desviación x mult^(n-1)` y se **acumula** desde la orden base. Con **multiplicador de desviación = 1**, las órdenes quedan a 1 y 2 veces la desviación: con desviación = ATR/precio, eso es exactamente "1 ATR y 2 ATR".
- Take profit: la fórmula oficial es sobre el **precio promedio**, sin apalancamiento (aunque la página lo llama "ROI"). Stop loss: sobre el **precio de llenado de la orden base** de la ronda, no el promedio.
- Mínimos y API: **no hay mínimo publicado** y **no hay API pública** documentada para crear/leer el bot (no se encontró; ausencia de evidencia, no prueba).

## Hallazgos

### 1. Campos (confianza: media; una sola fuente oficial detallada, más el blog oficial que coincide) [1][2]

Orden exacto de la pantalla **no se pudo ver** (la app/web exige sesión). Orden según la FAQ oficial (inferencia: puede no ser el de la app):

| Campo (inglés) | Unidad / regla | Rango publicado |
| --- | --- | --- |
| Price Deviation | % entre la orden base y la primera orden DCA | No publicado |
| Take Profit Target | % por ronda | No publicado |
| Base Order Margin | Margen inicial reservado para la orden base de cada ronda (USDT, inferencia) | No publicado |
| DCA Order Margin | Margen preasignado para las órdenes DCA siguientes | No publicado |
| Max DCA Orders | Tope de adiciones por ronda; puede colocar menos si falta margen | **máx. 50** |
| Leverage | Selectable; el blog dice "hasta 125x" (el real depende del par) | Sin mínimo publicado |
| Price Deviation Multiplier | Escala la distancia entre órdenes | No publicado (ejemplo: 2) |
| DCA Order Amount Multiplier | Escala el tamaño de cada orden DCA siguiente | No publicado (ejemplo: 2) |
| Auto-add Margin (opcional) | Se activa con ratio de margen >= 0,8, apunta a 0,6, espera 5 s; se puede fijar un máximo | - |
| Start Condition | Instant (orden base a mercado al crear) o precio de disparo | - |
| Stop Condition | Terminar tras la ronda actual, o precio de parada | - |
| Stop Loss | % (ver punto 3) | No publicado |

- No encontré nombres en español: **no se pudo confirmar** (las páginas de Binance en español/otros idiomas no se leyeron).
- **Ciclos: sí.** Cada ronda abre con orden base a mercado; el take profit y las órdenes DCA son límite. Al llenarse el TP arranca otra ronda si hay fondos [1]. Para "una sola vez" hay que usar "terminar tras esta ronda".
- Máximo 10 bots Futures DCA a la vez, incluso en el mismo par [1][3].
- **Modo de margen (aislado/cruzado): no se pudo confirmar** (las páginas solo mencionan margen de portafolio vs. normal para el auto-añadir). Hay que mirarlo en la pantalla.
- Lanzado el 2025-11-06 [3]. Regiones restringidas sin especificar [3].

### 2. Precio de cada orden DCA (confianza: media-alta en el ejemplo, media en la generalización) [1]

Ejemplo oficial (desviación 1%, multiplicador 2):

- DCA#1: 1% = (0 + 1 x 2^0)%
- DCA#2: 3% = (1 + 1 x 2^1)%
- DCA#3: 7% = (3 + 1 x 2^2)%

Generalización (inferencia, la página no da fórmula): cambio acumulado de precio hasta la orden n = `d x (m^n - 1)/(m - 1)` si m != 1, y `n x d` si m = 1. No es `d x (1+m)`: es el paso `d x m^(n-1)` acumulado. Montos: DCA#3 = 2^2 x 100 con monto DCA#1 = 100, es decir `monto_n = monto_1 x k^(n-1)`; el multiplicador no aplica a la orden base.

**Traducción de "1 ATR y 2 ATR":**
- Price Deviation = ATR / precio de entrada (como %).
- Price Deviation Multiplier = **1** (pasos iguales: 1 ATR y 1 ATR más = 2 ATR acumulados).
- Max DCA Orders = 2.
- DCA Order Amount Multiplier = el elegido (<= 1,5).
- Limitación: Binance no deja fijar "2 ATR" directo; la desviación se mide desde la orden base **a su precio real de llenado a mercado** (stop y TP de la ronda también), así que hay slippage entre el precio de señal y el de llenado (inferencia). Si se quisiera paso 2 ATR para la segunda con multiplicador distinto de 1, desviación = ATR y m = 2 daría 1 y 3 ATR: no sirve. El multiplicador 1 es el único que da 1 y 2.
- Si el % se redondea en la app (decimales permitidos: no confirmado), la distancia real difiere un poco.

### 3. Take profit y stop loss (confianza: media-alta) [1]

- **Take profit:** fórmula oficial long: `TP ROI = TP price / Average Price - 1`; short: `1 - TP price / Average Price`. Es **movimiento de precio sobre el promedio**, sin multiplicar por apalancamiento, pese al nombre "ROI" (el texto de la FAQ dice "profit percentage (ROI)"). El blog dice que se calcula "contra el precio de entrada promedio a medida que evoluciona la ronda" [2], por lo que se recalcula al llenarse cada orden DCA. **Duda residual:** no pude ver la pantalla; conviene que el CEO verifique que el valor ingresado es el % de precio (no multiplicado por el apalancamiento).
- **Stop loss:** `Long: precio inicial de llenado de la ronda x (1 - SL%)`; short: `x (1 + SL%)`. Es **desde la orden base, no desde el promedio**, y al activarse el bot termina [1]. Binance advierte que sin stop la pérdida puede ser ilimitada [3 y blog]. Consecuencia para nuestra estrategia: el SL% debe ser mayor que la distancia a la 2.ª orden DCA (2 ATR) más un margen; si no, el stop salta antes de que se llene la segunda. Inferencia: SL% = (2 ATR + colchón)/precio de la orden base.

### 4. Inversión mínima y comisiones (confianza: baja en mínimos, media en comisiones)

- **Mínimo de inversión: no publicado** en la FAQ, el blog ni los términos [1][2][4]. Si aplica el `minNotional` del par a cada orden (5 USDT en los pares del TB-2) **no está confirmado**; es lo esperable porque son órdenes de futuros USDⓈ-M normales (inferencia). Cálculo propio: margen por orden x apalancamiento >= 5 USDT para cada orden (base, DCA1, DCA2). Con k = 1,5 y base b: 3 órdenes suman b x (1 + 1,5 + 2,25) = 4,75 b de margen. Con 20 USDT de capital, b ≈ 4 USDT de margen, que a 2x da base de 8 USDT y DCA2 de 18 USDT (cumple 5). A confirmar en la pantalla.
- **Comisiones:** "se aplican las tarifas de futuros; no hay comisiones adicionales" [1]; los términos dicen que "pueden generar comisiones" [4]. La base es TB-2 (maker 0,02% / taker 0,05%, -10% con BNB, que incluye Futures DCA). Orden base a mercado (taker), TP y DCA límite (maker). Se paga funding mientras la posición esté abierta.

### 5. API (confianza: baja-media)

No encontré documentación oficial de endpoints para crear ni leer bots de Grid o DCA; la ayuda de Binance solo describe crearlos desde la web/app, y el único algoritmo con API que apareció es TWAP en spot [5]. Coincide con lo esperado, y además la regla 1 del proyecto prohíbe crear bots. No hay forma de verificar con certeza que no exista sin leer la documentación de desarrolladores completa.

### 6. Lo que importa con 20 USDT

- La orden base es a **mercado** (taker, con slippage) y define stop y TP: la señal tiene que dar el precio de referencia con tolerancia.
- Margen preasignado: las órdenes DCA reservan margen desde el inicio, así que el capital "usado" es la suma de las 3 órdenes, no solo la base. Con k = 1,5 la última orden es 2,25 veces la base.
- Auto-add Margin existe pero con 20 USDT y stop obligatorio conviene **apagarlo**, para no inflar el riesgo más allá del capital destinado (decisión de diseño, no de Binance).
- El funding se paga sobre el notional (TB-2): el bot reabre rondas, ojo con pares de 4 h con tasas extremas.
- Rondas repetidas: si no se quiere que el bot reabra, elegir "terminar tras esta ronda"; si no, volverá a entrar por su cuenta con un precio que el bot de señales no revisó (riesgo para la regla "toda señal pasa por risk/").

## No se pudo confirmar

- Orden exacto y nombres de la pantalla (hace falta sesión), nombres en español.
- Rangos y decimales permitidos de desviación, multiplicadores, TP y SL; inversión mínima de la pantalla.
- Si el TP ingresado es precio puro o ROI con apalancamiento (la FAQ usa el nombre "ROI" con fórmula de precio).
- Modo de margen del bot y si el `minNotional` aplica a cada orden.
- Ausencia de API (no hay doc que la niegue ni la afirme).

## Fuentes

1. [Futures DCA (FAQ oficial)](https://www.binance.com/en/support/faq/detail/fc3f0b8ffa3c4389b4b8805bd6e4f52c) — Binance Support, consultada 2026-12-09.
2. [Blog oficial de Binance sobre Futures DCA](https://www.binance.com/en/blog/futures/5242805583084073747) — Binance, consultada 2026-12-09.
3. [Binance introduces new Futures DCA trading bot](https://www.banklesstimes.com/articles/2025/11/06/binance-introduces-new-futures-dca-trading-bot-to-automate-trades/) — Bankless Times, 2025-11-06, consultada 2026-12-09 (tercero).
4. [Binance Trading Bots Terms](https://www.binance.com/en/support/faq/binance-trading-bots-terms-d5a7e374026f4f19a9c1aa0ae226c3ca) — Binance, consultada 2026-12-09.
5. Resultados de búsqueda sobre API de Trading Bots (sin documentación oficial de endpoints), consultada 2026-12-09.

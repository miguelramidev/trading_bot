# Futures Grid de Binance (USDⓈ-M): reglas, inversión mínima y viabilidad del modo neutral con 20 a 50 USDT

- **Fecha:** 2026-12-08
- **Pedido por:** TB-3 (alimenta TB-8, bloque "Configurar en Binance")
- **Profundidad:** normal

## Respuesta corta

- **Viable: sí**, con 20 a 50 USDT, 2 a 3x y 3 a 5 grillas. Con el mínimo de 5 USDT por orden (casi todos los pares chicos), la fórmula de Binance da un mínimo de unos 10 a 16 USDT para 5 grillas, según el apalancamiento (inferencia mía, calculada con la fórmula oficial; ver tabla).
- **Pares:** XRPUSDT, DOGEUSDT, ADAUSDT, SOLUSDT y BNBUSDT tienen `minNotional` = 5 USDT. ETHUSDT (20) y BTCUSDT (50) no sirven con este capital.
- **Techo de grillas** (inferencia con rango angosto, ~2% entre piso y punto medio): con 20 USDT ~6 a 9 grillas (2x a 3x); con 40 USDT ~12 a 18. El `strategy.md` pide 3 a 5, que queda muy por debajo del techo.
- **Lo que no se pudo confirmar:** el mínimo exacto que muestra la app (el `adjust_coef` cambia con el mercado), si el stop puede quedar dentro del rango. Hay que mirar el aviso de la app antes de confirmar cada grid.

## Hallazgos

### 1. Inversión mínima (confianza: alta en la fórmula, media en los números)

Fórmula oficial para USDⓈ-M [1]:

```
min grid qty       = max(minQty, minNotional / grid_lower_limit)
min_initial_margin = min grid qty * sum(price) / (leverage * adjust_coef)     # neutral
```

- `sum(price)` es la suma de los precios de las grillas: más grillas, más términos.
- `adjust_coef` = 0,8 por defecto y "se ajusta según el mercado" [1].
- La regla de fondo: "el notional de cada orden de la grilla debe cumplir el mínimo". Si no, hay que bajar la cantidad de grillas o subir el margen inicial [1].
- Efecto práctico (inferencia): como `min grid qty` ≈ `minNotional / precio_piso`, el precio del par se cancela y el mínimo queda ≈ `minNotional * N * (precio_medio / precio_piso) / (leverage * 0,8)`. Para pares con `minNotional` = 5 y rango angosto (medio/piso ≈ 1,02), da **≈ 6,4 * N / leverage** USDT.

| Grillas (N) | Mínimo a 2x | Mínimo a 3x |
| --- | --- | --- |
| 3 | ~9,6 | ~6,4 |
| 5 | ~16 | ~10,6 |
| 8 | ~25,5 | ~17 |
| 10 | ~32 | ~21 |

Techo de grillas = capital * leverage * 0,8 / (5 * 1,02) (inferencia; vale igual para todos los pares con `minNotional` 5, si ese `minNotional` es el que cuenta y no `minQty`):

| Capital | A 2x | A 3x |
| --- | --- | --- |
| 20 USDT | ~6 | ~9 |
| 40 USDT | ~12 | ~18 |

Si el rango es más ancho, o `sum(price)` cuenta N+1 niveles, el techo baja un poco. Margen de seguridad: usar como máximo la mitad del techo.

`exchangeInfo` en vivo, consultado 2026-12-08 [2] (el verificador leyó la respuesta completa y confirmó estos valores):

| Par | minNotional | minQty / stepSize | tickSize |
| --- | --- | --- | --- |
| XRPUSDT | 5 | 0,1 | 0,0001 |
| DOGEUSDT | 5 | 1 | 0,00001 |
| ADAUSDT | 5 | 1 | 0,0001 |
| SOLUSDT | 5 | 0,01 | 0,01 |
| BNBUSDT | 5 | 0,01 | 0,01 |
| ETHUSDT | 20 | 0,001 | 0,01 |
| BTCUSDT | 50 | 0,001 | 0,1 |

El monto mínimo real también depende de `minQty` en pares de precio muy alto (por eso ETH y BTC no sirven).

### 2. Parámetros que pide al crear en modo manual (confianza: alta) [1]

| Parámetro | Regla |
| --- | --- |
| Rango | Precio inferior y superior. Fuera del rango no abre más posiciones. En USDⓈ-M se puede modificar rango y cantidad de grillas con el grid corriendo |
| Cantidad de grillas | Mínimo 2, máximo 1.000 en USDⓈ-M. Arriba de 169 entra el "Dynamic Order Mechanism" (sin trailing, sin agregar inversión ni modificar parámetros). Irrelevante con este capital |
| Aritmética / geométrica | Aritmética: paso fijo `(sup - inf) / N`. Geométrica: razón fija `(sup/inf)^(1/N)`. No se puede cambiar después de crear |
| Apalancamiento | Se elige al crear (el límite depende del par) |
| Precio de disparo | Opcional; arranca el grid cuando el precio sube o baja hasta ese valor. Tipo: último precio o precio marca. Editable después |
| Stop loss / take profit | Por precio, por PNL o por ROI%. En neutral las etiquetas son "Stop top price" y "Stop bottom price" |
| Cerrar posiciones | Opción "cerrar posiciones ante fallo de orden o disparo de riesgo": cierra a mercado al parar por riesgo o falta de margen. Si está apagada, hay que cerrar a mano. La fuente la vincula a fallo de orden o disparo de riesgo, no explícitamente al stop de precio del usuario: hay que confirmarlo en la app |
| Modo de margen | Aislado o cruzado (cruzado: un grid por símbolo) |
| Abrir posición al crear | Solo para long/short sin trailing; no aplica a neutral |

Para el bloque "Configurar en Binance" de una señal neutral: par, rango inferior y superior, N, modo (aritmética recomendada por simplicidad; es decisión nuestra), apalancamiento, margen aislado, inversión, stop bottom y stop top (por precio), y "cerrar posiciones al detener" encendido (a confirmar en la app que cubra el stop de precio, ver arriba).

### 3. Modo neutral (confianza: alta en mecánica, baja en comisiones del bot) [1]

- **No abre posición inicial.** Se forma cuando el precio cruza el nivel de grilla más cercano. Ejemplo oficial: rango 20.000 a 45.000 con 5 grillas, órdenes iniciales de venta en 45.000 y 40.000 y de compra en 30.000, 25.000 y 20.000.
- **Fuera del rango:** deja de abrir posiciones en el borde. Lo que ya está abierto sigue abierto hasta que corte el stop o se cierre a mano (**inferencia**: la fuente no lo dice con esas palabras).
- **Ganancia por grilla (neta de comisión, aritmética):** `profit_per_grid_higher = (1-c) * d / grid_lower_limit - 2c`, con `c` = tasa maker actual y `d` = paso del grid. Ejemplo oficial: rango 1.000 a 2.000, 10 grillas, c = 0,1% da ~9,79% por grilla. Binance advierte que si la ganancia por grilla es menor que la comisión maker, el grid puede no cubrir las comisiones. Esto respalda el filtro "> 2x comisión" de `strategy.md`.
- **Comisiones:** se usa la tasa maker actual del usuario; las comisiones en BNB se convierten a margen a la cotización del momento [1]. El descuento general de 10% por pagar con BNB en USDⓈ-M es oficial [3], y **está confirmado que Futures Grid lo recibe** [8] (el verificador lo comprobó; también aplica a Futures DCA). Para recibir el descuento hay que tener BNB en la billetera de Futuros; sin saldo, cobra en USDT.
- Tarifas base de referencia (fuente de terceros, puede estar vieja): 0,02% maker y 0,05% taker [4].

### 4. Limitaciones y riesgo (confianza: alta) [1]

- **Máximo de bots USDⓈ-M:** 99 grids por cuenta (50 cruzados en símbolos distintos + 49 aislados). Sin problema: el proyecto usa uno a la vez.
- **Pares:** los perpetuos USDⓈ-M con estado TRADING; la función de parámetros AI no está disponible en pares con poco historial.
- **Stop fuera del rango:** el `stop_upper` debe ser mayor que el último precio (o marca) y que el precio de disparo; el `stop_lower`, menor. No dice que deba estar fuera del rango ni lo prohíbe; con trailing, un stop dentro de los límites puede cortar el grid antes. Un stop 1 ATR fuera de cada extremo (diseño de `strategy.md`) es compatible con esas reglas.
- **Liquidación:** "todo el margen podría liquidarse con un movimiento extremo". El grid expira si el Bots Risk Ratio baja de 1,0, si el notional de la posición supera el máximo del escalón de apalancamiento, o si bajan el apalancamiento máximo del par. Hay "Auto-add Margin" (se activa con ratio de margen >= 0,8 y apunta a 0,6, con espera de 10 s). Desde 2026-06-04 el precio de liquidación estimado supone que se llenan todas las órdenes pendientes. Binance avisa en otro artículo que un stop cerca del precio de liquidación puede no ejecutarse, porque la liquidación ocurre antes [5].
- **Trailing up/down** existe en USDⓈ-M (stop bottom/top se desplazan con el rango) [6]; no hace falta para las señales actuales.

## No se pudo confirmar

- Número exacto de `adjust_coef` vigente y el mínimo real que muestra la app para cada par: depende de la UI; el CEO debe mirar el aviso antes de confirmar.
- Si `sum(price)` incluye N o N+1 niveles en neutral (afecta ~10-15% a pocas grillas).
- Tasa maker específica del bot grid (el descuento BNB del 10% está confirmado en [8]).
- Si el stop puede quedar dentro del rango en un grid neutral sin trailing.
- Si la opción "cerrar posiciones ante fallo de orden o disparo de riesgo" también cubre el stop de precio del usuario (confirmar en la app).
- Contradicción de datos: `docs/binance.md` dice BTCUSDT `minNotional` 100; la lectura de hoy da 50 (confirmado por el verificador con la respuesta completa de `exchangeInfo`). No cambia la conclusión (sigue sin servir), pero conviene corregir el doc.
- El ticket TB-3 pide también long/short y su comportamiento fuera de rango; este informe cubre solo el neutral, como indicó el encargo. Long/short: fórmula en [1]; su stop cierra toda la posición al cruzar el rango [7].

## Fuentes

1. [What is Futures Grid Trading?](https://www.binance.com/en/support/faq/f4c453bab89648beb722aa26634120c3) — Binance Support, publicada 2020-12-23, actualizada 2026-11-23, consultada 2026-12-08.
2. [exchangeInfo USDⓈ-M](https://fapi.binance.com/fapi/v1/exchangeInfo) — API pública de Binance, consultada 2026-12-08.
3. [What Fees are Generated in Binance Futures Trading?](https://www.binance.com/en/support/faq/detail/98488a516eb84e3eb34605683dffd554) — Binance Support (descuento 10% BNB, vía búsqueda), consultada 2026-12-08.
4. [Binance Futures fees](https://www.finder.com/cryptocurrency/trading/binance-futures-fees) — Finder, tercero, sin fecha verificada.
5. Artículo de Binance sobre stop orders y precio de liquidación (citado en resultados de búsqueda; no se abrió la página).
6. [Trailing Up/Down en USDⓈ-M Futures Grid](https://www.binance.com/en/support/faq/7a7bb22420404385991dee3a0930207d) — Binance Support, consultada 2026-12-08 (solo resumen de búsqueda).
7. [What is Long/Short Grid Trading?](https://www.binance.com/en-IN/support/faq/904e47602a3941b99e960a31e152a986) — Binance Support (solo resumen de búsqueda).
8. [Futures Grid: comisiones y descuento BNB](https://www.binance.com/en-AE/support/faq/408ab63b852e47748a9554501669bce5) — Binance Support, consultada 2026-12-08 (confirmado por el verificador).

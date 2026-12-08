# Mínimos de orden, comisiones y funding en Binance Futures USDⓈ-M (capital de 20 a 50 USDT)

- **Fecha:** 2026-12-08 (datos de la API tomados ~17:04 UTC)
- **Pedido por:** TB-2
- **Profundidad:** normal

## Respuesta corta

- Hoy **BTCUSDT pide 50 USDT** (no 100 como dice `docs/binance.md`), ETHUSDT, LINKUSDT y BCHUSDT piden 20 USDT. Los otros **516 de 522** perpetuos USDT en estado TRADING piden **5 USDT**. Hay de sobra donde elegir: SOL, XRP, BNB, DOGE, ADA, SUI, AAVE, NEAR, etc.
- Comisión base (usuario regular / VIP 0): **maker 0,02% / taker 0,05%**; pagando con BNB **-10%** (0,018% / 0,045%). Futures Grid y Futures DCA siguen las comisiones de futuros más el funding, con el mismo 10% de descuento con BNB (hay que tener BNB en la cuenta de Futuros, ver abajo).
- Funding: por defecto cada 8 h, pero **414 de 522 pares ya liquidan cada 4 h y 4 cada 1 h**; solo 104 son de 8 h (conteo filtrado a los 522 perpetuos USDT en TRADING; `fundingInfo` crudo devuelve 842 filas). Los más líquidos de la lista (SOL, XRP, BNB, DOGE, ADA) son de 8 h.
- Costo de ida y vuelta, 1 día, **sobre el notional de 20 USDT (no sobre el capital)**: taker 0,10% del notional; maker 0,04%; el funding típico suma 0,015% a 0,03%. Total taker + funding base: **0,13% del notional** (0,026 USDT). Sobre el capital se multiplica por el apalancamiento: con 20 USDT de capital a 3x (notional 60) el costo es **~0,39% del capital** (taker + funding base) y **~0,21%** (maker + funding base); con 50 USDT a 3x (notional 150), los mismos porcentajes (0,195 y 0,105 USDT). Sin slippage.
- Para la regla de rechazo (comisiones + funding <= 20% de la ganancia esperada): con 20 USDT de notional hacen falta ganancias esperadas >= ~0,13 USDT (0,65% del notional) si se opera taker, ~0,07 USDT (0,35%) si maker.

## Hallazgos

### 1. Filtros por par (confianza: alta, API pública de Binance, 2026-12-08)

Distribución de `MIN_NOTIONAL` entre perpetuos USDT en TRADING (522): 5 USDT = 516 pares, 20 USDT = 5, 50 USDT = 1 (BTCUSDT). Los 20 USDT son ETHUSDT, LINKUSDT, BCHUSDT y otros dos que no están en el top 30 por volumen.

**Top 20 por volumen 24h (quoteVolume en USDT) entre los de minNotional <= 5 USDT.** Funding actual = `lastFundingRate` de `/fapi/v1/premiumIndex` (por intervalo, no diario). Intervalo = `fundingIntervalHours` de `/fapi/v1/fundingInfo`.

| # | Par | minNotional | tickSize | stepSize | Vol 24h | Intervalo | Funding actual |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | SOLUSDT | 5 | 0.01 | 0.01 | 1454 M | 8 h | +0,00476% |
| 2 | ZETAUSDT | 5 | 0.000010 | 1 | 1265 M | 4 h | -0,61573% |
| 3 | ZECUSDT | 5 | 0.01 | 0.001 | 1257 M | 8 h | +0,00425% |
| 4 | HYPEUSDT | 5 | 0.001 | 0.01 | 497 M | 4 h | +0,00366% |
| 5 | XRPUSDT | 5 | 0.0001 | 0.1 | 492 M | 8 h | -0,00397% |
| 6 | STRKUSDT | 5 | 0.00001 | 0.1 | 353 M | 4 h | -0,01591% |
| 7 | EDENUSDT | 5 | 0.00001 | 1 | 346 M | 4 h | -0,00017% |
| 8 | NEARUSDT | 5 | 0.001 | 1 | 329 M | 8 h | +0,01000% |
| 9 | POWERUSDT | 5 | 0.00001 | 1 | 279 M | 4 h | +0,04436% |
| 10 | BNBUSDT | 5 | 0.01 | 0.01 | 249 M | 8 h | 0,00000% |
| 11 | BLESSUSDT | 5 | 0.000001 | 1 | 249 M | 4 h | +0,00500% |
| 12 | 1000PEPEUSDT | 5 | 0.0000001 | 1 | 199 M | 8 h | +0,01000% |
| 13 | DOGEUSDT | 5 | 0.00001 | 1 | 193 M | 8 h | +0,00491% |
| 14 | ENAUSDT | 5 | 0.00001 | 1 | 176 M | 4 h | +0,00018% |
| 15 | BBUSDT | 5 | 0.000001 | 1 | 121 M | 4 h | +0,00098% |
| 16 | BTWUSDT | 5 | 0.0001 | 1 | 120 M | 4 h | -0,10181% |
| 17 | RIVERUSDT | 5 | 0.0001 | 0.1 | 117 M | 4 h | -0,01701% |
| 18 | INITUSDT | 5 | 0.00001 | 1 | 108 M | 4 h | +0,00340% |
| 19 | EVAAUSDT | 5 | 0.0001 | 0.1 | 101 M | 4 h | +0,02925% |
| 20 | SUIUSDT | 5 | 0.0001 | 0.1 | 98 M | 8 h | +0,00173% |

Vol 24h en millones (M) de USDT.

Otros grandes conocidos con minNotional 5: AAVEUSDT (85 M, 8 h), ADAUSDT (75 M, 8 h), ALGOUSDT (76 M, 8 h), TRUMPUSDT (4 h). Fuera por minNotional: BTCUSDT (50), ETHUSDT, LINKUSDT, BCHUSDT (20).

Observaciones:
- Los pares con volumen alto pero poco conocidos (ZETA, EDEN, POWER, BLESS, BTW, EVAA, etc.) tienen funding de 4 h y algunos con tasas extremas (ZETA -0,62% por intervalo, BTW -0,10%): son señal de pares raros o de baja capitalización. **Inferencia mía:** para TB-4 conviene filtrar también por intervalo de funding y por |funding| actual, no solo por volumen.
- `stepSize` 1 con precio bajo (DOGE, ADA, PEPE) o 0.01 con precio alto (SOL): cantidad mínima por orden = max(minQty, minNotional/precio redondeado al step). A 5 USDT, SOL permite ~0,09 SOL, XRP ~6,4, DOGE ~104: todo cabe en los filtros.
- Los límites de funding (`adjustedFundingRateCap/Floor`) son ±0,375% para SOL, XRP, BNB, ADA; ±0,4875% DOGE; ±0,75% SUI y AAVE; ±2% para el resto de los de la tabla.
- Los precios del día (p. ej. BTC 46.325, SOL 59,02) son los que devolvió la API en la consulta.

Dato que contradice `docs/binance.md`: ahí se dice "BTCUSDT pasó a 100 USDT". La API hoy devuelve `MIN_NOTIONAL` = 50 para BTCUSDT. Puede haber cambiado (el propio doc dice que los mínimos cambian), pero conviene actualizarlo.

### 2. Comisiones (confianza: media-alta)

| Concepto | Valor | Fuente |
| --- | --- | --- |
| Maker / taker base, USDⓈ-M | 0,02% / 0,05% (usuario regular) | [1] (ejemplo con "usuario regular"; la tabla viva es la página [2], que exige renderizar JS y no se pudo leer) |
| Con BNB | -10% sobre la comisión estándar: 0,018% / 0,045% | [1], [3] |
| Futures Grid / DCA | "Futures Grid follows the Futures market trading fees and funding fees"; 10% de descuento con BNB para "Futures bots (USDⓈ-M Futures Grid and Futures DCA)" | [4] |

Detalles del bot [4]: la comisión se cobra primero en la Trading Bots Account y el reembolso se acredita en la cuenta de Futuros USDⓈ-M; **sin saldo suficiente de BNB en la cuenta de Futuros USDⓈ-M no se recibe el reembolso**.

**Confirmado por el verificador:** el 10% de descuento con BNB para Futures Grid y Futures DCA figura en https://www.binance.com/en-AE/support/faq/408ab63b852e47748a9554501669bce5, y la FAQ 360033544231 [1] confirma que sin BNB suficiente la comisión se cobra en USDT, sin descuento. No encontré una tabla de comisiones separada para DCA: la página no la menciona (confirmado el descuento, no un esquema distinto).

Corroboración independiente: el blog oficial de Binance (2025-04-09) da taker desde 0,045% y maker desde 0,018% en USDⓈ-M, coherente con base 0,05/0,02 menos 10% [3].

`GET /fapi/v1/commissionRate` pide API key (devolvió error -2014 sin key), así que no hay forma pública de verlo por API. Si el CEO tiene un nivel o promoción distinta, solo lo muestra su cuenta.

### 3. Funding (confianza: alta para mecánica y datos de API; media para fórmula)

- **Cálculo del cobro:** `Funding = valor nominal de la posición (precio de marca x cantidad) x tasa de funding`. Con tasa positiva pagan los largos a los cortos; con negativa, al revés. Binance no cobra comisión sobre el funding. Solo se paga o cobra si la posición está abierta en el momento de la liquidación [5].
- **Horarios por defecto:** 00:00, 08:00 y 16:00 UTC (8 h) [5].
- **Fórmula de la tasa (desde 2025-09-18 08:01 UTC):** F = [prima media P + clamp(interés - P, ±0,05%)] / (8/N), con N = horas del intervalo; interés base 0,03% diario (0,01% por 8 h), 0 para BNBUSDT y ETHBTC [6].
- **Intervalos distintos:** desde 2025-05-02, si una liquidación toca el tope o piso, el par pasa a cada 1 h; desde 2026-01-02 un par de 1 h vuelve a 4 h tras 16 ciclos con |tasa| <= 0,025% [5]. `GET /fapi/v1/fundingInfo` (2026-12-08): 104 pares cada 8 h, 414 cada 4 h, 4 cada 1 h (conteo filtrado a los 522 perpetuos USDT en TRADING; `fundingInfo` crudo devuelve 842 filas; un perpetuo USDT en 1 h en el top 100: MEMEUSDT). El intervalo cambia con el tiempo: el bot debe leer `fundingInfo` cada día, junto con `exchangeInfo`.
- **Funding de los candidatos hoy:** en la tabla de arriba. Para SOL, XRP, BNB, DOGE, ADA, SUI el valor está entre -0,004% y +0,010% por 8 h (el piso/techo de la fórmula es +-0,01% con premium cero, es decir 0,03% por día). Es dato de un solo instante; sirve para el orden de magnitud, no como promedio.
- Muestra del histórico de SOLUSDT (`/fapi/v1/fundingRate`, 3 liquidaciones consecutivas): +0,00197%, -0,00880%, +0,00482% por 8 h.

### 4. Costo de ida y vuelta (cálculo mío, hipótesis explícitas)

Hipótesis: entrada y salida con la misma comisión; posición 1 día. Todo en USDT. **No incluye slippage ni spread.** La primera tabla usa un notional de 20 USDT y sus porcentajes son **sobre el notional, no sobre el capital** (con 3x, 20 USDT de notional son ~6,67 USDT de capital). La segunda tabla da la equivalencia sobre el capital con 3x.

**Tabla A: notional 20 USDT (porcentajes sobre el notional)**

| Costo | USDT | % del notional (20 USDT) |
| --- | --- | --- |
| Taker ida y vuelta (2 x 0,05% x 20) | 0,0200 | 0,100% |
| Taker con BNB (2 x 0,045%) | 0,0180 | 0,090% |
| Maker ida y vuelta (2 x 0,02%) | 0,0080 | 0,040% |
| Maker con BNB (2 x 0,018%) | 0,0072 | 0,036% |
| Funding 1 día, tasa base 0,01% x 3 (8 h) | 0,0060 | 0,030% |
| Funding 1 día, tasa típica de hoy ~0,005% x 3 | 0,0030 | 0,015% |
| Funding 1 día, 4 h a 0,01% x 6 | 0,0120 | 0,060% |
| Funding estrés: 4 h a 0,05% x 6 | 0,0600 | 0,300% |
| **Total taker + funding base** | 0,0260 | **0,130%** |
| **Total maker + funding base** | 0,0140 | **0,070%** |

**Tabla B: porcentajes sobre el capital, con 3x (misma aritmética)**

| Costo | Capital 20 USDT (notional 60): USDT | % del capital | Capital 50 USDT (notional 150): USDT | % del capital |
| --- | --- | --- | --- | --- |
| Taker ida y vuelta (2 x 0,05%) | 0,0600 | 0,300% | 0,1500 | 0,300% |
| Taker con BNB (2 x 0,045%) | 0,0540 | 0,270% | 0,1350 | 0,270% |
| Maker ida y vuelta (2 x 0,02%) | 0,0240 | 0,120% | 0,0600 | 0,120% |
| Maker con BNB (2 x 0,018%) | 0,0216 | 0,108% | 0,0540 | 0,108% |
| Funding 1 día, tasa base 0,01% x 3 (8 h) | 0,0180 | 0,090% | 0,0450 | 0,090% |
| Funding 1 día, tasa típica ~0,005% x 3 | 0,0090 | 0,045% | 0,0225 | 0,045% |
| Funding 1 día, 4 h a 0,01% x 6 | 0,0360 | 0,180% | 0,0900 | 0,180% |
| Funding estrés: 4 h a 0,05% x 6 | 0,1800 | 0,900% | 0,4500 | 0,900% |
| **Total taker + funding base** | 0,0780 | **0,390%** | 0,1950 | **0,390%** |
| **Total maker + funding base** | 0,0420 | **0,210%** | 0,1050 | **0,210%** |

Lectura: el costo de una operación sostenida un día es chico frente al capital (~0,2% a 0,4% con 3x), y el funding normal pesa menos que las comisiones. Lo que sí dispara el costo son los pares de 4 h/1 h con tasas extremas y el apalancamiento (el funding se paga sobre el notional completo). En un grid el costo se multiplica por cada ciclo de compra/venta: con órdenes de 5 USDT mínimo, 60 USDT de notional (20 x 3x) permitirían hasta ~12 órdenes, y cada ciclo completo (compra + venta) paga comisión ida y vuelta. **Inferencia mía:** la ganancia por celda del grid tiene que superar con holgura la comisión ida y vuelta (0,04% maker, 0,10% taker) para pasar el filtro del 20%: es decir, celdas de al menos ~0,2% (maker) a ~0,5% (taker) de ancho.

## No se pudo confirmar

- La tabla viva de comisiones VIP 0 (`binance.com/en/fee/futureFee`) no se pudo leer (se arma con JavaScript). Los 0,02%/0,05% salen de un ejemplo en la FAQ oficial (actualizada 2026-05-01) y se corroboran con el blog oficial (-10%). Confianza media-alta. Para certeza total, que el CEO mire su cuenta.
- Si Futures Grid/DCA permiten órdenes maker puro: el grid usa órdenes límite (maker) por naturaleza, pero no hay fuente oficial leída que lo afirme; el DCA puede entrar a mercado (taker). Hay que asumir taker en el peor caso.
- Si el `minNotional` de 5 USDT aplica a las órdenes internas de los bots Futures Grid (cada bot puede tener su propio mínimo de inversión en la app). No verificado.
- Por qué BTCUSDT figura en 50 y no 100 (¿cambio reciente?): `docs/binance.md` debería corregirse.

## Fuentes

1. [Binance Futures Fee Structure & Fee Calculations](https://www.binance.com/support/faq/360033544231) — Binance, FAQ, actualizada 2026-05-01, consultada 2026-12-08.
2. [Binance Futures Fee Rate (tabla viva)](https://www.binance.com/en/fee/futureFee) — Binance; sin datos legibles, consultada 2026-12-08.
3. [Binance crypto futures trading fees: maker vs taker](https://www.binance.com/en-NG/blog/futures/binance-crypto-futures-trading-fees-maker-vs-taker-costs--and-how-to-minimize-them-421499824684902239) — blog de Binance, 2025-04-09, consultada 2026-12-08.
4. [FAQ de Futures Grid (comisiones y descuento BNB)](https://www.binance.com/en-AE/support/faq/408ab63b852e47748a9554501669bce5) — Binance, consultada 2026-12-08.
5. [Introduction to Binance Futures Funding Rates](https://www.binance.com/en/support/faq/360033525031) — Binance, consultada 2026-12-08.
6. [Important Updates on Funding Rate Formula and Mark Price Calculation (2025-09-18)](https://www.binance.com/en-AE/support/announcement/detail/c00588a7e8504b3eb28d02a2da00530b) — Binance, consultada 2026-12-08 (vía resumen de búsqueda).
7. API pública `https://fapi.binance.com/fapi/v1/exchangeInfo`, `/ticker/24hr`, `/premiumIndex`, `/fundingInfo`, `/fundingRate?symbol=SOLUSDT` — Binance, consultadas 2026-12-08 ~17:04 UTC.

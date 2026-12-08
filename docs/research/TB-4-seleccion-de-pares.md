# ¿Qué 3 a 6 pares perpetuos USDT conviene analizar con 20 a 50 USDT?

- **Fecha:** 2026-12-08 (todos los datos de mercado son de ese día, ~17:00 UTC)
- **Pedido por:** TB-4
- **Profundidad:** normal

## Respuesta corta

Lista recomendada para `src/config/`: **SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT, AAVEUSDT**. Reserva si se quiere ampliar: DOGEUSDT, SUIUSDT. En observación (sin backtest largo posible): HYPEUSDT.
Los 5 tienen `minNotional` = 5 USDT, volumen 24h ≥ 85 M USDT, spread ≤ 3,5 pb, funding sin extremos en los últimos ~5 meses, y ATR 4h de 1,3% a 3,0% (alcanza para grillas de 1,5-2% de paso, muy por encima de 2x la comisión). Ojo: BTCUSDT (50 USDT) y ETHUSDT/LINKUSDT/LTCUSDT/BCHUSDT/ETCUSDT (20 USDT) quedan fuera por `minNotional` (consistente con `docs/binance.md`).
La diversificación es limitada: en cripto casi todo se mueve junto (correlación diaria 0,5 a 0,85 entre los elegidos). Se eligió para que no haya pares casi gemelos (p. ej. DOGE con XRP/ADA: 0,85-0,87).

## Hallazgos

**Método.** `exchangeInfo`, `ticker/24hr`, `premiumIndex`, `fundingInfo`, `bookTicker`, `fundingRate` y `klines` 4h (2 años) de `fapi.binance.com`, calculados con un script local descartable. Confianza **alta** en los números (fuente primaria), **media** en su estabilidad (son una foto de un día).

1. **minNotional.** De 522 perpetuos USDT en TRADING, 516 tienen `MIN_NOTIONAL` ≤ 5. Los 6 que no: BTC (50), ETH, LINK, BCH, LTC, ETC (20). Los mayores con exactamente 5: SOL, XRP, BNB, DOGE, NEAR, SUI, AAVE, ZEC, HYPE, ENA, 1000PEPE. El mínimo cambia con el tiempo: el config debe leerlo de `exchangeInfo` a diario, no fijarlo.
2. **Liquidez.** Volumen 24h (hoy): SOL 1.454 M, ZEC 1.257 M, XRP 492 M, BNB 249 M, DOGE 193 M, NEAR 329 M, SUI 98 M, AAVE 85 M, ADA 75 M. Spreads (bookTicker, un instante): 0,14 a 3,4 pb en los elegidos; ADA 7,8 pb (peor). Slippage real con 20-50 USDT es despreciable en todos; no se midió profundidad del libro.
3. **Volatilidad (4h, últimos 2 años).** ATR(14) 4h mediano en % del precio y rango diario mediano: SOL 2,19 / 4,5; XRP 1,98 / 4,2; BNB 1,34 / 3,1; NEAR 3,00 / 6,8; AAVE 2,73 / 5,9; DOGE 2,32 / 4,7; SUI 2,82 / 6,0. Referencia: BTC 1,21 / 3,0. Con 3 a 5 grillas sobre un rango de 30-50 velas 4h (típicamente 6-12%), el paso es de ~1,5-3%, contra una comisión de ida y vuelta de unas décimas de punto (cifras exactas: TB-2). Mechas: la vela 4h más grande en 6 meses fue 18-28% (NEAR 28%); ZEC llegó a 54%, por eso no entra.
4. **Funding.** Últimos 500 pagos (~167 días con ciclo de 8h): ningún elegido llegó a |0,05%|; solo 1000PEPE (4,4%) y TRX (3,8%) lo hicieron, y ninguno de los 5 superó 0,03% más del 0,2% de las veces. Ciclo de 8h en los 5 (ENA y HYPE: 4h, vía `fundingInfo`). Limitación: la API devuelve solo ese tramo reciente; no cubre los 2 años.
5. **Bots Grid/DCA.** **No se pudo confirmar par por par**: Binance no publica la lista; la ayuda oficial confirma que Grid y bots estratégicos corren sobre perpetuos USDⓈ-M, con un solo bot por símbolo [4][5]. Límite de grids por cuenta: el informe TB-3 (misma FAQ oficial f4c453bab89648beb722aa26634120c3) da **99 en USDⓈ-M (50 cruzados + 49 aislados)**; una versión previa de este informe decía 54 y no se pudo respaldar con esa FAQ, así que se usa 99. Sin impacto: el proyecto usa un grid a la vez. Los 5 elegidos son de los mayores y es muy probable que estén, pero hay que mirar el selector de símbolos en la app antes de operar.
6. **Antigüedad.** Alta del contrato: SOL 2020-09, XRP 2020-01, BNB 2020-02, NEAR 2020-10, AAVE 2020-10, DOGE 2020-07: sobra para 1-2 años de backtest. SUI 2023-05, ENA 2024-04, HYPE 2025-05 (solo ~6 meses: no sirve para el backtest de TB-16). El campo `onboardDate` es de `exchangeInfo`.
7. **Correlación** (retornos diarios, últimos 365 días): SOL-XRP 0,83; SOL-BNB 0,83; XRP-BNB 0,78; NEAR con SOL/XRP/BNB 0,54-0,64; AAVE con SOL/XRP/BNB 0,65-0,73. Todos con BTC 0,52-0,87. DOGE-XRP 0,85, DOGE-ADA 0,87, SUI-SOL 0,82: por eso DOGE/SUI/ADA quedan de reserva. Dado el "un solo bot abierto a la vez" de `docs/strategy.md`, la correlación pesa menos para el riesgo que para tener señales distintas a lo largo del tiempo.

## Comparación

| Par | minNotional | Vol 24h (M USDT) | Spread (pb) | ATR 4h % | Rango diario % | Mecha 4h máx % | \|fund\| ≥ 0,05% | Ciclo fund. | Desde | Corr. media con los otros 4 elegidos | Veredicto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| SOLUSDT | 5 | 1.454 | 1,7 | 2,19 | 4,5 | 18,7 | 0 % | 8h | 2020-09 | 0,75 | **Elegido** |
| XRPUSDT | 5 | 492 | 1,3 | 1,98 | 4,2 | 20,3 | 0 % | 8h | 2020-01 | 0,73 | **Elegido** |
| BNBUSDT | 5 | 249 | 0,2 | 1,34 | 3,1 | 19,8 | 0 % | 8h | 2020-02 | 0,70 | **Elegido** (el más calmo; grilla de paso más chico) |
| NEARUSDT | 5 | 329 | 3,4 | 3,00 | 6,8 | 28,1 | 0 % | 8h | 2020-10 | 0,58 | **Elegido** (menos correlado, más volátil) |
| AAVEUSDT | 5 | 85 | 1,1 | 2,73 | 5,9 | 20,7 | 0 % | 8h | 2020-10 | 0,70 | **Elegido** (el de menos volumen del grupo) |
| DOGEUSDT | 5 | 193 | 2,1 | 2,32 | 4,7 | 23,7 | 0 % | 8h | 2020-07 | 0,76 | Reserva (gemelo de XRP/ADA) |
| SUIUSDT | 5 | 98 | 1,7 | 2,82 | 6,0 | 22,1 | 0 % | 8h | 2023-05 | 0,76 | Reserva |
| HYPEUSDT | 5 | 497 | 0,2 | 2,85 | 6,1 | 15,7 | 0 % | 4h | 2025-05 | 0,47 | Observación: poca historia |

## Descartados

- **BTCUSDT, ETHUSDT, LINKUSDT, BCHUSDT, LTCUSDT, ETCUSDT:** `minNotional` 50 o 20 USDT.
- **ZECUSDT:** volumen alto (1.257 M) pero rango diario mediano 8,6% y una vela 4h de 54%: el stop salta seguido.
- **ZETAUSDT, EDEN, POWER, BLESS, BTW, FIGHT, STRK, INIT, RIVER, EVAA, PIEVERSE:** entre los de mayor volumen de hoy pero rango 24h de 15-78% y/o funding extremo hoy (ZETA -0,62%, BTW -0,10%); son pumps o altas recientes (varias de 2025-2026), sin historia útil.
- **1000PEPEUSDT:** funding ≥ 0,05% en 4,4% de los pagos y rango diario 6,5% con p95 16%; la estrategia lo rechazaría a menudo.
- **ADAUSDT:** spread 7,8 pb (el peor), tick 0,0001 (7,8 pb del precio: pasos de precio gruesos para una grilla chica); volumen 75 M.
- **TRXUSDT:** volatilidad baja (ATR 0,83%, rango diario 1,5%) y funding ≥ 0,05% en 3,8%; la grilla no pagaría la comisión.
- **ENAUSDT:** ATR 4h ~3,7% y ciclo de funding de 4h.
- **ALGOUSDT:** funding: 6 de los últimos 500 pagos con |funding| ≥ 0,05% (máximo 0,081%).
- **BBUSDT:** volatilidad (ATR 4h ~3,8%) y volumen menor que la mayoría de los elegidos (121 M hoy, frente a SOL, XRP, NEAR y BNB).
- **AVAXUSDT:** volumen 101 M y correlación 0,77 con SOL; no aporta sobre los elegidos.

## No se pudo confirmar

- Disponibilidad de cada par en Futures Grid y Futures DCA (sin lista oficial; confirmar en la app).
- Funding de los 2 años completos (la API da ~167 días).
- Slippage real y profundidad del libro (solo spread de un instante).
- Comisiones y detalle del filtro de rentabilidad: son de TB-2/TB-3.
- La lista debe revisarse una vez al mes (criterio de aceptación del ticket): un script de lectura puede repetir los cálculos de este informe.

## Fuentes

1. [GET /fapi/v1/exchangeInfo](https://fapi.binance.com/fapi/v1/exchangeInfo) — Binance, consultada 2026-12-08.
2. [GET /fapi/v1/ticker/24hr](https://fapi.binance.com/fapi/v1/ticker/24hr), [/premiumIndex](https://fapi.binance.com/fapi/v1/premiumIndex), [/fundingInfo](https://fapi.binance.com/fapi/v1/fundingInfo), [/fundingRate](https://fapi.binance.com/fapi/v1/fundingRate), [/ticker/bookTicker](https://fapi.binance.com/fapi/v1/ticker/bookTicker) — Binance, 2026-12-08.
3. [GET /fapi/v1/klines](https://fapi.binance.com/fapi/v1/klines) (4h, 2024-12-08 a 2026-12-08) — Binance, 2026-12-08.
4. [What is Futures Grid Trading](https://www.binance.com/en/support/faq/what-is-futures-grid-trading-f4c453bab89648beb722aa26634120c3?hl=en) — Binance Support, consultada 2026-12-08 (vía resumen de búsqueda).
5. [Aviso de ajuste de contrato SNXXUSDT](https://www.binance.com/en/support/announcement/detail/5f2cc058fe394433a86dc8fd57dcafd9) — Binance, 2026-12-08 (menciona bots Grid, DCA y Snowball sobre perpetuos).

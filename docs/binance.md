# Conexión con Binance (USDⓈ-M Futures)

Documentación oficial: https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info

## Qué se usa

- **SDK:** `@binance/derivatives-trading-usds-futures` (oficial, con tipos de TypeScript; pide Node ≥ 22.12). Solo se usa dentro de `src/exchange/`.
- **Sin API key** para todo lo de mercado. Si más adelante se lee la cuenta (saldo, posiciones), la key se crea **solo de lectura**: sin permisos de trading, de futuros ni de retiro, y con IP restringida a la del VPS.

## Al arrancar (REST, `https://fapi.binance.com`)

1. `GET /fapi/v1/exchangeInfo`: filtros de cada par (`tickSize`, `stepSize`, `minNotional`). Se vuelve a pedir una vez al día: los mínimos cambian (por ejemplo, BTCUSDT está hoy en 50 USDT y ETHUSDT en 20 USDT, que con este capital no sirven).
2. `GET /fapi/v1/klines`: pedir al arrancar las velas necesarias para los indicadores; para el backtest, completar la caché local (hasta 1500 por pedido, paginando por `startTime`).
3. `GET /fapi/v1/premiumIndex`: funding actual de cada par.

Respetar los límites de peso de la API (cabecera `X-MBX-USED-WEIGHT-1m`); ante un 429, esperar lo que diga `Retry-After`.

## En vivo (websocket)

Desde marzo de 2026 las URLs de futuros USDⓈ-M están separadas por tipo de dato. Las viejas (`wss://fstream.binance.com/stream?...`) **ya no funcionan**.

| Ruta | Para qué |
| --- | --- |
| `wss://fstream.binance.com/market/...` | Velas, precio marca, trades agregados (lo que usa el bot) |
| `wss://fstream.binance.com/public/...` | Datos de alta frecuencia, como el libro de órdenes (`@depth`) |
| `wss://fstream.binance.com/private/ws/<listenKey>` | Datos de la cuenta (solo si se usa una key de lectura) |

Un solo stream combinado con todos los pares y temporalidades:

```
wss://fstream.binance.com/market/stream?streams=solusdt@kline_1h/solusdt@kline_4h/solusdt@markPrice
```

- Procesar solo velas cerradas (`k.x === true`).
- Binance corta cada conexión a las 24 horas: reconectar con backoff exponencial (1s, 2s, 4s… hasta 60s).
- Al reconectar, rellenar el hueco con `GET /fapi/v1/klines` antes de seguir.
- Si no llega ningún mensaje en 2 minutos, dar la conexión por muerta y reconectar.
- Avisar por Telegram si los datos llevan más de 5 minutos sin llegar.

## Bots de Binance (Futures Grid y Futures DCA)

- No se encontró una API pública de Binance para crearlos ni leerlos (Bybit y OKX sí la tienen). El bot solo recomienda los parámetros; el CEO los crea desde la app.
- Los bots usan una cuenta propia (Trading Bots Account), separada de Spot y Futures.
- Pagando comisiones con BNB hay un 10% de descuento en Futures Grid y Futures DCA. Solo aplica si hay saldo de BNB en la cuenta de Futuros USDⓈ-M; sin BNB se cobra en USDT, sin descuento.
- El Take Profit del Futures DCA es un % sobre el precio promedio de entrada.

Revisar el changelog de la API (https://developers.binance.com/docs/derivatives/change-log) antes de tocar `src/exchange/`.

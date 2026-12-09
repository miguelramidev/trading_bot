# Binance: bans, reloj y cortes cortos

- **Fecha:** 2026-12-09
- **Ticket:** TB-5
- **Rama:** task/TB-6-descargar-y-guardar-en-cache-local

El SDK oficial (39.x) no expone Retry-After en 429/418: lanza RateLimitBanError sin cabeceras. El plazo se saca del mensaje "banned until <ms>"; si falta o ya pasó, se espera rateLimitFallbackMs (60 s). Nunca reintentar sin espera.
Ante un ban el proceso no se cierra nunca (decisión del CEO): si saliera con exit 1, Docker lo reiniciaría contra el ban y Binance lo alarga.
El reloj se mide con un pedido directo a /fapi/v1/time (fuera del gate y de los reintentos) y se descartan mediciones con RTT > clockMaxRttMs; si nunca midió, getKlines descarta la fila más nueva. Por eso market_ready muestra 999 velas por serie.
La cabecera X-MBX-APIKEY vacía que manda el SDK no la rechaza Binance (probado 2026-12-09).
Un corte de wifi de menos de 2 min no se ve en el log: la conexión TCP sobrevive y no se pierde nada. Para probar la reconexión hay que cortar más de staleAfterMs (2 min).

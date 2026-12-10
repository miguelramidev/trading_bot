# Modo papel: reejecutar el motor del backtest y no evaluar cierres incompletos

- **Fecha:** 2026-12-10
- **Ticket:** TB-35
- **Rama:** task/TB-35-modo-papel-senales-del-dca-en-vivo

El papel no tiene lógica propia: en cada cierre de 1h vuelve a correr runBacktest (opciones live) desde el inicio de la corrida; "si hubiera tomado todas" es literalmente el backtest del período. Se descartó un plegado incremental por el riesgo de divergir (como pasó en TB-34).
Cuidado 1: nunca evaluar un cierre incompleto (faltan velas de 1h/4h/1d o la fila de funding). Si se evalúa y después llega lo que faltaba, el recálculo cambia la decisión con la misma clave y la señal buena se pierde. Si no llega en slowCloseBarrierMs se espera; cuando llega, las señales salen atrasadas.
Cuidado 2: los reintentos de funding van con limit ≤ 200 (FUNDING_RETRY_PAGE); con limit > 200 Binance baja el tope de fundingRate a 100 pedidos/5 min y banea todo el REST.
La unión operación-señal es por decidedAt, no por openedAt (la entrada puede abrirse una vela tarde). Riesgo aceptado: si un par deja de mandar velas, la corrida queda ciega hasta que vuelva; el aviso por Telegram va en TB-13.

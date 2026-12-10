# TB-30 y TB-31: velas de 1d directas, TP maker en operacion directa

- **Fecha:** 2026-12-10
- **Ticket:** TB-30
- **Rama:** task/TB-30-filtro-de-tendencia-diaria

TB-30: el filtro de tendencia usa las velas de 1d de Binance directo, no armadas desde 1h (dan los mismos números; el CEO las prefiere porque coinciden con el gráfico diario que mira para operar a mano). Calentamiento de 200 días (historyDays), no 50: el estado Donchian dura hasta la ruptura contraria. Un día faltante reinicia la lectura a "ninguna". El bot en vivo no se suscribe a 1d por defecto.
TB-31: en la operación directa el TP lleva comisión maker (es una límite real), a diferencia del DCA que supone taker; por eso una entrada límite al stop da R ≈ -0,986. La liquidación corta la pérdida en el margen, igual que el DCA.
Pendiente para TB-33: elegir una sola regla cuando la vela abre del otro lado del stop (hoy openDirect rechaza, pero una límite pendiente se llena y cierra en el acto), vencimiento configurable de la límite, y precalcular dailyTrendSeries por par (dailyTrendAt recalcula todo en cada llamada).

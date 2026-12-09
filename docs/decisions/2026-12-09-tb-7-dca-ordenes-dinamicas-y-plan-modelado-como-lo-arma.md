# DCA: órdenes dinámicas y plan modelado como lo arma Binance

- **Fecha:** 2026-12-09
- **Ticket:** TB-7
- **Rama:** task/TB-7-asesor-de-futures-dca-para-mercado

La cantidad de órdenes DCA es dinámica, de 2 a 5 (pedido del CEO): se elige la mayor que permitan el capital, el tope del 5% y los mínimos del par. La orden k va a k·ATR de la entrada.
Cuidado: Binance aplica el multiplicador 1,5 al margen en USDT, no a la cantidad; modelarlo sobre la cantidad subestimaba la pérdida en long (llegó a superar el 5%). El plan se arma desde los márgenes redondeados que se cargan y verifica pérdida y mínimos con lo que arma Binance.
Los % de desviación y de stop salen con 4 decimales de fracción (`fieldPctDecimals`), el stop hacia adentro, y todo se calcula desde esos valores. Pendiente confirmar en la app los decimales, el TP, el SL% desde la base, el mínimo por orden y el redondeo del stop.
Se descartó la salida dinámica (trailing SL): el bot no opera.

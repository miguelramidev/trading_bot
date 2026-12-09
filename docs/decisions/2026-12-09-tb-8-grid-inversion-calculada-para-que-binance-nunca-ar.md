# Grid: inversión calculada para que Binance nunca arme más que el plan

- **Fecha:** 2026-12-09
- **Ticket:** TB-8
- **Rama:** task/TB-8-asesor-de-futures-grid-neutral-para

El plan del Grid no usa el capital como inversión: calcula la inversión que hay que cargar en Binance a partir de la cantidad por orden segura. Con inversión = capital, Binance armaba órdenes más grandes y la pérdida real llegaba a ~9,6% (tope 5%).
La inversión se deduce con la suma más chica posible de niveles (los N de abajo, redondeados al tick) y coeficiente 1, porque TB-3 no confirmó si Binance suma N o N+1 niveles ni su coeficiente (0,8 según la FAQ). Así la app arma igual o menos que el plan con cualquier lectura. Por eso se borró `adjustCoef` de la config.
La separación mínima de 0,40% se mide contra el techo y después de redondear al tick. Pendiente: confirmar en la app la fórmula exacta de la cantidad por orden.

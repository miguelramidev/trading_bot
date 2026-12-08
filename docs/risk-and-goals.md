# Riesgo y escalera de metas

## Escalera de metas (TB-1)

El capital avanza por metas cortas. Cada una pide un +25%.

| Etapa | Capital | Meta |
| --- | --- | --- |
| 1 | $20 | $25 |
| 2 | $25 + $15 depositados = $40 | $50 |
| 3 | Por definir según resultados | — |

- Se sube de etapa solo si la meta se alcanzó **respetando el plan** (sin saltarse stops ni subir el apalancamiento).
- El depósito de $15 se hace solo si la etapa 1 fue exitosa.
- Si el capital cae un 30% desde el inicio de la etapa: **pausa**, revisión en la bitácora (TB-19) y vuelta a papel.

El bot conoce la etapa actual (tabla `account_snapshots`) y calcula los tamaños con el capital de esa etapa.

## Reglas de rechazo (TB-11)

Una señal se rechaza, y se registra el motivo, si:

- No tiene stop loss.
- La pérdida máxima (peor caso, con todas las órdenes llenas) supera el 5% del capital.
- Alguna orden no llega al `minNotional` del par.
- Comisiones + funding estimado superan el 20% de la ganancia esperada.
- El apalancamiento necesario supera 3x.
- El precio de liquidación queda a menos de 2 veces la distancia al stop.
- Ya hay un bot abierto (mientras el capital sea menor a $50).
- Hubo 2 pérdidas seguidas en el día: no hay más señales hasta el día siguiente (UTC).
- El régimen es "dudoso".

## Tamaño y apalancamiento (TB-10)

- Riesgo en USDT = capital × riesgo máximo (por defecto 5% para el peor caso del DCA o del grid).
- El tamaño sale de la distancia al stop: `tamaño = riesgo / distancia al stop`.
- El apalancamiento es el **mínimo** necesario para abrir ese tamaño con el margen disponible, con un máximo de 3x.
- Todo se redondea a los filtros del par (`tickSize`, `stepSize`, `minNotional`).

## Métricas (TB-14)

Se calculan igual para backtest, papel y real, por estrategia y por par:

- Cantidad de operaciones, % de aciertos, ganancia y pérdida promedio.
- **Expectativa** por operación (en USDT y en % del capital).
- Profit factor, drawdown máximo y racha de pérdidas más larga.
- Señales tomadas frente a todas las señales: muestra si las decisiones del CEO suman o restan.

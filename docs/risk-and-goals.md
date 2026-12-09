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

## Reglas de rechazo (TB-12)

Una señal se rechaza, y se registra el motivo, si:

- No tiene stop loss.
- La pérdida máxima (peor caso, con todas las órdenes llenas) supera el 5% del capital.
- Alguna orden no llega al `minNotional` del par.
- Comisiones + funding estimado superan el 20% de la ganancia esperada.
- El apalancamiento necesario supera 5x.
- El precio de liquidación queda a menos de 2 veces la distancia al stop.
- Ya hay un bot abierto (mientras el capital sea menor a $50).
- Hubo 2 pérdidas seguidas en el día: no hay más señales hasta el día siguiente (UTC).
- El régimen es "dudoso".

## Tamaño y apalancamiento (TB-11)

Los parámetros viven en `src/config/risk.ts` y el cálculo en `src/risk/position-size.ts`.

- Riesgo en USDT = capital × riesgo por operación (`riskPerTrade`, 2% por defecto).
- Las comisiones entran en el riesgo: se cuenta la comisión taker de entrada y de salida en el stop (`takerFeeRate`, 0,05% por lado). La cantidad se elige para que la pérdida si toca el stop, con comisiones, no supere el riesgo.
- El apalancamiento es el **mínimo** necesario y cambia según la operación: `notional ÷ capital`, entero y redondeado hacia arriba, de 1x a 5x (`maxLeverage`). Si hace falta más, se rechaza.
- La liquidación se estima en margen aislado con un margen de mantenimiento de `maintenanceMarginRate` (1% por defecto, conservador; el valor real de Binance queda para más adelante). Se usa la fórmula exacta de margen aislado, sin escalones. Se rechaza si queda a menos de `minLiqToStopRatio` (2) veces la distancia al stop.
- La cantidad se redondea hacia abajo al `stepSize`, y se rechaza si no llega a `minQty` o `minNotional`. El precio de liquidación se redondea al `tickSize` hacia la entrada (conservador).
- La función recibe una sola entrada y un stop. En el DCA o el grid, cada estrategia (TB-7, TB-8) le pasa como entrada el precio promedio con todas sus órdenes llenas (el peor caso).

Ejemplo: capital $20, riesgo 2% ($0,40) y stop al 1% (entrada 100, stop 99, largo). La cantidad es 0,363 (unos $36,3 de posición) y el apalancamiento, 2x.

`riskPerTrade` (hasta 5%), `maxLeverage` (hasta 5x) y `minLiqToStopRatio` (desde 2) son topes duros: la configuración no acepta valores que se salteen estas reglas.

## Métricas (TB-15)

Se calculan igual para backtest, papel y real, por estrategia y por par:

- Cantidad de operaciones, % de aciertos, ganancia y pérdida promedio.
- **Expectativa** por operación (en USDT y en % del capital).
- Profit factor, drawdown máximo y racha de pérdidas más larga.
- Señales tomadas frente a todas las señales: muestra si las decisiones del CEO suman o restan.

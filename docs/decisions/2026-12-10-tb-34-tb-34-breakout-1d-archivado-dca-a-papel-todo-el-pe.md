# TB-34: breakout 1d archivado, DCA a papel; todo el período = corrida continua

- **Fecha:** 2026-12-10
- **Ticket:** TB-34
- **Rama:** task/TB-34-breakout-de-tendencia-en-el-backtest

Regla fijada antes de correr: el breakout reemplaza al DCA solo si su mejor variante supera al DCA en R (normal y x2), DD < 30% y >= 100 operaciones en todo el período. Resultado: 4h descartado (-0,028 R); 1d +0,216 R y DD 7,2% pero solo 28 operaciones, así que el DCA de 2 órdenes va a papel y el breakout 1d queda archivado para medirlo con datos nuevos.
"Todo el período" del breakout es una corrida continua igual que --mode single (DD valuado al mercado vela a vela). Ni el mayor de los dos tramos ni la curva realizada sirven: QA mostró que ambas subestiman el DD frente a la referencia del DCA.
Cuidado: una orden pendiente vence ANTES de decidir en el cierre T = validUntil; si no, se pierde una de cada dos rupturas seguidas.
Pendiente: el default de breakout.timeframe sigue en 4h (descartado) y `all` incluye el breakout aunque está archivado.

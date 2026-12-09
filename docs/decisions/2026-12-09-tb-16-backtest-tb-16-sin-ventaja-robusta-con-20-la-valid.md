# Backtest TB-16: sin ventaja robusta con $20; la validación ya se usó

- **Fecha:** 2026-12-09
- **Ticket:** TB-16
- **Rama:** task/TB-16-backtest-de-1-a-2-anos

Resultado real (2024-12 a 2026-12, 5 pares): DCA TP 3% da +0,002 USDT por operación en validación (PF 1,01, pierde con costos x2; en optimización daba +0,033) y el Grid es negativo con todos los rangos. La escalera se pausa en $13,85. Detalle en "Resultados" de TB-16.
Cuidado: el 30% de validación (2026-05-01 a 2026-12-08) ya se miró. Cualquier ajuste nuevo (TP fuera de la lista, otros pares, otro capital) se valida con datos nuevos: paper trading o un período posterior, nunca volviendo a elegir sobre ese tramo.
Con $20 la mayoría de las señales se rechazan por mínimos de Binance (min_qty, min_notional, min_notional_per_grid) o stop_too_close. El CEO planea pasar el capital inicial a $50 (quizás después del paper); se decide en la reunión de estrategia.
Decisiones del backtest: escalera arma el plan con el capital realizado actual; con < 30 operaciones queda el valor por defecto; stop y TP cierran dentro de la vela; el simulador supone que el plan pasó por risk/ (liquidación).

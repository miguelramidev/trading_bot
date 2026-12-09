# Rumbo de estrategia tras TB-16 y TB-26: Grid en pausa, DCA filtrado, tendencia a mano

- **Fecha:** 2026-12-09
- **Ticket:** TB-26
- **Rama:** task/TB-26-estrategias-para-futuros-con-50

El CEO aceptó las recomendaciones del informe TB-26 (docs/research/TB-26-estrategias-capital-chico.md):
1. Grid neutral en pausa: el código queda, sin emitir señales. Motivo principal: backtest TB-16 (PF 0,46) y sin ventaja teórica sin tendencia; la literatura no lo prueba perdedor. Se reabre solo con evidencia neta de costos.
2. DCA se ajusta: filtro de tendencia diaria, 0 a 2 órdenes DCA medidas en R, stop ≥ ~3% y TP en maker cuando se pueda.
3. Se abre una estrategia nueva de tendencia/breakout en 4h o diario, stop por ATR, R:R ≥ 2, un par a la vez, ejecutada a mano por el CEO. Cambia la decisión anterior de "no operar a mano" de docs/strategy.md (hay que actualizarlo cuando se implemente).
4. Protocolo de validación como regla: hipótesis escrita antes de mirar datos nuevos, contador de variantes probadas, umbral t > 3; el papel prueba la ejecución, no la ventaja.
Capital: $50 con un solo bot u operación a la vez (TB-27). Ojo: en 1h–4h no hay evidencia académica neta de costos; la única familia con respaldo es tendencia diaria en cartera.

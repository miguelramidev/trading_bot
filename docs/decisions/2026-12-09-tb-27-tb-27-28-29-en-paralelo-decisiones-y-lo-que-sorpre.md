# TB-27/28/29 en paralelo: decisiones y lo que sorprendió

- **Fecha:** 2026-12-09
- **Ticket:** TB-27
- **Rama:** task/TB-27-capital-inicial-de-50-con-una

Decisiones: la pausa del Grid devuelve "sin señal" (none/grid_paused), no un rechazo, para no inflar countSignals ni escribir en la base en cada evaluación del bot en vivo; el backtest lo habilita solo cuando se pide --strategy grid. El código de rechazo sigue siendo max_open_bots y el campo openBots, aunque cuentan cualquier operación (bot o a mano): renombrar toca muchos archivos y el JSON de informes; si se renombra, que sea antes de las tablas de tracking/ (TB-14). La escalera es $50 → $75 → $100 sumando $25 por etapa (no +50% en las dos), y la etapa 2 arranca con el capital realizado. "Ventaja real" exige t > minTStatistic, n ≥ minTradesForSignificance (30) y n ≥ tradesNeeded.
Sorpresa: tickets con archivos distintos igual se pisaron por los valores por defecto: cambiar el capital a $50 (TB-27) rompió tests de otros que tenían $20 a mano. Se resolvió dejando esos arreglos para la rama del ticket que cambia el default y verificando cada rama sola. Mergear en orden y traer main a la rama siguiente resolvió los conflictos de docs/backtest.md y CLAUDE.md.

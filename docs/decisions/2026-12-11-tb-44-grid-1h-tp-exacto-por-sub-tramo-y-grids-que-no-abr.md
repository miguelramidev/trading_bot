# Grid 1h: TP exacto por sub-tramo y grids que no abren

- **Fecha:** 2026-12-11
- **Ticket:** TB-44
- **Rama:** task/TB-44-backtest-del-grid-neutral-de-rango

El TP y el stop del grid de 1h se cruzan sub-tramo por sub-tramo (cada llenado cambia el inventario) y la salida paga taker y deslizamiento: así lo pide la hipótesis TB-40. La primera versión calculaba el cruce con el inventario del final del tramo y el TP salía por encima de +3% sin costo, sesgado a favor de aprobar (lo encontró QA).
Si el grid decidido no llega a abrir (open_out_of_range, entry_cancelled_gap, entries_dropped), la señal queda `taken` y el resultado va a `entryDiscardEvents`: reescribir la señal rompía la invariancia de no mirar el futuro (regla 5).
La reapertura en el mismo cierre de 1h la decidió el CEO; la hipótesis dice "en un cierre posterior". Hay que dejarlo escrito en los resultados de TB-40.

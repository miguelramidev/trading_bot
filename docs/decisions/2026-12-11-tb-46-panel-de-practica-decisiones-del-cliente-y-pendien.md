# Panel de práctica: decisiones del cliente y pendientes

- **Fecha:** 2026-12-11
- **Ticket:** TB-46
- **Rama:** task/TB-46-panel-replay-vela-por-vela

Lightweight Charts 5.4 quedó aceptado después del prototipo (el CEO lo vio bien). El área de gráficos tiene que crecer con flex: con una grilla de filas fijas medía 0 de alto cuando no había avisos, y las velas salían aplastadas. El zoom inicial es de 8 px por vela; sin eso entraban 2.000 velas apretadas.
El CEO no quiere `vitest-axe` por ahora (herramienta local de un solo usuario): la accesibilidad se revisa por roles y nombres. No volver a proponerlo salvo que el panel lo use otra persona.
Pendiente para TB-47: el panel carga con `loadIntradayData` las velas de 5m, el funding y los filtros aunque no los usa, y sin ellos no arranca; conviene un cargador propio de 15m y 1h.

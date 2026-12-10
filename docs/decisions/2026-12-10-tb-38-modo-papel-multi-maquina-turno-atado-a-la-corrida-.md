# Modo papel multi-máquina: turno atado a la corrida y reloj entero para Binance

- **Fecha:** 2026-12-10
- **Ticket:** TB-38
- **Rama:** task/TB-38-modo-papel-circuito-con-registro

El bot puede correr en cualquier máquina contra la misma base (decisión del CEO). Una sola tiene el turno (lease_holder/host/until en runs), renovado en el cierre de 1h con now() de Postgres, vence a las 2 h; --take-over pregunta antes. Se descartaron advisory locks (exigen conexión abierta; Neon Free).
Cuidado 1: el turno se pide SIEMPRE por runId. Sin eso, una máquina cuya corrida cerró otra (--new-run) tomaba el turno de la corrida nueva y seguía escribiendo en la vieja (QA B1). recordCloseEffects verifica la corrida abierta con FOR SHARE.
Cuidado 2: los tiempos que van a Binance tienen que ser enteros. El offset del reloj termina en .5 y fundingRate respondía "illegal params" (código 99099990); clock.now() hace floor. Los tests con fakes no lo detectaban: solo apareció contra Binance real.
Aceptado: si markNotified falla y la base sigue caída hasta apagar, el aviso puede repetirse en otra máquina (no hay dónde anotarlo).

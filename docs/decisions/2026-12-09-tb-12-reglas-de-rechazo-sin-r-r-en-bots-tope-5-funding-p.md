# Reglas de rechazo: sin R:R en bots, tope 5%, funding probable y pausa manual

- **Fecha:** 2026-12-09
- **Ticket:** TB-12
- **Rama:** task/TB-12-reglas-de-rechazo-y-limites-diarios

El ticket pedía R:R ≥ 2 y riesgo ≤ 3%; el CEO decidió otra cosa. El R:R no se aplica al Grid ni al DCA (el DCA tiene TP 1,5% contra stops de 3–7% y se rechazaría siempre; estos bots ganan por % de aciertos, lo decide la expectativa en TB-16). El tope es el 5% del peor caso, sin regla de 3%.
Funding: se mide con la exposición probable (Grid: la mitad de las órdenes de un lado; DCA: base + DCA 1), no con el peor caso completo, que rechazaba casi todo grid de $20. Consecuencia: el Grid de $20 se rechaza con funding de 0,03% (costo > 20% de la ganancia de una grilla).
La pausa por drawdown de 30%: `risk/` devuelve `pause: true`; quien llama guarda `paused = true` y solo el CEO lo levanta. Pendiente para TB-14: validar el estado al leerlo de la base para que un dato roto no tape la pausa.

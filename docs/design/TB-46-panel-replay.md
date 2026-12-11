# Panel de replay (serie TB-46, TB-47, TB-48, TB-50)

- **Estado:** aprobado
- **Fecha:** 2026-12-11
- **Encargo:** diseñar la experiencia del panel local donde el CEO recorre BTCUSDT a ciegas (fecha oculta), decide si entra en cada señal de la tendencia de 1h y mide si su criterio mejora las reglas. Se construye por partes; este documento cubre la serie entera y marca qué va en cada ticket.

## Decididas por el CEO (2026-12-11)

1. **La hora de Asunción se ve; la fecha queda oculta.** El ancla del tiempo de sesión pasa a la **medianoche de Asunción** del día de inicio, así `hh:mm` es la hora real de Asunción. Cambia la recomendación 1 del diseño del servidor (reflejado ahí).
2. El precio es real, sin repetir tramos.
3. EMA 50/200 en 15m y en 1h.
4. Capital fijo de 1.000 USDT, con 1% de riesgo, sin componer.
5. No se puede pasar una señal sin decidir; con una operación abierta, no se frena.
6. Lo salteado se revela en el resumen.
7. El motivo es obligatorio al saltear y opcional al entrar.
8. La variante de stop es fija por sesión.
9. Sin etiqueta de tendencia.
10. Sin volumen.
11. Sin la vela de 1h en formación.
12. Una sesión abierta por vez, retomable, solo en esta máquina.
13. 20 días de historia visible, configurable.
14. El nombre es `pnpm practice` y el código va en `src/practice/`.

## Usuario y objetivo

Un solo usuario, el CEO, que opera a mano. Está en su computadora, en escritorio (pantalla de 1280 px de ancho o más), con una página en `localhost`, sin login ni internet. Quiere practicar la estrategia de `docs/strategies/tendencia-btc/estrategia.md` sobre mercado pasado sin saber qué día es, decidir solo la entrada y ver qué pasa con la operación, para después comparar su criterio contra la regla.

Camino más corto: abrir el panel, un clic para empezar, `Espacio` para reproducir, y cada señal pide una sola decisión (una tecla). Se va a usar con el teclado casi todo el tiempo.

## Referentes

Basado en [la investigación del 2026-12-11](../research/2026-12-11-panel-replay-referentes-y-graficos.md) (tabla "A nuestra manera").

| Qué | Decisión | Dónde queda en este diseño |
| --- | --- | --- |
| Avanzar una vela, reproducir, velocidad (TradingView, FX Replay) | Tomar | Barra de controles y atajos |
| Saltar a una fecha elegida | Adaptar | No se elige fecha: el punto es al azar y "Saltar a la próxima señal" lo reemplaza (TB-47) |
| Parada automática en la señal | Agregar (nadie la trae) | Reproducir y saltar frenan en cada señal; no se puede pasar una señal sin decidir |
| Fecha oculta (solo TradesViz Daily Drill) | Agregar | Sección "Cómo se evita el sesgo" |
| Diario con motivo y etiquetas (TradeZella, Edgewonk, FX Replay) | Adaptar | Lista corta de motivos más nota libre, por decisión |
| Simular con el mismo motor de backtest | Adaptar | La operación se simula con comisiones, funding y deslizamiento; resultado en R |
| Comparar tomadas contra todas las señales | Agregar | TB-48 |
| Cuentas, nube, capturas, varios pares | Descartar | Un usuario, local, BTCUSDT |
| Librería de gráficos | Lightweight Charts v5 (recomendada por la investigación) | Atribución en el pie de la página |

El profit factor se define una sola vez: ganancia bruta / pérdida bruta (los dos tienen definiciones distintas en TradeZella y Edgewonk; ver la investigación).

## Qué va en cada ticket

| Ticket | Pantallas y piezas |
| --- | --- |
| **TB-46** replay básico | Inicio (empezar o continuar sesión), pantalla de replay con velas 15m + EMA 50/200 + panel RSI, velas 1h + EMA 50/200 + panel ADX, barra de controles, atajos de avance, terminar sesión y resumen mínimo (velas recorridas y período revelado) |
| **TB-47** parada en señal | Variante de stop en el inicio, botón "Próxima señal", tarjeta de señal (plan y contexto), Entrar / Saltear con motivo y nota, simulación de la operación abierta y su resultado, lista de decisiones, resumen con decisiones y resultados |
| **TB-48** métricas | Pantalla de métricas (sesión y acumulado, tomadas / salteadas / todas, por motivo de salteo), exportación CSV, resumen de sesión con métricas |
| **TB-50** en vivo | La misma pantalla de replay con otra fuente de datos (velas reales), aviso de señal; sin avance ni fecha oculta |

En TB-46 los controles de TB-47 no existen (no hay botón "Próxima señal" ni tarjeta de señal). Los espacios del diseño ya están reservados para que sumarlos no mueva nada.

## Flujo

```mermaid
flowchart TD
  A[Inicio] -->|Empezar sesión nueva| B[Sortea un punto al azar y carga el historial previo]
  A -->|Continuar| C
  B --> C[Replay: pausado en la vela 0]
  C -->|Avanzar / Reproducir| C
  C -->|Próxima señal - TB-47| D[Parada en señal: plan y contexto]
  C -->|Fin de los datos| F
  D -->|Saltear + motivo| C
  D -->|Entrar| E[Entra en la apertura siguiente; operación abierta]
  E -->|Avanzar / Reproducir / Próxima señal| E
  E -->|Toca el stop o el objetivo| G[Resultado de la operación: se frena]
  G --> C
  C -->|Terminar sesión| F[Confirmar]
  F --> H[Resumen: se revela el período]
  H --> A
  H -->|Ver métricas - TB-48| M[Métricas]
```

1. **Empezar una sesión.** En el inicio, el botón "Empezar sesión nueva" (con la variante de stop A o B a partir de TB-47). El servidor sortea un punto de 2021 a 2026, carga el historial previo y deja la sesión pausada en la vela 0. No hay pantalla de configuración aparte.
2. **Recorrer.** Se avanza de a una vela de 15m (siempre en 15m, como pide la estrategia). La vela de 1h aparece en el panel de 1h solo cuando cierra (cada 4 velas de 15m); la vela de 1h a medio formar nunca se muestra.
3. **La señal (TB-47).** Reproducir, avanzar de a una vela y "Próxima señal" frenan cuando la vela de 15m que acaba de cerrar es un setup. Se marca la vela, se dibujan entrada, stop y objetivo, y la tarjeta de señal pasa a primer plano.
4. **La decisión (TB-47).** Entrar (`E`) o Saltear (`S`). Saltear exige un motivo; Entrar lo deja opcional. Hay una nota libre opcional en ambos.
5. **El resultado (TB-47).** Si entra, la entrada se ejecuta a mercado en la apertura de la vela siguiente (igual que el motor del backtest) y la sesión sigue. Cuando la operación toca el stop o el objetivo, la reproducción se frena y aparece la tarjeta de resultado. Si saltea, la sesión sigue; el resultado que habría tenido no se muestra hasta el resumen.
6. **Cerrar la sesión.** "Terminar sesión", con confirmación. Recién ahí se revela el período.
7. **El resumen.** Muestra el período revelado y lo recorrido. A partir de TB-47 suma las decisiones y resultados; a partir de TB-48, las métricas y la exportación.

Una sesión se puede dejar a medias y retomar desde el inicio ("Continuar"): el avance y las decisiones se guardan en local.

## Cómo se evita el sesgo

Regla de diseño: **nada que contenga una fecha llega al navegador ni se escribe en la pantalla** mientras la sesión está abierta.

- El servidor manda cada vela con su número de sesión (…, -2, -1, 0, +1, …; 0 es el punto de inicio) y el minuto del día en hora de Asunción. Nunca manda el instante (`openTime`) ni un día. Mostrar el número en pantalla no basta: si el navegador recibe la fecha, se puede leer en las herramientas del navegador.
- El eje de tiempo muestra solo la hora (`hh:mm`, Asunción). La mira del gráfico muestra "vela +37 · 21:15". Nunca día, mes, año ni día de la semana.
- Lightweight Charts exige un campo de tiempo creciente por vela: se le da uno inventado (no relacionado con la fecha real) y se reemplazan sus etiquetas con las del servidor. Esto lo resuelve el arquitecto; el diseño solo exige que no aparezca una fecha real en ninguna etiqueta, mira ni tooltip.
- Tampoco se escribe en: la barra de direcciones (el id de sesión es aleatorio), el título de la pestaña, los nombres de archivos exportados durante la sesión, los mensajes de error y los logs del navegador. La exportación solo existe para sesiones terminadas.
- No se muestra volumen (la escala delata la época y la estrategia no lo usa).
- El punto de inicio lo sortea el servidor y **no repite tramos ya recorridos** en sesiones anteriores (si no, el CEO memoriza el tramo y la práctica deja de medir su criterio).
- **El precio se muestra** (decisión ya tomada). Un precio histórico puede delatar el año (BTC en 67.000 apunta a unos pocos meses de 2021, 2024 o 2025). Se acepta: es una mitigación y no una garantía, como dice la investigación. No se normaliza el precio porque falsearía el ATR, el tamaño y el riesgo en USDT. Lo que sí se oculta es el día exacto, que es lo que permite acordarse de una noticia o de una vela concreta.
- Dos datos del contexto de la señal dejan pistas leves y se aceptan: el funding (su nivel cambia con la época) y la hora del día en Asunción (no da día; en 2021 a 2024 Asunción cambiaba de horario de verano, y una ventana que cruce ese cambio mostraría un salto de una hora, que el CEO puede ignorar).
- **Lo que se revela al terminar:** período (fecha y hora de la primera y la última vela recorrida, en hora de Asunción), y recién ahí se puede exportar.

## Pantallas

### 1. Inicio (`/`)

- **Para qué sirve:** empezar una sesión o retomar una. Es la página raíz del panel.
- **Contenido, en orden:**
  1. Título "Panel de replay" y la frase "BTCUSDT, velas de 15 minutos. La fecha está oculta hasta que termines la sesión."
  2. Si hay una sesión sin terminar: tarjeta "Sesión en curso" con "Vela +184 · 3 decisiones" (nunca una fecha de mercado), botones "Continuar" y "Descartar sesión".
  3. Botón primario "Empezar sesión nueva".
  4. (TB-47) Selector "Stop de la sesión": opción "A: 2 ATR" (preseleccionada) y "B: último swing de 15m", con la ayuda "Se elige al empezar y no cambia en toda la sesión."
  5. (TB-48) Enlace "Ver métricas". Lista de sesiones terminadas: "Sesión 4 · 2 decisiones · +1,3 R" con enlace al resumen.
- **Interacciones:** "Empezar sesión nueva" deshabilita el botón y muestra "Eligiendo un punto al azar…" mientras carga; al terminar navega a la sesión. Si ya hay una sesión sin terminar, "Empezar sesión nueva" pide confirmar: "Ya tenés una sesión en curso. Si empezás otra, esta se descarta. ¿Seguir?" con "Descartar y empezar otra" / "Volver". Solo se admite una sesión abierta por vez.
- **Estados:** cargando (esqueleto de la tarjeta), sin datos en la caché (ver "Estados"), error del servidor (ver "Estados"). Sin sesiones terminadas: "Todavía no terminaste ninguna sesión."

### 2. Replay (`/sesion/<id>`)

Pantalla principal. Fija a todo el alto de la ventana, sin scroll de página (solo scroll interno en la lista de decisiones).

```
+----------------------------------------------------------------------------------------+
| Sesión 5 · vela +37 · simulado 9 h 15 min        Precio 67.250,00 USDT   Stop A   [Terminar sesión]
+----------------------------------------------------------------------------------------+
| [|<] [>] [ Reproducir ]  Velocidad: 2 velas/s [-][+]   [ Próxima señal (N) ]      (TB-47) |
+------------------------------------------------------------+---------------------------+
| BTCUSDT 15m   EMA 50 (15m) EMA 200 (15m)                   |  PANEL LATERAL (360 px)   |
| A 67.240  M 67.300  m 67.200  C 67.250                     |                           |
|                                                            |  TB-46: "Sin señal"       |
|     [velas 15m + EMA 50 + EMA 200]                         |  TB-47: tarjeta de señal  |
|                                                            |  o de operación abierta   |
|  RSI 14 (15m)  41,2   ------ niveles 40 y 60 -----         |  o de resultado           |
+------------------------------------------------------------+                           |
| BTCUSDT 1h (solo velas cerradas)  EMA 50  EMA 200          |  ------------------------ |
| [velas 1h + EMA 50 + EMA 200]                              |  Decisiones de la sesión  |
|  ADX 14 (1h)  28,4   ----- nivel 25 -----                  |  (lista, la más nueva     |
|                                                            |   arriba)                 |
+------------------------------------------------------------+---------------------------+
| Gráficos: TradingView Lightweight Charts        Atajos: ?                              |
+----------------------------------------------------------------------------------------+
```

- **Jerarquía:** (1) el gráfico de 15m, donde se decide (unos 55% del alto del área de gráficos); (2) el panel lateral, donde aparece la señal; (3) el gráfico de 1h con su ADX (unos 45%), para leer la tendencia; (4) la barra de controles; (5) la barra superior.
- **Barra superior:** "Sesión N", "vela +37" (el número de sesión; 0 es el inicio), tiempo simulado transcurrido ("9 h 15 min"), último precio (cierre de la vela actual), variante de stop (TB-47) y el botón "Terminar sesión" (secundario, a la derecha, lejos de los controles de avance para no apretarlo por error).
- **Barra de controles:**
  - No hay botón de retroceder ni de saltar a otro punto: la sesión solo avanza.
  - "Avanzar una vela" (`→`), "Reproducir" / "Pausar" (`Espacio`, el mismo botón cambia de texto), velocidad con `-` y `+`: 1, 2, 5, 10 y 20 velas por segundo (por defecto 2).
  - (TB-47) "Próxima señal" (`N`): avanza velas en el servidor hasta la próxima señal, el cierre de una operación abierta o el fin de los datos.
  - Reproducir y saltar frenan solos en cada señal (TB-47) y al cerrar una operación; también frenan al llegar al fin de los datos.
- **Gráfico de 15m:** velas, EMA 50 (naranja) y EMA 200 (azul) calculadas sobre 15m, con la leyenda "(15m)" para no confundirlas con las de 1h. Debajo, panel RSI 14 con las líneas en 40 y 60. Leyenda OHLC y valores de indicadores en la esquina superior izquierda y siguen a la mira. El historial previo (unos 200 velas de 15m) es visible desde el principio. Un marcador discreto "Inicio" en la vela 0.
- **Gráfico de 1h:** velas de 1h cerradas, EMA 50 (naranja) y EMA 200 (azul) de 1h, panel ADX 14 con la línea en 25. La última vela cerrada lleva la etiqueta "Última cerrada". Es lo que la estrategia manda leer. La lectura de 1h no la da el sistema: no hay etiqueta "alcista" ni "bajista"; la lee el CEO (en la tarjeta de señal sí se muestra el contexto numérico).
- **Zoom y desplazamiento:** rueda del mouse y arrastre (los de la librería). El gráfico sigue la última vela. Si el CEO se desplaza hacia atrás, aparece el botón "Volver a la última vela" (`R`) arriba a la derecha del gráfico. Nunca se puede desplazar más allá de la última vela cerrada (a la derecha queda solo el margen vacío).
- **Componentes:** todos nuevos (el proyecto no tiene frontend). Gráfico de velas con paneles (envuelve Lightweight Charts), barra de controles, tarjeta de señal, tarjeta de operación, tarjeta de resultado, lista de decisiones, diálogo de confirmación, chips de motivo. Se construyen con elementos nativos de HTML (`button`, `dialog`, `fieldset`) antes que con cualquier librería de componentes.
- **Interacciones:** ver "Atajos de teclado". La vela nueva se anima sin transición (no hay animaciones). Mientras corre la reproducción, las tarjetas laterales no se redibujan salvo que cambie su estado.
- **Estados:** ver "Estados".

#### Panel lateral, según el momento

**TB-46 (sin señales todavía):** el panel lateral muestra "Velas recorridas: 37" y los atajos más usados (`→`, `Espacio`, `-`, `+`, `?`).

**TB-47, tarjeta de señal** (aparece al frenar en una señal):

```
SEÑAL · LONG                                   (foco aquí)
Tendencia de 1h alcista
------------------------------------------------
Plan
 Entrada (referencia)   67.250,00   Se entra a mercado en la apertura siguiente
 Stop (variante A)      66.900,00   -0,52%
 Objetivo (2R)          67.950,00   +1,04%
 Tamaño                 0,0286 BTC  (1.923 USDT)
 Apalancamiento         1,9x
 Riesgo                 10,00 USDT  (1R)
------------------------------------------------
Contexto
 ADX 1h           28,4
 Donchian 50 d    Cerca del máximo (92% del canal)
 ATR (15m)        0,31% del precio
 RSI 15m          38,5 → 41,2
 Funding          +0,0100%
 Hora (Asunción)  21:15
------------------------------------------------
Motivo   [1] ...  [2] ...  (chips)
Nota     [__________________________]
[ Entrar (E) ]   [ Saltear (S) ]
```

- En el gráfico se dibuja la señal con un marcador en la vela, líneas horizontales de entrada (gris), stop (rojo) y objetivo (verde), cada una con su etiqueta de precio.
- **Motivo:** una lista de chips en `fieldset` ("Motivo"), uno solo elegible. Teclas `1` a `8`. Para **Saltear el motivo es obligatorio**: "Saltear" queda deshabilitado con la ayuda "Elegí un motivo para saltear" hasta elegir. Para **Entrar el motivo es opcional**.
- **Nota:** campo de texto de una línea, hasta 280 caracteres, opcional.
- Lo que muestra "Donchian 50 d": cuánto del canal de 50 días (mínimo a máximo) está por debajo del precio, con las palabras "Cerca del máximo" (80% o más), "Cerca del mínimo" (20% o menos) o "En el medio"; los valores del máximo y el mínimo, en la fila siguiente en letra chica.
- Si el plan es rechazado por `risk/` o por la estrategia (por ejemplo, necesita más de 5x), la señal no se puede tomar: la tarjeta dice "Señal rechazada por las reglas" con el motivo y el botón "Seguir" (`Enter`). No cuenta como decisión ni como señal tomable, pero queda en la lista como "Rechazada".
- Si aparece una señal con una operación abierta, no se frena: la regla es una operación a la vez. Se anota en la lista como "Ignorada (operación abierta)" y no cuenta en ninguna métrica.

**TB-47, operación abierta:** tarjeta "Operación abierta · LONG" con precio de entrada real (apertura de la vela siguiente), stop, objetivo y "Resultado flotante: +0,40 R". Las tres líneas siguen dibujadas en el gráfico.

**TB-47, resultado:** al tocar el objetivo o el stop, se frena y aparece "Cerró en el objetivo: +1,92 R" o "Cerró en el stop: -1,04 R", con el neto en USDT y la línea "Incluye comisiones, funding y deslizamiento." Botón "Seguir" (`Enter`). Si el stop y el objetivo caen en la misma vela, vale lo que decida el motor del backtest (el stop primero, caso conservador); el diseño no lo cambia.

**Lista "Decisiones de la sesión" (TB-47):** una fila por señal, la más nueva arriba: "#3 · Long · Entró · +1,92 R", "#2 · Short · Salteó · Tendencia dudosa", "#1 · Long · Rechazada". Del resultado de una señal salteada no se muestra nada hasta el resumen.

### 3. Resumen de la sesión (`/sesion/<id>/resumen`)

- **Para qué sirve:** cerrar la sesión y revelar el período. Se llega con "Terminar sesión" (después de confirmar) o al llegar al fin de los datos.
- **Contenido, en orden:**
  1. Título "Sesión 5 terminada".
  2. **Período revelado:** "Recorriste del 14 mar 2023, 03:15 al 29 mar 2023, 11:00 (hora de Asunción)." y "Velas recorridas: 1.426 (14 d 20 h 30 min)".
  3. (TB-47) "Señales: 6 · Tomadas: 2 · Salteadas: 4" y la tabla de decisiones (número, dirección, decisión, motivo, nota, resultado en R). Para las salteadas se muestra ahora el resultado que habrían tenido ("Habría dado +2,00 R").
  4. (TB-48) Métricas de la sesión (mismas que la pantalla de métricas) y el botón "Exportar sesión (CSV)".
  5. Botones: "Empezar otra sesión" y "Volver al inicio".
- **Interacciones:** la fecha se revela solo acá y en las exportaciones, nunca antes.
- **Estados:** si la sesión se terminó con una operación abierta, aparece "1 operación quedó abierta al terminar y no cuenta en las métricas." Sesión sin decisiones (TB-47): "No hubo señales en este tramo." Cargando: esqueleto. Error: igual que el resto.

### 4. Métricas (`/metricas`, TB-48)

- **Para qué sirve:** comparar el criterio del CEO contra la regla. Se llega desde el inicio ("Ver métricas") y desde el resumen.
- **Contenido, en orden:**
  1. Selector "Ver: Esta sesión | Acumulado" (dos botones tipo pestaña; por defecto, Acumulado; la sesión se elige llegando desde su resumen).
  2. **Veredicto en una línea**, arriba: por ejemplo "Tus entradas rinden +0,22 R por operación más que todas las señales. Sin ventaja demostrada: t = 1,4 (hace falta más de 3)." Si n es menor a 30: "Muestra chica: n = 12. Los números todavía no dicen nada." La regla de ventaja es la del protocolo del proyecto (`minTStatistic`, hoy 3).
  3. **Tabla "Tomadas / Salteadas / Todas las señales":** tres columnas, una fila por métrica: Operaciones (n), Aciertos (%), Expectativa (R), Profit factor, Drawdown máximo (R), t. "Salteadas" y "Todas" usan el resultado simulado de las señales que el CEO no tomó, con las mismas reglas.
  4. **Tabla "Por motivo de salteo":** motivo, n, aciertos, expectativa (R) de lo que se habría ganado o perdido. Un motivo con expectativa negativa es un salteo que acertó; uno positivo, un salteo que costó. Ordenada por n.
  5. Botón "Exportar (CSV)" (todo el acumulado) y, en el resumen, "Exportar sesión (CSV)".
- **Exportación:** un CSV con una fila por señal. Las columnas siguen la planilla (`docs/strategies/tendencia-btc/planilla.md`) para poder pegarlas: `#`, `Fecha`, `Dirección`, `Precio entrada`, `Stop loss`, `Precio salida`, `¿Respeté las reglas?` (siempre `Sí`: stop y 2R los pone la regla), `Notas`, `ADX 1h al entrar`, `RSI 15m al entrar`, `ATR al entrar`, `Resultado en R`; y se suman `Sesión`, `Decisión`, `Motivo`, `Variante de stop`, `Funding`, `Hora de Asunción`. Solo salen sesiones terminadas, así que la fecha ya está revelada.
- **Estados:** vacío ("Todavía no hay señales registradas. Terminá una sesión con decisiones para ver tus métricas."), cargando (esqueleto de las tablas), error. Datos raros: n = 0 en una columna muestra "-" en cada métrica (no 0, que se leería como resultado); n = 1 muestra "-" en t y en drawdown.

### 5. Modo en vivo (TB-50, `/vivo`)

La misma pantalla de replay con estas diferencias; se diseña en detalle cuando se arme el ticket.

- Insignia fija "EN VIVO" en la barra superior. Las velas son las reales: **la fecha y el día se muestran normales** (no hay sesgo que evitar).
- No hay "Avanzar", "Reproducir", velocidad ni "Próxima señal". Aparece el estado de la conexión: "Conectado" / "Reconectando…".
- Al cerrar una vela de 15m con señal: el panel lateral pasa a la tarjeta de señal, la pestaña cambia el título a "Señal: Long" y suena un aviso corto (silenciable con el botón "Silenciar avisos"). No se piden permisos de notificación del sistema salvo que el CEO lo active desde un botón "Activar avisos del sistema".
- Los botones cambian de texto para recordar que el bot no opera: "Anoté que entré" y "Saltear". El panel nunca envía una orden a Binance.
- La operación abierta se sigue con las velas reales hasta el stop o el objetivo, igual que en el replay.

## Estados

Aplican a Inicio y Replay (las otras pantallas, solo cuando se mencione).

| Estado | Qué se ve |
| --- | --- |
| **Cargando** | Esqueletos del tamaño real de cada gráfico, de la barra de controles y del panel lateral, con el texto "Cargando velas…" (o "Eligiendo un punto al azar…" al crear la sesión). Los controles están deshabilitados. Nunca pantalla en blanco. |
| **Sin datos en la caché** | Mensaje que reemplaza al gráfico (ver el texto exacto abajo), con el comando para copiar y el botón "Copiar comando". La pantalla no intenta cargar nada más hasta apretar "Volver a revisar". Si faltan solo algunas series (por ejemplo, la 1h), el mensaje nombra la que falta. |
| **Datos incompletos en el tramo** | Si el tramo sorteado tiene un hueco de velas, el servidor sortea otro punto sin avisar. Si después de varios intentos no encuentra uno, muestra "Sin datos en la caché" con "no alcanzan para empezar una sesión". |
| **Fin de los datos** | La reproducción se frena, el botón de avanzar queda deshabilitado y arriba del gráfico aparece una barra: "Llegaste al final de los datos. No hay más velas para recorrer." con el botón "Terminar sesión". |
| **Error del servidor** | Mensaje al centro: "No se pudo hablar con el servidor del panel. Revisá que siga corriendo en tu computadora." con "Reintentar". Si el fallo ocurre al avanzar con la sesión abierta, el gráfico se queda como está (lo que ya se cargó se sigue viendo), la reproducción se pausa y una barra superior dice "No se pudo avanzar. Reintentá." con "Reintentar". Nunca se muestran códigos ni trazas. |
| **Sesión inexistente** | Si la dirección de una sesión ya no existe: "No encontramos esa sesión." con el botón "Volver al inicio". |
| **Sin conexión** | No aplica: el panel es local y no usa internet. Un servidor caído se trata como "Error del servidor". |
| **Datos raros** | Notas de 280 caracteres se cortan con "…" en la lista y se ven completas al pasar el mouse o al enfocarlas. Listas de decenas de decisiones: scroll interno con encabezado fijo. Con más de unas 200 señales en las métricas, se muestran las 20 filas más nuevas y "Ver todo" (la tabla de motivos no se corta). |

El texto exacto de "Sin datos en la caché", con los comandos del `CLAUDE.md` (cada uno se copia por separado):

> **Faltan velas en la caché local.**
> El panel lee solo la caché de velas (`data/candles/candles.db`) y todavía no tiene datos de BTCUSDT 15m para armar una sesión. Corré este comando en la terminal y volvé a revisar:
> `pnpm candles:sync --from 2021-01-01 --symbol BTCUSDT --interval 15m`
> Después corré también estos dos (el panel de 1h y la señal los necesitan):
> `pnpm candles:sync --from 2021-01-01 --symbol BTCUSDT --interval 1h`
> `pnpm candles:sync --from 2021-01-01 --symbol BTCUSDT --interval 1d`
> `pnpm funding:sync --from 2021-01-01 --symbol BTCUSDT`

En TB-46 solo se piden los de 15m y 1h; `1d` y `funding:sync` se agregan al mensaje en TB-47 (hacen falta para el Donchian diario y el funding).

## Atajos de teclado

Se activan cuando el foco no está en un campo de texto ni hay un diálogo abierto. `Esc` sale del campo de nota.

| Tecla | Acción | Ticket |
| --- | --- | --- |
| `→` | Avanzar una vela | TB-46 |
| `Espacio` | Reproducir / pausar | TB-46 |
| `-` y `+` | Bajar / subir la velocidad | TB-46 |
| `R` | Volver a la última vela (recentrar) | TB-46 |
| `?` | Mostrar / ocultar la ayuda de atajos | TB-46 |
| `Esc` | Cerrar la ayuda o un diálogo; salir del campo de nota | TB-46 |
| `N` | Próxima señal | TB-47 |
| `E` | Entrar | TB-47 |
| `S` | Saltear (solo si ya hay motivo elegido) | TB-47 |
| `1` a `8` | Elegir motivo (el número va en cada chip) | TB-47 |
| `Enter` | "Seguir" en las tarjetas de resultado y de rechazo | TB-47 |

- No hay atajo para "Terminar sesión": es irreversible y se hace con el botón más una confirmación.
- Mantener `→` apretado avanza al ritmo del teclado; si el servidor no alcanzó a responder, se ignora la repetición (nunca se acumulan pedidos).
- Con una señal en pantalla, `→`, `Espacio` y `N` hacen lo mismo que en el resto del flujo: están bloqueados hasta decidir. Si el CEO los aprieta, el foco vuelve a la tarjeta y se anuncia "Decidí la señal antes de seguir."
- La ayuda `?` es un diálogo corto con esta misma tabla. Cada botón muestra su atajo entre paréntesis en el texto.

## Textos

Voseo, como el resto del proyecto. Números con coma decimal y punto de miles (`Intl.NumberFormat('es-PY')`): "67.250,00". Precios en USDT con 2 decimales, tamaño en BTC con 4, resultados en R con 2 decimales y signo explícito ("+1,92 R", "-1,04 R"), porcentajes con 2 decimales ("-0,52%"), horas "21:15".

**Inicio:** "Panel de replay" · "BTCUSDT, velas de 15 minutos. La fecha está oculta hasta que termines la sesión." · "Empezar sesión nueva" · "Eligiendo un punto al azar…" · "Sesión en curso" · "Vela +184 · 3 decisiones" · "Continuar" · "Descartar sesión" · "Todavía no terminaste ninguna sesión." · "Stop de la sesión" · "A: 2 ATR" · "B: último swing de 15m" · "Se elige al empezar y no cambia en toda la sesión." · "Ver métricas" · "Ya tenés una sesión en curso. Si empezás otra, esta se descarta. ¿Seguir?" · "Descartar y empezar otra" · "Volver".

**Barra superior y controles:** "Sesión 5" · "vela +37" · "simulado: 9 h 15 min" · "Precio" · "Stop A" / "Stop B" · "Terminar sesión" · "Avanzar una vela (→)" · "Reproducir (Espacio)" · "Pausar (Espacio)" · "Velocidad: 2 velas/s" · "Próxima señal (N)" · "Volver a la última vela (R)".

**Gráficos:** "BTCUSDT 15m" · "BTCUSDT 1h · solo velas cerradas" · "EMA 50 (15m)" · "EMA 200 (15m)" · "EMA 50 (1h)" · "EMA 200 (1h)" · "RSI 14 (15m)" · "ADX 14 (1h)" · "Inicio" · "Última cerrada" · "vela +37 · 21:15" (mira) · "Gráficos: TradingView Lightweight Charts" (enlace a https://www.tradingview.com).

**Tarjeta de señal (TB-47):** "Señal · Long" / "Señal · Short" · "Plan" · "Entrada (referencia)" · "Se entra a mercado en la apertura de la vela siguiente." · "Stop (variante A)" / "Stop (variante B)" · "Objetivo (2R)" · "Tamaño" · "Apalancamiento" · "Riesgo" · "Contexto" · "ADX 1h" · "Donchian 50 d" · "Cerca del máximo" / "Cerca del mínimo" / "En el medio" · "ATR (15m)" · "RSI 15m" · "Funding" · "Hora (Asunción)" · "Motivo" · "Nota (opcional)" · "Entrar" · "Saltear" · "Elegí un motivo para saltear" · "Decidí la señal antes de seguir." · "Señal rechazada por las reglas" · "Seguir" · "Operación abierta" · "Resultado flotante" · "Cerró en el objetivo" · "Cerró en el stop" · "Incluye comisiones, funding y deslizamiento." · "Ignorada (operación abierta)" · "Rechazada" · "Decisiones de la sesión".

**Motivos al saltear (TB-47, en este orden):**
1. "Tendencia dudosa"
2. "Cerca de un soporte o resistencia"
3. "Movimiento ya extendido"
4. "Stop demasiado ancho"
5. "Mal horario"
6. "Mercado raro o noticia"
7. "No me convence"
8. "Otro"

**Motivos al entrar (opcionales):**
1. "Tendencia clara"
2. "Retroceso limpio"
3. "Buen horario"
4. "Stop corto"
5. "Estaba esperándola"
6. "Confirma en 1h"
7. "Me convence"
8. "Otro"

**Terminar sesión:** diálogo "¿Terminar la sesión?" · "Se revela el período y ya no vas a poder seguir avanzando. Si hay una operación abierta, no cuenta en las métricas." · botones "Terminar sesión" y "Seguir en la sesión".

**Resumen:** "Sesión 5 terminada" · "Recorriste del 14 mar 2023, 03:15 al 29 mar 2023, 11:00 (hora de Asunción)." · "Velas recorridas: 1.426 (14 d 20 h 30 min)" · "Señales: 6 · Tomadas: 2 · Salteadas: 4" · "Habría dado +2,00 R" · "1 operación quedó abierta al terminar y no cuenta en las métricas." · "No hubo señales en este tramo." · "Exportar sesión (CSV)" · "Empezar otra sesión" · "Volver al inicio".

**Métricas (TB-48):** "Métricas" · "Esta sesión" / "Acumulado" · "Tomadas" / "Salteadas" / "Todas las señales" · "Operaciones" · "Aciertos" · "Expectativa (R)" · "Profit factor" · "Drawdown máximo (R)" · "t" · "Por motivo de salteo" · "Exportar (CSV)" · "Tus entradas rinden +0,22 R por operación más que todas las señales. Sin ventaja demostrada: t = 1,4 (hace falta más de 3)." · "Muestra chica: n = 12. Los números todavía no dicen nada." · "Todavía no hay señales registradas. Terminá una sesión con decisiones para ver tus métricas." · "Profit factor: ganancia bruta dividida por pérdida bruta, en R."

**Estados y errores:** "Cargando velas…" · "Faltan velas en la caché local." (y el resto del texto de arriba) · "Copiar comando" · "Comando copiado" · "Volver a revisar" · "Llegaste al final de los datos. No hay más velas para recorrer." · "No se pudo hablar con el servidor del panel. Revisá que siga corriendo en tu computadora." · "No se pudo avanzar. Reintentá." · "Reintentar" · "No encontramos esa sesión." · "Volver al inicio".

**Vivo (TB-50):** "EN VIVO" · "Conectado" · "Reconectando…" · "Anoté que entré" · "Silenciar avisos" · "Activar avisos del sistema".

## Accesibilidad

- **Orden de lectura y de tabulación:** barra superior, controles, panel lateral (la tarjeta de señal primero), lista de decisiones, y al final los gráficos. Los gráficos son un lienzo, no se recorren con el teclado.
- **Gráficos accesibles:** cada gráfico es una región (`role="img"`) con una etiqueta que resume el estado ("Gráfico de 15 minutos. Última vela: cierre 67.250,00, RSI 41,2"), actualizada al pausar, avanzar una vela o llegar una señal, no en cada vela de la reproducción. Hay una región `aria-live="polite"` visualmente oculta con esa misma línea; las señales usan `aria-live="assertive"` ("Señal long. Entrada 67.250,00, stop 66.900,00, objetivo 67.950,00").
- **Foco:** al aparecer una señal, un resultado o un rechazo, el foco pasa al título de la tarjeta; al decidir, vuelve al botón de reproducir. Foco visible con un anillo de 2 px de alto contraste en todo lo interactivo. Los diálogos usan `<dialog>` modal y devuelven el foco al botón que los abrió.
- **Teclado:** todo se puede hacer sin mouse (los atajos son extra, no reemplazo). Cada botón con atajo lo muestra en su texto.
- **Color:** contraste de al menos 4,5:1 para texto y 3:1 para líneas y marcadores. El verde y el rojo nunca son la única señal: las líneas de stop y objetivo llevan etiqueta de texto ("Stop", "Objetivo"), la dirección dice "Long" o "Short", y los resultados llevan signo.
- **Tamaño:** texto base de 14 px o más, ampliable con el zoom del navegador sin romper el diseño hasta 150%. Áreas clicables de al menos 32 × 32 px en escritorio (las del panel lateral, 40 px de alto).
- **Movimiento:** sin animaciones; la reproducción es el único movimiento y se controla.
- **Tema:** un solo tema oscuro (cómodo para sesiones largas con velas). Se definen tokens semánticos (`--fondo`, `--superficie`, `--texto`, `--texto-suave`, `--alcista`, `--bajista`, `--ema-50` naranja, `--ema-200` azul, `--foco`) para que cambiarlos no toque componentes. El proyecto no tiene sistema de diseño, así que los valores exactos los fija el developer con estas pautas de contraste.

## Plan de implementación

1. **TB-46:** esqueleto de la página y rutas; componente de gráfico (velas + EMA + paneles) con datos de prueba y atribución; inicio y creación de sesión; barra de controles y atajos; estados (cargando, sin caché, fin de los datos, error); terminar sesión y resumen mínimo. El arquitecto define antes el contrato con el servidor (número de vela y minuto del día en lugar de fechas, avance en lotes).
2. **TB-47:** panel lateral con la tarjeta de señal, motivos y nota, líneas en el gráfico, simulación y tarjeta de resultado, lista de decisiones, selector de stop en el inicio, resumen con decisiones. Reutiliza el motor del backtest y `planTrendPullback`; el diseño no lo cambia.
3. **TB-48:** pantalla de métricas con las funciones puras de `metrics/` y exportación CSV.
4. **TB-50:** misma pantalla con otra fuente de datos y el aviso de señal.

Lo ya reservado en el diseño de TB-46 para que lo posterior no lo rehaga: espacio del botón "Próxima señal", panel lateral, selector de stop del inicio, columnas de la lista de decisiones.

## Decisiones para el CEO

1. **Dónde se dibujan las EMA y el ADX.** Pediste EMA 50/200 en el gráfico de 15m y paneles de ADX y RSI. La estrategia dice que las EMA y el ADX valen en 1h y que en 15m solo se leen RSI y ATR. Propuesta: 15m con EMA 50/200 de 15m (marcadas "(15m)") y panel RSI; 1h con EMA 50/200 y panel ADX, todos de 1h. **Recomiendo** esto; si no querés las EMA de 15m, se sacan sin tocar nada más.
2. **El precio revela la época.** Se acepta como mitigación, como pediste (precio visible, fecha oculta). **Recomiendo** aceptarlo, sin normalizar el precio (falsearía el ATR y el riesgo), y que el servidor no repita tramos ya recorridos.
3. **Capital y riesgo de la práctica.** Propuesta: capital fijo de 1.000 USDT, riesgo 1% (10 USDT) siempre, sin componer, como la planilla; así 1R vale lo mismo en todas las operaciones y el profit factor coincide en R y en dólares. **Recomiendo** fijo; la alternativa es componer como el motor intradía.
4. **No se puede pasar una señal sin decidir.** Reproducir y saltar frenan en cada señal. Si hay una operación abierta, las señales nuevas no se frenan y no cuentan (una operación a la vez, como la estrategia). Las señales que `risk/` rechaza se muestran, pero no se deciden. **Recomiendo** las tres cosas: así "todas las señales" es completo y comparable con el backtest.
5. **El resultado de lo que salteás no se muestra hasta el resumen.** Si se viera al instante, el CEO aprendería de cada salteo y sesgaría las decisiones siguientes. **Recomiendo** mostrarlo recién en el resumen.
6. **Motivo obligatorio al saltear, opcional al entrar.** Es lo que alimenta la tabla "por motivo de salteo" sin frenar el ritmo. **Recomiendo** esto. Las listas de motivos de arriba son una propuesta; cambiarlas es cambiar un texto.
7. **La variante de stop se elige al empezar y no cambia en la sesión.** Así las métricas de una sesión comparan una sola variante. **Recomiendo** fijarla.
8. **Terminar con una operación abierta.** Propuesta: se puede, y esa operación queda fuera de las métricas ("quedó abierta"). **Recomiendo** esto (obligar a cerrarla alarga la sesión sin sumar información).
9. **Sin etiqueta de tendencia de 1h en el gráfico.** El panel muestra las EMA y el ADX pero no dice "alcista" o "bajista"; esa lectura la hace el CEO (es lo que se mide). **Recomiendo** dejarlo así; en la tarjeta de señal sí se ve el contexto numérico.
10. **Atribución de Lightweight Charts.** Una línea en el pie con enlace a tradingview.com. **Recomiendo** aceptarla (es un panel local, pero cumple la licencia si algún día se publica). El texto exacto de la cláusula debe leerlo quien construya el ticket en el NOTICE del repositorio.
11. **Una sesión abierta por vez**, retomable desde el inicio después de cerrar la ventana. **Recomiendo** esto (simple y suficiente para un solo usuario).

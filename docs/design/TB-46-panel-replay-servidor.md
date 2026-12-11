# Panel de práctica (replay local): el servidor

- **Estado:** aprobado (revisado el 2026-12-11: se suma la parte 5 con los pedidos del cliente que aprobó el CEO, sección 9)
- **Fecha:** 2026-12-11
- **Encargo:** TB-46. El servidor local del panel de práctica: arma una sesión de BTCUSDT en un punto al azar de 2021–2026, avanza vela por vela, entrega velas e indicadores sin fechas reales y sin el futuro, y guarda las sesiones. Deja lugar para las señales y decisiones (TB-47), las métricas (TB-48) y el modo en vivo (TB-50).
- **Diseño del cliente:** [`TB-46-panel-practica-cliente.md`](TB-46-panel-practica-cliente.md) (aprobado). Sus "Pedidos al backend" 1 a 5 y la opción B de su decisión 1 entran en la parte 5.

## Decididas por el CEO (2026-12-11)

1. **La hora de Asunción se ve; la fecha queda oculta.** El ancla del tiempo de sesión pasa a la **medianoche de Asunción** del día de inicio, así `hh:mm` es la hora real de Asunción. Cambia la recomendación 1 del diseño del servidor (reflejado ahí). **Ampliada por la decisión 1-B del cliente:** cada vela trae además su minuto del día en Asunción (`m`), calculado con la base IANA, y el cliente rotula el eje y la tarjeta de señal con `m` (sección 9.1).
2. El precio es real, sin repetir tramos (sección 9.7).
3. EMA 50/200 en 15m y en 1h.
4. Capital fijo de 1.000 USDT, con 1% de riesgo, sin componer.
5. No se puede pasar una señal sin decidir; con una operación abierta, no se frena.
6. Lo salteado se revela en el resumen.
7. El motivo es obligatorio al saltear y opcional al entrar.
8. La variante de stop es fija por sesión.
9. Sin etiqueta de tendencia.
10. Sin volumen.
11. Sin la vela de 1h en formación.
12. Una sesión abierta por vez, retomable, solo en esta máquina (descartar: sección 9.5).
13. 20 días de historia visible, configurable.
14. El nombre es `pnpm practice` y el código va en `src/practice/`.

## Contexto

**Qué existe hoy y sirve:**

| Pieza | Qué hace | Cómo la usa el panel |
| --- | --- | --- |
| `src/backtest/intraday-data.ts` | `loadIntradayData(cache, request, configs)` lee de la caché 5m, 15m, 1h, 1d, funding y filtros de un par, con la historia anterior al período, los `starts` de cada tramo (huecos) y la tendencia diaria. `assembleIntradayData` es pura | Es el **único** lector de la caché que usa el panel. Se carga una vez al arrancar. Su salida (`IntradayData`) es la misma entrada que recibe el núcleo intradía de TB-44, así que TB-47 enchufa la simulación sin otro lector |
| `src/regime/hourly.ts` | `readHourlyTrend(ventana de 1000 velas de 1h, config)`: ADX, EMA 50, EMA 200, régimen y dirección de la última vela de 1h cerrada | Indicadores de 1h del panel, con la misma función y la misma ventana que decide la tendencia |
| `src/strategies/trend-pullback/plan.ts` | RSI y ATR de 15m con `rsi()` y `atr()` de `src/indicators/`, sobre la ventana fija de `entryWindowCandles` (200) velas | Indicadores de 15m del panel: mismas funciones, misma ventana, mismo valor |
| `src/backtest/intraday-core.ts` (TB-44, en curso) | Núcleo del motor intradía con estrategias enchufables (`IntradayStrategy`: `decide`, `open`, `step`, `fund`, `closeAt*`, `mark`) | TB-46 no lo usa. TB-47 lo usa para las señales y para simular la operación de una decisión (ver "Lugar para los siguientes") |
| `src/market/candle-cache.ts` | La caché SQLite con `better-sqlite3` (ya instalada) | El mismo motor de SQLite para guardar las sesiones, en **otro archivo** |

**Por qué hace falta:** el CEO quiere practicar la tendencia de 1h a ciegas, como en el replay de TradingView pero sin ver la fecha y con las señales del bot. El primer paso es un servidor que entregue el pasado vela por vela sin dejar ver el futuro ni la época.

## Alcance

**Incluye:**

- El comando `pnpm practice`, un servidor HTTP con `node:http` que escucha **solo en 127.0.0.1**.
- La sesión de práctica: punto de inicio al azar, avance de N velas (15m o 1h), estado, terminar y revelar la fecha, y (parte 5) descartar.
- Las fechas ocultas con el **tiempo de sesión** (sección 3) y la regla dura de no mandar nada posterior a la vela actual.
- Los indicadores calculados en el servidor con `src/indicators/` y `readHourlyTrend` (regla 7).
- Las sesiones guardadas en un SQLite local aparte de las velas (`data/practice/practice.db`).
- Servir los archivos estáticos del build del cliente, si existen.
- Los tests sin red y sin la caché real.
- (Parte 5) El contrato compartido con el cliente en `src/practice/contract.ts`.

**Queda afuera:**

- **Señales, decisiones y simulación** (TB-47), **métricas** (TB-48) y **modo en vivo** (TB-50). Se deja el lugar en el contrato y en el modelo (sección 8), pero no se implementan.
- **El cliente:** las pantallas son del designer de frontend; la estructura, el build y la librería de gráficos, del arquitecto de frontend. Acá solo se propone cómo se sirve y cómo se conecta en desarrollo.
- **La vela de 1h en formación** (armada con las de 15m ya cerradas). No mira el futuro, pero no hace falta hoy (decisión 5).
- **Volumen:** no se manda. La estrategia no lo usa y su nivel delata la época (decisión 3).
- **Otros pares y otras estrategias:** solo BTCUSDT y la tendencia de 1h.
- **Ninguna conexión a Binance:** el panel lee solo la caché local. Sin API key, sin endpoints `TRADE` (regla 1).
- **El backtest no cambia:** el panel solo **lee** `intraday-data.ts`, `hourly.ts` e `indicators/`; no toca ningún archivo del backtest.
- **La cabecera `Content-Security-Policy`** en los estáticos (pedido 7 del cliente, opcional y no aprobado): no entra en la parte 5. Es una línea en `static.ts` si el CEO la quiere.

## Referentes

Investigación: [`docs/research/2026-12-11-panel-replay-referentes-y-graficos.md`](../research/2026-12-11-panel-replay-referentes-y-graficos.md).

| De los referentes | En este diseño | Por qué |
| --- | --- | --- |
| Avanzar de a una vela, reproducir con velocidad (TradingView, FX Replay) | **Tomado:** `advance` con `count` de 1 a N velas de 15m o 1h. "Reproducir" es el cliente llamando a `advance` a su ritmo | Estándar de hecho. El servidor no necesita un reloj propio ni un websocket para eso |
| Barra aleatoria / saltar a fecha | **Adaptado:** el punto lo sortea el servidor y el CEO no elige fecha | La fecha tiene que quedar oculta |
| Fecha oculta (TradesViz Daily Drill, hasta terminar) | **Agregado:** el tiempo de sesión (sección 3) y la revelación al terminar (`finish`) | Contra el sesgo de retrospectiva. Es mitigación: el nivel de precio y la forma de BTC pueden delatar la época (decisión 2) |
| Ocultar el futuro | **Tomado y reforzado:** el servidor nunca manda velas posteriores al cursor; no alcanza con ocultarlas en pantalla | Lo pide la investigación y es la regla dura del encargo |
| Indicadores calculados por la librería de gráficos (KLineChart) | **Descartado:** se calculan en el servidor y el cliente solo dibuja series | Regla 7: la línea en pantalla es exactamente el valor con que decide la estrategia |
| `update()` de a una vela (Lightweight Charts) | **Tomado en el contrato:** `advance` devuelve solo las velas nuevas con sus indicadores, para que el cliente haga `update()` por serie | La investigación lo recomienda sobre recalcular la serie entera |
| Parada en la señal, diario con etiquetas, comparación contra todas las señales | **Para TB-47 y TB-48:** el contrato ya tiene el campo `stop` y el modelo deja lugar para las decisiones | Fuera del alcance de TB-46 |
| Cuentas, nube, multiusuario | **Descartado** | Un solo usuario, local, sin login |

## Opciones

### 1. Biblioteca HTTP

| Opción | Ventajas | Desventajas | Costo |
| --- | --- | --- | --- |
| **A. `node:http` con un enrutador propio de unas pocas rutas** (recomendada) | Sin dependencias nuevas. Son 5 rutas JSON y archivos estáticos: el enrutador es una tabla de `método + patrón` | Validación de cuerpo, límite de tamaño, tipos de contenido y estáticos a mano (unas 150 líneas) | Bajo |
| B. Una dependencia chica (Hono, Fastify) | Enrutador, estáticos y manejo de cuerpo hechos | Dependencia nueva (decisión del CEO) para 5 rutas locales | Bajo, más mantenimiento de una dependencia |

**Recomiendo A.** La prueba de borrarlo: sin el framework, lo que reaparece es un enrutador de 5 entradas y un servidor de estáticos con una sola carpeta, y los dos se prueban por su interfaz. No justifica una dependencia.

### 2. Endpoints REST o websocket

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| **A. REST JSON** (recomendada) | El cliente manda: avanza cuando el CEO toca o cuando su temporizador de "reproducir" lo pide. Cada pedido es una respuesta, fácil de probar y de reintentar | "Reproducir" rápido son muchos pedidos chicos (en local, sin costo) |
| B. Websocket (`ws` ya está instalada) | Empujar velas a velocidad fija | El servidor necesitaría un reloj por sesión y manejar pausa, velocidad y reconexión. Nada lo pide: los datos no llegan solos, los pide el CEO |

**Recomiendo A.** En TB-50 (modo en vivo) las velas sí llegan solas; ahí se evalúa sumar un canal de eventos (por ejemplo Server-Sent Events, también con `node:http`), sin cambiar estos endpoints.

### 3. Cómo se ocultan los tiempos

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| A. Índice de vela (`0, 1, 2…`) por temporalidad | Simple | Las velas de 15m y de 1h no se alinean entre sí; cada vela de 1h tendría que traer a qué índice de 15m corresponde. Un hueco de datos desaparece y deforma la escala |
| **B. Tiempo de sesión: `t = época ficticia + (openTime − ancla) ÷ 1000`, en segundos** (recomendada) | Mantiene las distancias reales: una vela de 1h tiene el mismo `t` que su primera vela de 15m, y el cliente dibuja las dos con la misma escala. Lightweight Charts lo acepta como tiempo UTC en segundos. El ancla es la medianoche de Asunción del día de inicio (decisión 1 del CEO): la fecha queda oculta y `hh:mm` es la hora real de Asunción | Un hueco de datos se ve como un salto (podría delatar una caída conocida de Binance; son pocos y cortos) |
| C. Desplazar el tiempo real por un múltiplo de días al azar | Conserva la hora del día real | Delata la hora; si el desplazamiento no es múltiplo de 7, cambia el día de la semana sin ocultarlo del todo |

**Recomiendo B**, con el ancla en la **medianoche de Asunción del día de inicio** (decisión 1 del CEO: la hora de Asunción se ve, la fecha no). Con la época ficticia a las 00:00 UTC, `hh:mm` del tiempo de sesión es la hora real de Asunción. La hora de verano de Asunción (hasta 2024) hace que, en una sesión que cruza el cambio, `t mod 86400` se corra una hora: por eso la parte 5 suma `m` (sección 9.1), que es exacto siempre, y el cliente rotula con `m`, no con `t`.

### 4. Dónde se guardan las sesiones

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| A. Tablas nuevas dentro de `data/candles/candles.db` | Un solo archivo | Mezcla datos que se regeneran (la caché se puede borrar y volver a bajar) con datos que no (las decisiones del CEO). Un `rm` de la caché las borra |
| **B. Archivo aparte, `data/practice/practice.db`, con `better-sqlite3`** (recomendada) | La caché sigue siendo descartable. Las sesiones se respaldan copiando un archivo. Sin dependencias nuevas | Dos archivos SQLite |
| C. Neon | Se comparte entre máquinas | El encargo lo descarta, y cada avance sería una escritura con cuota de cómputo |

**Recomiendo B.** `data/` ya está en `.gitignore`.

### 5. Indicadores en el servidor o en el cliente

**Recomiendo el servidor**, sin alternativa razonable: la tendencia decide con ventanas fijas (1000 velas de 1h, 200 de 15m; diseño de TB-43, opción 2). Para que la línea que ve el CEO sea la que ve la estrategia, el valor en la vela `i` se calcula sobre la misma ventana que termina en `i`, con las mismas funciones. En el cliente habría que duplicar los indicadores en otro lenguaje de build y mandarle las 1000 velas de historia, que son velas que el CEO no debería necesitar.

## Diseño propuesto

```
data/candles/candles.db ──(una vez, al arrancar)──► backtest/intraday-data.ts  loadIntradayData ──► IntradayData (en memoria, inmutable)
                                                                                                         │
pnpm practice ─► commands/practice.ts ─► practice/server.ts (node:http, 127.0.0.1)                        │
                                            │  /api/*  ─► practice/http.ts  handle(request) ─────────────┤
                                            │                 │ valida con practice/contract.ts (Zod)     │
                                            │                 ├─► practice/session.ts  createSession / advanceSession / sessionView
                                            │                 │        └─► practice/indicators.ts (readHourlyTrend, rsi, atr, ema) ◄┘
                                            │                 └─► practice/store.ts  (data/practice/practice.db)
                                            └  /*      ─► practice/static.ts  (build del cliente, si existe)

web/ (cliente) ──importa── practice/contract.ts (solo zod: tipos y esquemas compartidos)
```

**Nombres.** El concepto es **panel de práctica** y cada recorrido es una **sesión de práctica** (glosario). La carpeta es `src/practice/` y el comando `pnpm practice`. No se usa "replay" en el código: `src/tracking/replay.ts` y el log `paper_replay` ya llaman así a la re-corrida del modo papel, y confundirlos sería fácil. En los textos al CEO se puede decir "replay" como sinónimo de uso (decisión 6).

### 1. Configuración: `src/config/practice.ts`

Zod `strictObject`, cada valor explicado, `parsePracticeConfig`. Ninguno entra en la foto del papel (el hash de `dev-start.hash-pin.test.ts` no cambia).

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `symbol` | `'BTCUSDT'` | Único par del panel |
| `rangeFrom` | `'2021-01-01'` | Primer "ahora" posible de una sesión (UTC) |
| `rangeTo` | `null` | Último "ahora" posible; `null` = fin de la caché menos `minRunwayDays` |
| `minRunwayDays` | 30 | Días de datos que tiene que haber después del inicio, para que la sesión tenga recorrido |
| `initialHistoryDays` | 20 | Días visibles antes del inicio (el calentamiento a la vista del documento de la estrategia, paso 5; decisión 7) |
| `stepInterval` | `'15m'` | Paso mínimo del cursor: la decisión de la tendencia es en cada cierre de 15m |
| `maxAdvance` | `{ '15m': 672, '1h': 168 }` | Tope de velas por pedido de `advance` (7 días) |
| `stateCandleLimit` | 3000 | Tope de velas por temporalidad en `GET` de una sesión (las más nuevas) |
| `maxStartAttempts` | 50 | Sorteos antes de rendirse si los puntos caen en huecos |
| `fakeEpochSeconds` | `946684800` | Época ficticia del tiempo de sesión (2000-01-01 00:00 UTC) |
| `anchorTimeZone` | `'America/Asuncion'` | Zona del ancla y del minuto del día `m` |
| `port` | 4646 | Puerto; el comando lo cambia con `--port` |
| `storePath` | `'data/practice/practice.db'` | Archivo de las sesiones |
| `staticDir` | `'web/dist'` | Carpeta del build del cliente (la confirma el arquitecto de frontend) |

Los indicadores usan `defaultHourlyRegimeConfig` y `defaultTrendPullbackConfig` tal cual: si cambian, cambian igual en el panel y en la estrategia.

### 2. La sesión: `src/practice/session.ts` (pura)

Es el módulo profundo del panel: el sorteo, el cursor, el corte en el presente, la máscara de tiempo y los indicadores quedan detrás de tres funciones. Sin red, sin base, sin reloj; el azar entra por parámetro.

```ts
interface PracticeSession {
  id: string;                 // UUID al azar: no deriva de ninguna fecha
  symbol: string;
  status: 'open' | 'finished';                 // parte 5: suma 'discarded'
  /** Secretos: nunca salen en una respuesta mientras la sesión esté abierta. ms UTC. */
  startTime: number;          // primer "ahora" (cierre de 15m)
  cursorTime: number;         // "ahora" actual: la última vela de 15m visible cierra exactamente acá
  anchorTime: number;         // medianoche de Asunción del día de inicio (ms UTC); es la que va a la época ficticia
  step: number;               // pasos de 15m avanzados desde el inicio (control de concurrencia)
  createdAt: number;          // reloj real de la máquina (no es dato de mercado)
  finishedAt: number | null;  // parte 5: también es la hora del descarte
  // parte 5: seq (número de sesión), lo asigna el store
}

function createSession(data: IntradayData, config: PracticeConfig, deps: { random: () => number; newId: () => string; now: number }):
  { ok: true; session: PracticeSession } | { ok: false; code: 'NO_VALID_START' };
  // parte 5: suma `seen` (tramos ya vistos) a los parámetros, sección 9.7

function advanceSession(session: PracticeSession, data: IntradayData, config: PracticeConfig, request: { count: number; timeframe: '15m' | '1h' }):
  { session: PracticeSession; delta: SessionDelta };

function sessionView(session: PracticeSession, data: IntradayData, config: PracticeConfig): SessionView;
```

**Sorteo del inicio (`createSession`):**

1. Rango: `[rangeFrom + initialHistoryDays, fin de datos − minRunwayDays]`, en cierres de 15m.
2. `T = rangoDesde + floor(random() × cantidad de cierres) × 15m`.
3. Es válido si en `T` la ventana de 1h (`windowCandles` = 1000) y la de 15m (`entryWindowCandles` = 200) están completas y sin huecos (con los `starts` de `IntradayData`, igual que `windowOf` del motor) y la última vela de 1h cerrada en `T` es la del último cierre de hora. Así el primer cuadro ya tiene todos los indicadores.
4. Si no es válido, se vuelve a sortear, hasta `maxStartAttempts`. Si ninguno sirve: `NO_VALID_START`.
5. `anchorTime` = la medianoche de Asunción del día de `startTime` (decisión 1 del CEO).

El sorteo es uniforme en el tiempo. No se elige por régimen: eso sería mirar el futuro del punto. La parte 5 le quita los tramos ya vistos (sección 9.7).

**Avance (`advanceSession`):**

- `timeframe: '15m'`: el cursor pasa al `count`-ésimo cierre de 15m siguiente.
- `timeframe: '1h'`: el cursor pasa al `count`-ésimo cierre de hora siguiente (si está a mitad de hora, el primero es el cierre de esa hora).
- Nunca pasa del último cierre de 15m de los datos. Si se recorta, el `delta` lleva `stop: { reason: 'end_of_data' }`.
- Un hueco de datos no frena el avance: el cursor sigue en el reloj y simplemente no hay velas nuevas en ese tramo.
- `step` suma los pasos de 15m realmente avanzados.

**El corte en el presente.** Toda vela que sale cumple `openTime + intervalo ≤ cursorTime`: solo velas cerradas (regla 4) y nada posterior al "ahora". Una vela de 1h aparece recién cuando su hora cerró, aunque el cursor esté en un cierre de 15m de mitad de hora. Esa condición se aplica en **un solo lugar** (`visibleRange(series, desde, cursorTime)`), que usan `sessionView` y `advanceSession`.

**Lo que devuelve, siempre ya enmascarado** (forma de las partes 1 a 3; la parte 5 la pasa a `contract.ts` con los campos nuevos, ver la sección 9 y "API"):

```ts
interface Bar { t: number; o: number; h: number; l: number; c: number; indicators: Indicators }

interface SessionView {
  id: string; status: 'open' | 'finished'; symbol: string; step: number;
  candles: { '15m': Bar[]; '1h': Bar[] };       // de la más vieja a la más nueva, a lo sumo stateCandleLimit cada una
  truncated: { '15m': boolean; '1h': boolean }; // true si hay velas visibles más viejas que no se mandaron
  atEnd: boolean;                               // el cursor llegó al final de los datos
  indicatorSettings: IndicatorSettings;
  reveal: Reveal | null;                        // solo con status 'finished'
}

interface SessionDelta {
  step: number;
  appended: { '15m': Bar[]; '1h': Bar[] };      // solo las velas que cerraron en este avance
  stop: { reason: 'end_of_data' } | null;       // TB-47 suma 'signal'
}

interface Reveal { startedAt: string; endedAt: string; firstVisibleAt: string }   // ISO 8601 UTC
```

### 3. Tiempo de sesión

- `t = fakeEpochSeconds + (openTime − anchorTime) ÷ 1000`, entero en segundos. Lo calcula una sola función, `toSessionTime`, que solo usan `sessionView` y `advanceSession`.
- Las velas de 15m y de 1h comparten la escala: la vela de 1h de una hora tiene el `t` de su primera vela de 15m.
- `anchorTime` es la medianoche de Asunción del día de inicio, así que el `hh:mm` del eje (leído en UTC sobre la época ficticia) es la hora real de Asunción **mientras no se cruce un cambio de horario**. La fecha ficticia no dice ni el día ni el día de la semana. El cliente muestra solo la hora y la toma de `m` (parte 5, sección 9.1), nunca la fecha ficticia.
- Las respuestas no llevan ningún otro tiempo de mercado: ni `openTime`, ni `closeTime`, ni fechas en texto. `createdAt` de la lista es la hora real en que el CEO creó la sesión (hoy), que no dice nada del mercado.
- Al terminar (`finish`), `reveal` da las fechas reales en ISO 8601 UTC; el cliente las muestra en `America/Asuncion`.

### 4. Indicadores: `src/practice/indicators.ts` (pura)

El valor en la vela `i` es **el que la estrategia ve en `i`**, con su misma ventana fija y sus mismas funciones:

| Temporalidad | Clave | Cómo se calcula |
| --- | --- | --- |
| 1h | `emaFast`, `emaSlow`, `adx` | `readHourlyTrend(candles1h[i − 999 .. i], defaultHourlyRegimeConfig)` |
| 15m | `rsi`, `atr` | último valor de `rsi(cierres)` y de `atr(velas)` de `src/indicators/` sobre `candles15m[i − 199 .. i]`, con los períodos de `defaultTrendPullbackConfig` (lo mismo que `planTrendPullback`) |
| 15m | `emaFast`, `emaSlow` | **Solo de pantalla** (decisión 3 del CEO; la estrategia no las usa): último valor de `ema(cierres)` de `src/indicators/` sobre las 1000 velas de 15m que terminan en `i`, con los períodos 50 y 200 de `defaultHourlyRegimeConfig`. Con 800 pasos después del arranque, la EMA 200 queda estable (el mismo razonamiento de la ventana de 1h en TB-43). Ya programado en la parte 1 |
| 15m (interno) | `hourlyEmaFast`, `hourlyEmaSlow`, `hourlyAdx` | la lectura de 1h de la **última vela de 1h cerrada** al cierre de esa vela de 15m: es exactamente la que usa la decisión de 15m. `indicators.ts` las sigue calculando (las usa el sorteo para validar el inicio y el test de regla 7), pero desde la parte 5 **no salen en la respuesta**: ninguna pantalla las dibuja (pedido 1 del cliente) y TB-47 manda la lectura de 1h dentro de la señal |

- Si la ventana no está completa o cruza un hueco, el valor es `null` (el cliente deja el hueco en la línea). El sorteo del inicio garantiza que las velas desde el inicio tienen valor; las del calentamiento visible pueden tener `null` solo si hubo un hueco.
- **Memo:** como los datos no cambian mientras corre el servidor, la lectura de 1h por índice se guarda en un `Map` (como mucho unas 53.000 lecturas, pocos MB). El RSI, el ATR y las EMA de 15m se calculan por vela.
- **Costo estimado:** el estado inicial (unas 1.920 velas de 15m y 480 de 1h) tarda del orden de 50 a 150 ms la primera vez; un avance de 672 velas, del orden de 50 ms.
- Además, la vista lleva `indicatorSettings` con los períodos y niveles (EMA 50 y 200, ADX 14 con 20 y 25, RSI 14 con 40 y 60, ATR 14), sacados de las mismas configuraciones, para que el cliente rotule y dibuje las líneas de nivel sin repetir números.

### 5. Las sesiones guardadas: `src/practice/store.ts`

```ts
openPracticeStore(path: string): PracticeStore            // ':memory:' en los tests
store.insert(session, configJson) / store.get(id) / store.getOpen() / store.update(session, expectedStep) / store.list({ limit, before, status })
// parte 5: insert devuelve la sesión con su seq; se suma store.seenSpans()
```

- Archivo `data/practice/practice.db` (crea la carpeta), `better-sqlite3`, sincrónico.
- **Esquema versionado** con `PRAGMA user_version`: una lista ordenada de pasos que se aplican al abrir dentro de una transacción. Las partes 1 a 3 tienen el paso 1; la parte 5 suma el paso 2 (sección 9.4). Un archivo con una versión más nueva que la del código no se abre (error claro).
- **Una sola abierta:** índice único parcial `WHERE status = 'open'`; `insert` de una segunda abierta devuelve `OPEN_SESSION_EXISTS`.
- `update(session, expectedStep)` hace `UPDATE … WHERE id = ? AND step = ?` y devuelve si cambió una fila: si no, es un conflicto (409). Así dos pestañas o un doble clic no avanzan dos veces.
- Se escribe en cada `create`, `advance`, `finish` y `discard` (una fila, microsegundos). No es Neon: no hay cuota que cuidar.

### 6. El servidor: `src/practice/http.ts`, `server.ts` y `static.ts`

**`http.ts`**: `handle(request, deps) → response`, donde `request = { method, path, query, headers, body }` y `response = { status, body }`. No sabe de sockets: los tests lo llaman directo. `deps = { data, config, store, random, newId, now, logger }`.

- Tabla de rutas `método + patrón`. Ruta sin método: 405. Sin ruta: 404.
- Cada cuerpo y query se valida con Zod (`strictObject`); si no pasa, 400 `INVALID_REQUEST` con el detalle de Zod resumido (sin trazas). Desde la parte 5, los esquemas de pedidos y respuestas viven en `contract.ts`.
- Formato de error único: `{ "error": { "code": "...", "message": "..." } }` (con `sessionId` en `OPEN_SESSION_EXISTS`). El `code` en inglés y estable; el `message` en español para el CEO.
- Un error no esperado se registra con Pino (con la ruta y el id de sesión) y sale 500 `INTERNAL_ERROR` sin detalle.

**`server.ts`**: `startPracticeServer({ port, handle, staticDir, logger }) → { close, port }`.

- `server.listen(port, '127.0.0.1')`. Nunca `0.0.0.0`, ni `localhost` (puede resolver a `::1` o, con un `hosts` raro, a otra interfaz).
- **Cabecera `Host`:** solo `127.0.0.1:<puerto>` o `localhost:<puerto>`; si no, 421 `MISDIRECTED_REQUEST`. Corta el DNS rebinding (una página de internet que resuelve su dominio a 127.0.0.1).
- **Pedidos que escriben (`POST`):** exigen `Content-Type: application/json` (si no, 415) y, si viene `Origin`, que sea `http://127.0.0.1:<puerto>` o `http://localhost:<puerto>` (si no, 403 `FORBIDDEN_ORIGIN`). No se mandan cabeceras CORS: otra página no puede leer respuestas ni mandar JSON sin un preflight que falla.
- Cuerpo de hasta 16 KB (si no, 413). Cabeceras de seguridad básicas en todo: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` en `/api`.
- Un log por pedido (`practice_request`: método, ruta sin query, estado, ms). Nada de datos de la sesión en el log más que el id.

**`static.ts`**: sirve `staticDir` si existe.

- `GET` o `HEAD` fuera de `/api`. La ruta se decodifica, se normaliza y se resuelve contra `staticDir`; si el resultado no queda **dentro** de `staticDir` (`..`, `%2e%2e`, rutas absolutas, barras invertidas), 404. Nunca se sigue un enlace simbólico fuera de la carpeta (`realpath` y la misma comprobación).
- Tipos de contenido por una tabla fija (`.html`, `.js`, `.css`, `.svg`, `.png`, `.ico`, `.json`, `.woff2`, `.map`); el resto, `application/octet-stream`.
- Una ruta sin extensión que no existe devuelve `index.html` (aplicación de una página). Sin build, la raíz responde una página mínima que dice que falta el build del cliente y cómo armarlo.

**Cómo se sirve el cliente** (el diseño del cliente lo confirmó: `web/`, Vite, proxy de `/api` en desarrollo):

- **Uso normal:** `pnpm practice` sirve la API y el build del cliente desde el mismo origen (`http://127.0.0.1:4646`). Sin CORS, sin otro proceso.
- **Mientras se programa el cliente:** el servidor de desarrollo del cliente corre aparte y reenvía `/api` a `http://127.0.0.1:4646` con su proxy, reescribiendo `Host` y `Origin` a los del servidor. El navegador ve un solo origen. El servidor de desarrollo del cliente también escucha solo en 127.0.0.1.

### 7. El comando: `src/commands/practice.ts`

`pnpm practice [--port <n>]` (script `tsx src/commands/practice.ts`, sin `--env-file`: no lee secretos).

1. Lee la configuración y los argumentos (`practice-args.ts`; `--port` entre 1024 y 65535; cualquier otra opción da error).
2. Abre la caché de velas, llama a `loadIntradayData` con `from = rangeFrom − initialHistoryDays`, `to` = fin de la caché, y la configuración de la tendencia y del régimen de 1h (para traer la historia de 15m y 1h). La cierra. Si faltan datos, sale el error de siempre con el comando `candles:sync` o `funding:sync` a correr, y termina en 1.
3. Abre el store, arranca el servidor y loguea `practice_ready` con la URL (`http://127.0.0.1:<puerto>`), el rango sorteable y el tiempo de carga. Si el puerto está ocupado, lo dice y termina en 1.
4. Ctrl+C o SIGTERM: cierra el servidor y el store y termina en 0.

**Arranque estimado:** unas 900.000 velas (con las de 5m, que TB-47 necesita) en 3 a 8 s y 200 a 300 MB de memoria, lo mismo que mide TB-44. Se carga una sola vez.

**Regla 1:** el comando y `src/practice/` no importan `src/exchange/` (salvo `exchange/types.js`, que son tipos) ni el SDK. Se fija con una regla `no-restricted-imports` de ESLint para `src/practice/**` y `src/commands/practice.ts`. `contract.ts` además solo puede importar `zod` (lo compila también el `tsconfig` del cliente).

### 8. Lugar para los siguientes

No se implementa en TB-46, pero el diseño lo deja a un paso:

- **TB-47 (señales y decisión).**
  - `SessionDelta.stop` suma `{ reason: 'signal', signal }`, con el plan enmascarado (lado, precio de referencia, stop, objetivo, cantidad, R, contexto sin fechas, y la hora de la señal como `m`). `advance` se detiene en la primera señal sin decidir.
  - Un endpoint nuevo `POST /api/sessions/:id/decisions` (`take` o `skip`, etiquetas de motivo y nota) y una tabla `practice_decisions` (**paso 3** de `user_version`; el paso 2 es el de la parte 5), con la sesión, el `decidedAt` real (secreto), la acción, las etiquetas y la nota. Su forma entra en `contract.ts`.
  - **Simulación con el núcleo de TB-44:** una estrategia "decidida por el CEO" que envuelve la de la tendencia: su `decide` llama al `decide` de la tendencia y, si hay entrada, mira la decisión guardada para ese `decidedAt` (`take` → entrada; `skip` → nada, contado como `ceo_skipped`). Se corre `runIntradayBacktest(data, { period: { from: startTime, to: cursorTime } }, estrategiaDecidida)`. Como el período termina en el cursor, el núcleo no puede usar nada posterior, y la operación se ve recién cuando el cursor pasa su cierre. Una operación que el núcleo cierra con `end_of_data` en el cursor se muestra como **abierta**, con su marca a mercado.
  - TB-47 tiene que pedir a TB-44 que la estrategia de la tendencia quede exportada como `IntradayStrategy` (hoy el diseño la deja adentro de `intraday-engine.ts`) y medir si re-correr desde el inicio en cada avance alcanza (estimado: decenas a cientos de ms en sesiones de meses) o si hace falta un memo de la lectura de 1h en el núcleo.
- **TB-48 (métricas):** "todas las señales" es `runTrendBacktest` sobre el mismo período de la sesión, y "las del CEO" la corrida decidida. Las dos salen como `ClosedTrade` y se comparan con `metrics/`. Las sesiones descartadas no entran.
- **TB-50 (en vivo):** la sesión ya recibe los datos por parámetro. En vivo, la fuente es el feed de `src/market/` (velas cerradas) en lugar de la caché, el cursor es la última vela cerrada y no hay máscara. Ahí sí puede convenir un canal de eventos para empujar las velas nuevas. Se diseña en TB-50.

### 9. Pedidos del cliente (parte 5)

Son los "Pedidos al backend" 1 a 5 del diseño del cliente y la opción B de su decisión 1, aprobados por el CEO. Ninguno agrega una fecha real a una respuesta de una sesión abierta.

#### 9.1. Minuto del día en Asunción en cada vela (`m`)

- Cada `Bar` (15m y 1h) suma `m`: el minuto del día en `America/Asuncion` de la **apertura** de la vela, entero de 0 a 1439 (múltiplo de 15 en 15m y de 60 en 1h). Es la misma vela que `t`: una vela de 15m que abre a las 23:45 tiene `m = 1425`.
- Se calcula en `session.ts`, en `toBars`, con la base IANA del runtime: `m = ((openTime + desfase(openTime)) mod 1 día) ÷ 60000`, con el `zoneOffsetMs` que ya existe para el ancla.
- **Costo:** hoy `zoneOffsetMs` crea un `Intl.DateTimeFormat` en cada llamada. Para 2.400 velas por estado eso son decenas de ms. Se cambia a **un formateador reusado** y un **memo del desfase por hora UTC** (`Map<floor(openTime ÷ 1 h), desfase>`): en Asunción el desfase solo cambia en un borde de hora, así que el memo es exacto. Como mucho unas 53.000 entradas, pocos KB por mil.
- Es exacto en todo el período, con el horario de verano de Paraguay hasta 2024 y la hora fija UTC−3 desde octubre de 2024. En el día del cambio, `m` salta una hora (pista leve de la estación, que el designer ya aceptó).
- `t` no cambia: sigue anclado a la medianoche de Asunción del día de inicio. El cliente usa `t` para la escala y `m` para rotular.
- `toSessionTime` sigue siendo el único camino de `openTime` hacia `t`; `m` sale de una sola función (`minuteOfDay`), también solo usada por `toBars`.

#### 9.2. EMA 50/200 de 15m en la respuesta

`indicators.ts` ya las calcula (sección 4). La parte 5 solo asegura que el contrato las traiga: `Bar15m.indicators = { rsi, atr, emaFast, emaSlow }` y `Bar1h.indicators = { emaFast, emaSlow, adx }`, con claves explícitas (no `Record<string, …>`). `toBars` arma exactamente esas claves; las `hourly*` quedan internas.

#### 9.3. `startBarT`

`SessionView.startBarT = toSessionTime(startTime − 15m)`: el `t` de la vela de 15m que cierra en el inicio (la "vela 0"). El cliente numera las velas con `(t − startBarT) ÷ 900` y pone el marcador "Inicio". Va siempre, aunque esa vela haya quedado fuera de las `stateCandleLimit` mandadas.

#### 9.4. `seq`, el número de sesión

- 1, 2, 3… en el orden de creación, nunca se reusa (una descartada conserva el suyo). Va en `SessionView` y en cada ítem de la lista.
- Lo asigna el store al insertar, dentro de la misma transacción: `COALESCE(MAX(seq), 0) + 1`. `createSession` no lo conoce: devuelve la sesión sin `seq` (`NewPracticeSession = Omit<PracticeSession, 'seq'>`) y `store.insert(session, configJson)` devuelve `{ ok: true; session: PracticeSession }` con el `seq`.
- **Paso 2 del esquema** (junto con el estado `discarded` de 9.5, porque SQLite no cambia un `CHECK` sin rehacer la tabla): crear `sessions_v2` con `seq INTEGER NOT NULL UNIQUE`, `repeated INTEGER NOT NULL DEFAULT 0` (sección 9.7) y `CHECK (status IN ('open','finished','discarded'))`, copiar las filas asignando `seq` por `created_at, id` ascendente, borrar `sessions`, renombrar, y volver a crear los dos índices. Todo en la transacción de `migrate`. No pierde ni transforma datos (solo agrega el número): no requiere decisión del CEO.

#### 9.5. Descartar: `POST /api/sessions/:id/discard`

- Pasa una sesión **abierta** a `discarded`, con `finishedAt` = hora real de la máquina. Libera el lugar de "una sola abierta" (decisión 12). No da `reveal`: el CEO no ve la fecha de un tramo que abandonó.
- Su tramo cuenta como visto para no repetirlo (9.7).
- Respuesta 204 sin cuerpo (el cliente espera `void`). Descartar una ya descartada: 204 (idempotente). Descartar una terminada: 409 `SESSION_FINISHED`. Inexistente: 404.
- Usa `store.update(session, session.step)` como `finish`: si la sesión avanzó entre la lectura y la escritura, 409 `SESSION_STEP_MISMATCH`.
- **`OPEN_SESSION_EXISTS`** no sale de `discard` (descartar nunca crea una abierta): sigue saliendo solo de `POST /api/sessions`, como ya está programado, con `error.sessionId`. El cliente lo resuelve así: ve la abierta en la lista, pide confirmación, llama a `discard` y después a `POST /api/sessions`.
- Sobre una descartada: `GET` devuelve la vista con `status: 'discarded'` y `reveal: null`; `advance` y `finish` dan 409 `SESSION_DISCARDED` (código nuevo; el cliente lo trata como el error general o vuelve al inicio).
- La lista acepta `status=discarded` en el filtro.

#### 9.6. El contrato compartido: `src/practice/contract.ts`

- Esquemas Zod, todos `strictObject`, y los tipos inferidos (`z.infer`): `bar15m`, `bar1h`, `indicatorSettings`, `reveal`, `sessionView`, `sessionDelta`, `sessionListItem`, `sessionList`, `apiError`, y los de pedidos (`advanceBody`, `emptyBody`, `listQuery`), que hoy están dentro de `http.ts` y se mudan acá. Solo importa `zod`.
- `session.ts` deja de declarar `Bar`, `SessionView`, `SessionDelta` y `Reveal`: los importa como tipos de `contract.ts`. `http.ts` valida los pedidos con esos esquemas. El cliente parsea las respuestas con los mismos.
- `strictObject` en las respuestas tiene un efecto buscado: si alguien agrega a una respuesta un campo que no está en el contrato (por ejemplo un `openTime`), el test de esquema falla.
- `apiError`: `{ error: { code: string, message: string, sessionId?: string | null } }`.
- `stop` queda como unión discriminada por `reason` con un solo miembro (`end_of_data`); TB-47 suma `signal`.

#### 9.7. Sin repetir tramos (decisión 2 del CEO)

No estaba en los pedidos del cliente ni en las partes 1 a 3, pero es una decisión aprobada y el descarte depende de ella ("su tramo cuenta como visto"). Va en la parte 5 porque toca los mismos archivos; si el PM prefiere, se separa en una parte 6 de dos o tres archivos.

- **Tramo visto** de una sesión (de cualquier estado): `[startTime − initialHistoryDays, cursorTime]`, en ms reales. `store.seenSpans()` devuelve los de todas las sesiones (una consulta, decenas de filas).
- `createSession(data, config, deps, seen)`: un inicio `T` es elegible si su tramo inicial `[T − initialHistoryDays, T + minRunwayDays]` no se cruza con ningún tramo visto. El sorteo es **uniforme entre los cierres elegibles**: se restan del rango los intervalos prohibidos, se cuenta lo que queda y se elige un índice al azar (sin rechazar a ciegas, que fallaría cuando quede poco libre). Después sigue la validación de huecos con sus reintentos.
- **Decidida por el CEO (2026-12-11): opción B.** Si no queda nada elegible, no se corta: se sortea uniforme entre **todos** los cierres del rango (con la misma validación de huecos) y la sesión se crea con `repeated: true`. `repeated` es un dato de la sesión: se guarda (columna `repeated INTEGER NOT NULL DEFAULT 0`, parte del paso 2 del esquema), va en `SessionView` y en cada ítem de la lista, y TB-48 y TB-49 la excluyen de la medición. `createSession` devuelve la sesión con `repeated` ya resuelto.
- `NO_VALID_START` queda solo para cuando ningún sorteo cae en un punto sin huecos (aun sin restricción de tramos).
- **Consecuencia:** cada sesión ocupa al menos unos 50 días (20 de historia + 30 de recorrido mínimo, más lo que se avance). En unos 2.150 días de 2021 a fines de 2026 entran del orden de **30 a 40 sesiones sin repetir**; después las nuevas salen marcadas como repetidas (decisión 9).
- Una sesión repetida cuenta como vista igual que las demás.
- Si el CEO avanza una sesión hasta entrar en un tramo que vio en otra, no se frena: la regla es que el **inicio** no repita.

## API

Todo JSON, en `http://127.0.0.1:<puerto>`. Un solo usuario, sin login: **quién lo usa** es siempre el cliente del panel servido desde el mismo origen. Los esquemas exactos están en `src/practice/contract.ts` (parte 5). Errores comunes a todos: 400 `INVALID_REQUEST`, 403 `FORBIDDEN_ORIGIN`, 413 `BODY_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 421 `MISDIRECTED_REQUEST`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 500 `INTERNAL_ERROR`.

**`SessionView`** (parte 5 en negrita):

```ts
{
  id: string; seq: number;                       // **seq**
  repeated: boolean;                             // **tramo ya visto (decisión 9, opción B)**
  status: 'open' | 'finished' | 'discarded';     // **discarded**
  symbol: string; step: number;
  startBarT: number;                             // **t de la vela 0**
  candles: { '15m': Bar15m[]; '1h': Bar1h[] };
  truncated: { '15m': boolean; '1h': boolean };
  atEnd: boolean;
  indicatorSettings: IndicatorSettings;
  reveal: { firstVisibleAt: string; startedAt: string; endedAt: string } | null;   // solo 'finished'
}
Bar15m = { t: number; m: number; o; h; l; c; indicators: { rsi; atr; emaFast; emaSlow } }   // cada indicador number | null; **m**
Bar1h  = { t: number; m: number; o; h; l; c; indicators: { emaFast; emaSlow; adx } }
```

### `POST /api/sessions`: crear una sesión

- **Entrada:** `{}` (cuerpo vacío o un objeto vacío; cualquier campo da 400). El par, el rango y el calentamiento salen de la configuración.
- **Salida:** 201, `SessionView` con `step: 0`, el calentamiento visible, `indicatorSettings`, `startBarT` y `seq`.
- **Errores:** 409 `OPEN_SESSION_EXISTS` con `error.sessionId` si ya hay una abierta (decisión 12); 503 `NO_VALID_START` si ningún sorteo cayó en un punto sin huecos (sin historia sin ver no falla: sale con `repeated: true`, 9.7).

### `GET /api/sessions`: listar sesiones (para retomar)

- **Entrada (query):** `limit` (1 a 50, por defecto 20), `before` (opcional, un `createdAt` en ms: página siguiente), `status` (opcional: `open`, `finished` o `discarded`).
- **Salida:** 200, `{ items: [{ id, seq, status, repeated, step, createdAt, finishedAt }], nextBefore: number | null }`, de la más nueva a la más vieja. `createdAt` y `finishedAt` son horas reales de la máquina, no del mercado.

### `GET /api/sessions/:id`: estado

- **Entrada:** `id` (UUID).
- **Salida:** 200, `SessionView`: las últimas `stateCandleLimit` velas visibles de cada temporalidad con sus indicadores. Con la sesión terminada, además `reveal`.
- **Errores:** 404 `SESSION_NOT_FOUND`.

### `POST /api/sessions/:id/advance`: avanzar N velas

- **Entrada:** `{ "fromStep": 120, "count": 1, "timeframe": "15m" }`. `fromStep` es el `step` que el cliente tiene; `count` es entero de 1 a `maxAdvance[timeframe]`; `timeframe` es `'15m'` o `'1h'`.
- **Salida:** 200, `SessionDelta` (`{ step, appended: { '15m': Bar15m[], '1h': Bar1h[] }, stop }`): el `step` nuevo, las velas que cerraron con sus indicadores, y `stop` (`end_of_data` o `null`). Si ya estaba al final, `appended` vacío y `stop: { reason: 'end_of_data' }`.
- **Errores:** 404 `SESSION_NOT_FOUND`; 409 `SESSION_STEP_MISMATCH` si `fromStep` no es el actual (doble clic u otra pestaña; el cliente pide el estado y sigue); 409 `SESSION_FINISHED`; 409 `SESSION_DISCARDED` (parte 5).
- **Idempotencia:** repetir el mismo pedido da 409 en lugar de avanzar dos veces.

### `POST /api/sessions/:id/finish`: terminar y revelar

- **Entrada:** `{}`.
- **Salida:** 200, `SessionView` con `status: 'finished'` y `reveal` (`firstVisibleAt`, `startedAt`, `endedAt`, en ISO 8601 UTC). Repetirlo devuelve lo mismo (idempotente).
- **Errores:** 404 `SESSION_NOT_FOUND`; 409 `SESSION_DISCARDED` (parte 5).

### `POST /api/sessions/:id/discard`: descartar (parte 5)

- **Entrada:** `{}`.
- **Salida:** 204 sin cuerpo. Repetirlo sobre una descartada: 204.
- **Errores:** 404 `SESSION_NOT_FOUND`; 409 `SESSION_FINISHED` si ya estaba terminada; 409 `SESSION_STEP_MISMATCH` si cambió mientras se descartaba.

**Ejemplo de vela de 15m (parte 5):**

```json
{ "t": 946857600, "m": 1260, "o": 43210.5, "h": 43300.0, "l": 43150.2, "c": 43280.1,
  "indicators": { "rsi": 41.2, "atr": 95.4, "emaFast": 43190.3, "emaSlow": 43020.8 } }
```

**Colección de Postman:** no aplica (el proyecto no usa colección de API). La guía `docs/practice.md` lleva ejemplos con `curl`.

## Datos

- **Neon:** sin cambios, sin migraciones.
- **Caché de velas:** sin cambios; solo se lee, una vez al arrancar.
- **`data/practice/practice.db` (nuevo, local, ignorado por git).** Tabla `sessions`; con el paso 2 de la parte 5, `user_version = 2`:

| Columna | Tipo | Qué es |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | UUID |
| `seq` | `INTEGER NOT NULL UNIQUE` | Número de sesión (paso 2) |
| `symbol` | `TEXT NOT NULL` | `BTCUSDT` |
| `status` | `TEXT NOT NULL CHECK (status IN ('open','finished','discarded'))` | `discarded` desde el paso 2 |
| `start_time` | `INTEGER NOT NULL` | Primer "ahora", ms UTC (secreto) |
| `cursor_time` | `INTEGER NOT NULL` | "Ahora" actual, ms UTC (secreto) |
| `anchor_time` | `INTEGER NOT NULL` | Ancla del tiempo de sesión, ms UTC (secreto) |
| `step` | `INTEGER NOT NULL DEFAULT 0` | Pasos de 15m |
| `config_json` | `TEXT NOT NULL` | La configuración del panel y de los indicadores al crearla (para que TB-48 sepa con qué reglas se jugó) |
| `created_at` | `INTEGER NOT NULL` | ms UTC, reloj de la máquina |
| `repeated` | `INTEGER NOT NULL DEFAULT 0` | 1 si el inicio se sorteó en un tramo ya visto (paso 2) |
| `finished_at` | `INTEGER` | ms UTC o null; también la hora del descarte |

Índices: `(created_at DESC, id DESC)` para la lista y el único parcial `(status) WHERE status = 'open'` (una sola abierta). TB-47 suma `practice_decisions` como paso 3.

- **Migración de datos existentes (paso 2):** rehace la tabla para cambiar el `CHECK` y agrega `seq` numerando las filas por `created_at, id`. No borra ni transforma datos.
- **Respaldo:** las sesiones viven en una sola máquina y no se sincronizan entre la Mac y WSL2. Si se pierde el disco, se pierden (decisión 4).

## Seguridad y costos

- **Regla 1:** sin Binance, sin API key, sin endpoints `TRADE`. Lo fija la regla de ESLint de la sección 7.
- **Reglas 4 y 5:** solo velas cerradas hasta el cursor, en un único punto (`visibleRange`), con tests de fuga (ver "Plan").
- **Regla 7:** los indicadores que usa la estrategia son las mismas funciones y ventanas; un test lo compara contra `planTrendPullback` y `readHourlyTrend`. Las EMA de 15m son solo de pantalla y no participan de ninguna decisión.
- **Regla 8:** el panel es práctica, no una prueba para decidir. Si más adelante (TB-48) sus números se usan para decidir algo, esa prueba sigue el protocolo de validación con su hipótesis escrita antes.
- **Exposición:** solo 127.0.0.1, `Host` verificado, `Origin` verificado en los `POST`, sin CORS, cuerpo limitado, estáticos encerrados en su carpeta. No hay secretos que proteger, pero sí las decisiones del CEO contra una página web maliciosa abierta en el mismo navegador.
- **`m` y la época:** `m` deja ver si un tramo tuvo un cambio de horario (antes de 2024), lo que da una pista de la estación. El CEO lo aceptó con la decisión 1-B del cliente.
- **Costos:** cero. Sin nube, sin Neon, sin dependencias nuevas en el backend (`node:http`, `better-sqlite3`, `zod` y `pino` ya están). Memoria del proceso: 200 a 300 MB mientras corre.

## Plan de implementación

Solo backend (y documentación). El cliente se programa contra la sección "API" y `contract.ts`. Cada parte deja `pnpm typecheck`, `pnpm lint` y los tests en verde y tiene hasta unos 8 archivos. **No depende de que TB-44 esté mergeado:** `loadIntradayData` recibe la configuración de la tendencia, que funciona igual antes y después de TB-44. TB-47 sí depende de TB-44.

**Parte 1: configuración, indicadores y sesión (puros).**
- `src/config/practice.ts` y `practice.test.ts` (valores por defecto, `rangeFrom` válido, topes).
- `src/practice/indicators.ts` y `indicators.test.ts`.
- `src/practice/session.ts` y `session.test.ts`.
- `src/practice/index.ts`.
- `tests/helpers/practice-data.ts`: arma un `IntradayData` sintético con `assembleIntradayData` (velas generadas de 15m y 1h coherentes, con un hueco opcional), o reusa `tests/helpers/intraday-scenarios.ts` si alcanza.

**Parte 2: el store.**
- `src/practice/store.ts` y `store.test.ts` (`:memory:` y un archivo temporal: crear, leer, actualizar con `expectedStep`, listar paginado, reabrir y conservar, versión más nueva rechazada).

**Parte 3: HTTP.**
- `src/practice/http.ts` y `http.test.ts` (cada endpoint, cada error, fuga de tiempos).
- `src/practice/static.ts` y `static.test.ts`.
- `src/practice/server.ts` y `server.test.ts` (escucha en `127.0.0.1` con puerto 0, `Host`, `Origin`, `Content-Type`, tamaño).

**Parte 4: comando y documentación.**
- `src/commands/practice.ts`, `src/commands/practice-args.ts` y `practice-args.test.ts`.
- `package.json`: script `practice`.
- `eslint.config.*`: `no-restricted-imports` para `src/practice/**` y el comando.
- `docs/practice.md`: qué es, cómo se arranca, qué datos hacen falta, la API con ejemplos `curl`, el tiempo de sesión y sus límites (el precio delata la época).
- `CLAUDE.md`: el comando en "Comandos" y `practice/` en "Estructura". `docs/project-map.md`: la carpeta nueva.

**Parte 5: pedidos del cliente (sección 9).** Va después de la parte 3; puede ir antes o después de la 4. El cliente necesita esta parte para su Parte 6 (conexión real).
- `src/practice/contract.ts` (nuevo): los esquemas de 9.6. Si la Parte 1 del cliente ya lo creó, esta parte lo completa en lugar de crearlo (el PM coordina para que no lo escriban los dos).
- `src/practice/session.ts`: tipos desde el contrato; `m` con `minuteOfDay` (formateador reusado y memo por hora); `Bar15m`/`Bar1h` con sus claves explícitas (sin `hourly*`); `startBarT`; `status` con `discarded`; `discardSession(session, now)`; `createSession` sin `seq` y con `seen` (9.7).
- `src/practice/session.test.ts`: los casos de `m`, `startBarT`, claves de indicadores, `discardSession` y el sorteo sin repetir.
- `src/practice/store.ts`: paso 2 del esquema; `insert` asigna y devuelve `seq`; `seenSpans()`; `list` con `status: 'discarded'`.
- `src/practice/store.test.ts`: migración de una base en versión 1 con filas a la 2, `seq`, descartada que libera el lugar, `seenSpans`.
- `src/practice/http.ts`: ruta `discard`; `SESSION_DISCARDED` en `advance` y `finish`; `seen` al crear; `seq` en la lista; pedidos validados con los esquemas del contrato.
- `src/practice/http.test.ts`: `discard` y sus errores, y el **test de esquema** (toda respuesta de cada endpoint pasa por su esquema del contrato).
- `src/practice/index.ts`: exporta el contrato.
- Si la parte 4 ya está mergeada, también `docs/practice.md` (la API con `m`, `startBarT`, `seq` y `discard`); si no, la parte 4 lo escribe ya con esto.

### Casos que el tester tiene que cubrir

| Qué se prueba | Dónde | Casos |
| --- | --- | --- |
| **Sin futuro** | `session.test.ts` | Para 200 sesiones sorteadas con semilla y avances al azar, toda vela entregada cumple `openTime + intervalo ≤ cursorTime` (se reconstruye con `anchorTime` del lado del test). Con el cursor a mitad de hora, la vela de 1h de esa hora no aparece; al cerrar la hora, aparece una vez en `appended` |
| **Invariancia por recorte** | `session.test.ts` | Cambiar todas las velas posteriores al cursor (precios al azar) no cambia ni un byte de `sessionView` ni de los `delta` hasta ese cursor, indicadores incluidos |
| **Sin fechas reales** | `http.test.ts` | En toda respuesta de una sesión abierta (`create`, `get`, `advance`, `list`): ningún número entre 1e12 y 1e13 (ms de 2001 a 2286) salvo `createdAt`/`finishedAt` de la lista, ningún texto con forma de fecha ISO, y las claves `openTime`, `closeTime`, `startTime`, `cursorTime`, `anchorTime` ausentes. Después de `finish`, `reveal` sí aparece |
| **Tiempo de sesión** | `session.test.ts` | La vela de 1h y su primera de 15m tienen el mismo `t`. `t` crece con las distancias reales (un hueco de 2 h deja un salto de 7200 s). El `t` de la medianoche de Asunción del día de inicio es `fakeEpochSeconds` |
| **Sorteo** | `session.test.ts` | Con `random` fijo, el inicio es el esperado y alineado a 15m. Un inicio que cae con hueco en la ventana de 1h o de 15m se vuelve a sortear. Todo con huecos: `NO_VALID_START` tras `maxStartAttempts`. El inicio respeta `minRunwayDays` y `initialHistoryDays` |
| **Avance** | `session.test.ts` | `count` 1 en 15m suma 1 paso y 1 vela de 15m. `count` 1 en 1h desde mitad de hora llega al cierre de la hora. Al final de los datos: recorta y `stop: end_of_data`. A través de un hueco: avanza el cursor sin velas nuevas |
| **Indicadores = estrategia (regla 7)** | `indicators.test.ts` | En una vela de 15m donde `planTrendPullback` da plan, `rsi` y `atr` del panel son **iguales** a `plan.rsi` y `plan.atr`, y la lectura de 1h interna a `plan.hourly`. En una de 1h, iguales a `readHourlyTrend` sobre su ventana. Ventana incompleta o con hueco: `null` |
| **Concurrencia** | `http.test.ts`, `store.test.ts` | Dos `advance` con el mismo `fromStep`: el segundo da 409 `SESSION_STEP_MISMATCH` y el cursor avanzó una sola vez. `advance` sobre una terminada: 409 `SESSION_FINISHED`. `finish` dos veces: mismo resultado |
| **Validación** | `http.test.ts` | `count` 0, negativo, decimal, mayor que el tope; `timeframe` `'5m'`; campos de más; id que no es UUID: 400. Sesión inexistente: 404 |
| **Borde de red** | `server.test.ts` | `server.address().address === '127.0.0.1'`. `Host: evil.example`: 421. `POST` con `Origin: https://evil.example`: 403. `POST` con `text/plain`: 415. Cuerpo de 17 KB: 413 |
| **Estáticos** | `static.test.ts` | `/../package.json`, `/%2e%2e/package.json`, `/..%5cpackage.json` y un enlace simbólico hacia afuera: 404. Ruta sin extensión que no existe: `index.html`. Sin build: la página de aviso |
| **Persistencia** | `store.test.ts` | Crear, cerrar el store, reabrir: la sesión sigue igual. Lista paginada con `before` y `status` |
| **Regla 1** | `pnpm lint` | La regla `no-restricted-imports` falla si `src/practice/` importa `src/exchange/` (salvo tipos) o el SDK |

**Casos de la parte 5:**

| Qué se prueba | Dónde | Casos |
| --- | --- | --- |
| **`m` exacto con la base IANA** | `session.test.ts` | Vela que abre el 2022-07-15 12:00 UTC: `m = 480` (08:00, UTC−4, invierno). 2023-01-15 12:00 UTC: `m = 540` (09:00, UTC−3, verano). **2025-07-15 12:00 UTC: `m = 540`** (UTC−3 fija desde octubre de 2024; falla si el runtime trae una base IANA vieja). Una vela de 15m que abre a las 23:45 locales: `m = 1425`; la siguiente: `0`. En 1h, `m` múltiplo de 60 |
| **`m` en un cambio de horario** | `session.test.ts` | Sesión que cruza el 2023-10-01 (entra el verano) y otra que cruza el 2024-03-24 (sale): `m` salta una hora en la vela del cambio y es la hora local real antes y después, mientras `t` sigue con distancias reales. En el día del ancla, sin cambio, `m × 60 = t mod 86400` |
| **`m` y el memo** | `session.test.ts` | `minuteOfDay` con y sin memo da lo mismo para todas las velas de un año sintético que cruza dos cambios |
| **Claves de indicadores** | `session.test.ts`, `http.test.ts` | Las velas de 15m traen exactamente `rsi`, `atr`, `emaFast`, `emaSlow`; las de 1h, exactamente `emaFast`, `emaSlow`, `adx`. Ninguna trae `hourlyEmaFast`, `hourlyEmaSlow` ni `hourlyAdx` |
| **EMA de 15m** | `indicators.test.ts` (ya existe) | `emaFast`/`emaSlow` de 15m = `ema()` sobre las 1000 velas de 15m que terminan en la vela; `null` con ventana incompleta |
| **`startBarT`** | `session.test.ts` | Es el `t` de la vela de 15m que cierra en `startTime`. No cambia al avanzar. Sigue igual cuando esa vela ya no está entre las `stateCandleLimit` mandadas. `(t − startBarT) ÷ 900` es 0 en la vela 0 y 37 después de 37 pasos de 15m sin huecos |
| **`seq`** | `store.test.ts`, `http.test.ts` | Tres sesiones creadas (descartando entre medio): `seq` 1, 2, 3. Una descartada conserva el suyo y no se reusa. Aparece en la vista y en la lista |
| **Migración al paso 2** | `store.test.ts` | Una base en `user_version = 1` con tres filas (una abierta) se abre: queda en 2, las filas siguen iguales, `seq` 1, 2, 3 por `created_at, id`, el índice de una sola abierta sigue valiendo y `status = 'discarded'` se acepta. Una base nueva queda en 2 directamente |
| **Descartar** | `http.test.ts` | Abierta → 204 y `status: 'discarded'` sin `reveal`. Otra vez → 204. Terminada → 409 `SESSION_FINISHED`. Inexistente → 404. Después de descartar, `POST /api/sessions` crea otra (201). Con una abierta sin descartar, `POST /api/sessions` → 409 `OPEN_SESSION_EXISTS` con `error.sessionId` igual al id de la abierta. `advance` y `finish` de una descartada → 409 `SESSION_DISCARDED`. `GET` de una descartada → vista con `reveal: null` y sin fechas reales |
| **Sin repetir tramos** | `session.test.ts`, `store.test.ts` | Con un tramo visto que cubre casi todo el rango, el inicio siempre cae en lo libre, con `[T − historia, T + recorrido]` sin cruzarse con lo visto. Sin nada libre: `NO_VALID_START`. El sorteo es uniforme entre lo elegible (con `random` fijo en 0 y en 0,999… cae en los extremos de lo libre). Una sesión descartada cuenta como vista. `seenSpans` devuelve `[start − historia, cursor]` de cada sesión |
| **Contrato** | `http.test.ts` | Cada respuesta de cada endpoint (201, 200, 204 y cada error) pasa por su esquema de `contract.ts`. Agregar un campo cualquiera a una respuesta hace fallar el test (`strictObject`). Los pedidos inválidos según el contrato dan 400 |
| **Contrato sin Node** | `pnpm lint` | `contract.ts` solo importa `zod` |

Ningún test usa red externa ni la caché real: los datos son sintéticos (`tests/helpers/practice-data.ts`), el store es `:memory:` o un archivo temporal, y `http.ts` se prueba llamando a `handle` directo. Solo `server.test.ts` abre un socket, en 127.0.0.1 con puerto 0.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **Una fecha real se filtra en una respuesta** (un campo nuevo, un log que llega al cliente) | `toSessionTime` y `visibleRange` son los únicos caminos; el test de fuga revisa todas las respuestas por números con forma de ms y textos con forma de fecha, y desde la parte 5 el contrato estricto falla con cualquier campo de más. TB-47 y TB-48 tienen que correr los mismos tests con sus endpoints |
| **Se manda una vela del futuro** | Un solo punto de corte y dos tests: el de propiedad sobre sesiones al azar y el de invariancia por recorte |
| **El precio y la forma delatan la época** (BTC a 20.000 o a 100.000) | Es mitigación, no garantía (lo dice la investigación). Decisión 2 |
| **Los indicadores del panel difieren de los de la estrategia** | Mismas funciones y ventanas, y un test de igualdad contra `planTrendPullback` y `readHourlyTrend` |
| **Una página web maliciosa usa el panel** | 127.0.0.1, `Host`, `Origin`, JSON obligatorio, sin CORS |
| **Se pierden las sesiones** (disco, borrar `data/`) | Archivo aparte de la caché (que sí se borra a veces). Decisión 4 |
| **Arranque lento o mucha memoria** | 3 a 8 s y 200 a 300 MB, una vez. Si molesta, TB-46 podría no cargar las 5m, pero TB-47 las necesita: se deja así |
| **TB-44 cambia la forma de `IntradayData`** | TB-46 solo usa velas, `starts` y filtros, que TB-44 no cambia. El test del panel lo detectaría |
| **La base IANA del runtime es vieja** y aplica horario de verano en Paraguay después de 2024 | Node ≥ 22.12 trae una base posterior al cambio. El caso de 2025 en `session.test.ts` falla si no |
| **La migración al paso 2 corrompe la base de sesiones** | Corre en una transacción (si falla, la base queda en la versión 1); el test migra una base de la versión 1 con filas. Antes de la primera apertura con la parte 5 conviene copiar `data/practice/practice.db` (lo dice `docs/practice.md`) |
| **El contrato y el servidor se separan** | Un solo `contract.ts`, tipos del servidor inferidos de él y test de esquema en `http.test.ts` |
| **Se acaba la historia sin ver** (unas 30 a 40 sesiones) | Se repite un tramo ya visto y la sesión sale con `repeated: true` (decisión B, 9.7); no falla. `NO_VALID_START` solo si ningún sorteo cae sin huecos |

## Decisiones para el CEO

1. **¿Ver la hora del día real?** *Resuelta por el CEO: la hora de Asunción se ve y la fecha queda oculta; el ancla es la medianoche de Asunción del día de inicio. Ampliada con la opción B del cliente: `m` en cada vela (sección 9.1).*
2. **El nivel de precio sigue siendo el real.** Delata la época (BTC a 20.000 o a 100.000). Normalizarlo (por ejemplo, mostrar precios escalados) confunde los tamaños, el stop en USDT y los filtros del par. **Recomiendo dejarlo real** en TB-46 y revisar después de unas sesiones si de verdad delata.
3. **Sin volumen.** La estrategia no lo usa y su nivel también delata la época. **Recomiendo no mandarlo.** Si el designer lo pide, se suma como un indicador más sin cambiar el contrato.
4. **Las sesiones solo locales, sin respaldo ni sincronización** entre la Mac y WSL2. **Recomiendo aceptarlo** por ahora; si las decisiones de TB-47 se vuelven valiosas, se agrega una exportación a JSON o un respaldo del archivo.
5. **Vela de 1h en formación.** Con el cursor a mitad de hora, el gráfico de 1h muestra solo la última hora cerrada (no la que se está formando, como haría TradingView). **Recomiendo dejarlo así en TB-46** (es la regla 4 tal cual); si el designer la pide, se arma con las velas de 15m cerradas, marcada como abierta y sin indicadores.
6. **Nombre:** `pnpm practice` y `src/practice/` en lugar de `pnpm replay`, porque "replay" ya nombra la re-corrida del modo papel (`src/tracking/replay.ts`, `paper_replay`). **Recomiendo `practice`.**
7. **Días de calentamiento visibles:** el documento de la estrategia dice 12 en el paso 2 y 20 en el paso 5 (la planilla lo marca como inconsistencia 9). **Recomiendo 20** (configurable); los indicadores igual se calculan con su ventana completa.
8. **Dependencias:** el backend no suma ninguna. Las del cliente (Lightweight Charts, herramienta de build) las propone el arquitecto de frontend y las aprueba el CEO.
9. **Cuántas sesiones alcanzan sin repetir tramos** (consecuencia de la decisión 2, sección 9.7). Cada sesión ocupa al menos unos 50 días, así que en 2021–2026 entran del orden de 30 a 40 sesiones; después el panel ya no puede crear sesiones nuevas hasta que haya datos nuevos. **Decidida por el CEO (2026-12-11): opción B.** El sorteo elige solo inicios cuyo tramo no se cruza con ninguno ya visto (las sesiones descartadas cuentan como vistas), mientras quede historia sin ver. Cuando ya no queda, **no se corta**: se sortea un tramo cualquiera y la sesión queda marcada como **repetida** (`repeated: true` en la vista y en la lista de la API, y `repeated` en el estado guardado). Las repetidas no cuentan para medir el criterio del CEO (TB-48 y TB-49). No se pierde ningún dato existente.

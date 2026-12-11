# Panel de práctica

Guía del servidor local del panel de práctica (TB-46). Diseño: `docs/design/TB-46-panel-replay-servidor.md`.

## Qué es

Un servidor local para practicar la tendencia de 1h a ciegas, como el replay de TradingView pero sin ver la fecha. Sortea un punto al azar de la historia de BTCUSDT (2021 en adelante), entrega las velas de 15m y de 1h hasta ese punto con sus indicadores, y avanza vela por vela cuando el cliente lo pide. Nunca manda velas posteriores al "ahora" de la sesión. Cada recorrido es una **sesión de práctica** y queda guardada.

- Solo lee la caché local de velas. No se conecta a Binance, no usa API key ni llama endpoints `TRADE` (regla 1). No manda nada a Telegram.
- Escucha solo en `127.0.0.1`. Un solo usuario, sin login.
- Es práctica: sus números no sirven para decidir (regla 8). Si más adelante se usan, esa prueba sigue el protocolo de `docs/backtest.md`, sección 7.
- Los indicadores son los mismos que ve la estrategia (mismas funciones y ventanas de `src/indicators/` y `src/regime/hourly.ts`).
- El servidor y el cliente web (sección "El cliente web"). Las señales y decisiones (TB-47), las métricas (TB-48) y el modo en vivo (TB-50) vienen después.

## Cómo se arranca

```bash
pnpm practice [--port <n>]
```

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `--port` | Puerto del servidor, entre 1024 y 65535. | `4646` (`src/config/practice.ts`) |
| `--help` | Muestra el uso y termina. | |

Al arrancar carga los datos (unos segundos y unos cientos de MB de memoria), abre las sesiones guardadas, arranca el servidor y loguea `practice_ready` con la URL (`http://127.0.0.1:4646`). Con Ctrl+C o SIGTERM cierra el servidor y el archivo de sesiones y termina en 0. Si el puerto está ocupado o faltan datos, imprime el motivo y termina en 1.

`pnpm practice` arma el cliente (`pnpm web:build`) antes de arrancar el servidor, así nunca se sirve un build viejo contra una API nueva (suma unos segundos). El servidor sirve ese build desde `web/dist` (`staticDir`); sin build, la raíz responde una página que lo avisa. La API funciona igual.

## El cliente web

La página del panel vive en `web/` (React 19 con Vite; diseño en `docs/design/TB-46-panel-practica-cliente.md`). Todas sus dependencias son de desarrollo y el build las empaqueta. El cliente solo habla con la API de arriba y nunca tiene una fecha real mientras la sesión está abierta: solo el resumen de una sesión terminada la muestra.

| Comando | Qué hace |
| --- | --- |
| `pnpm practice` | Arma el cliente y arranca el servidor. Es el modo de uso normal: abrí `http://127.0.0.1:4646`. |
| `pnpm web:build` | Arma solo el cliente en `web/dist` (ignorada por git). |
| `pnpm web:dev` | Servidor de desarrollo con recarga en caliente en `http://127.0.0.1:5173`. Reenvía `/api` a `http://127.0.0.1:4646` con un proxy, así que necesita `pnpm practice` corriendo en otra terminal (el proxy reescribe `Host` y `Origin`: el servidor no se afloja para desarrollo). |
| `VITE_FAKE_API=1 pnpm web:dev` | Igual, pero con una API falsa en memoria (velas sintéticas, los mismos errores y 409): sirve para trabajar la interfaz sin servidor ni caché. No entra en el build de producción. |

**Flujo de pantallas**

1. **Inicio** (`/`): "Empezar sesión nueva" sortea un punto y abre la práctica; con una sesión abierta ofrece "Continuar" o "Descartar sesión", y empezar otra pide confirmar. Si las velas de la caché no alcanzan, muestra los comandos de descarga para copiar.
2. **Práctica** (`/sesion/<id>`): dos gráficos (15m con EMA y RSI, 1h con EMA y ADX), barra de controles y atajos (`→`, `Espacio`, `-`, `+`, `R`, `?`). La reproducción se pausa al ocultar la pestaña. "Terminar sesión" pide confirmar.
3. **Resumen** (`/sesion/<id>/resumen`): revela el período recorrido en hora de Asunción y las velas recorridas; desde ahí se empieza otra sesión o se vuelve al inicio.

El cliente lleva su propio typecheck (`web/tsconfig.json`, incluido en `pnpm typecheck`) y sus tests corren con `pnpm test`.

## Qué datos hacen falta

Los lee de la caché local (`data/candles/candles.db`, guía en `docs/candles.md`), sin red. Para BTCUSDT hacen falta velas de 5m, 15m, 1h y 1d, el funding y los filtros del par, desde unos 220 días antes de `rangeFrom` (`2021-01-01`) hasta hoy. Si falta algo, el comando dice qué y muestra los comandos a correr, de esta forma (cada uno por separado):

```bash
pnpm candles:sync --symbol BTCUSDT --interval 5m --interval 15m --interval 1h --interval 1d --from 2020-05-25
pnpm funding:sync --symbol BTCUSDT --from 2020-12-11
```

Las fechas exactas las calcula el comando según la configuración. El inicio de una sesión se sortea entre `rangeFrom` más los días de historia visible y el fin de la caché menos `minRunwayDays`, solo en puntos sin huecos de datos.

Las sesiones se guardan en `data/practice/practice.db` (SQLite, ignorado por git, aparte de la caché de velas: borrar la caché no las borra). Viven solo en esta máquina. Solo puede haber una sesión abierta por vez; se retoma con `GET /api/sessions?status=open`.

## La API

Todo JSON en `http://127.0.0.1:<puerto>`. Los errores tienen siempre la forma `{ "error": { "code": "...", "message": "..." } }`. Los `POST` exigen `Content-Type: application/json`; el cuerpo, como mucho 16 KB; la cabecera `Host` tiene que ser `127.0.0.1` o `localhost` con el puerto. No hay CORS: el cliente se sirve del mismo origen (o con el proxy de su servidor de desarrollo).

```bash
# Crear una sesión (devuelve las velas visibles con sus indicadores; guardá el "id")
curl -s -X POST http://127.0.0.1:4646/api/sessions -H 'Content-Type: application/json' -d '{}'

# Listar sesiones (limit 1 a 50; before = createdAt para la página siguiente; status = open, finished o discarded)
curl -s 'http://127.0.0.1:4646/api/sessions?status=open&limit=5'

# Estado de una sesión
curl -s http://127.0.0.1:4646/api/sessions/<id>

# Avanzar 1 vela de 15m (fromStep es el step que tiene el cliente; count de 1 a 672 en 15m o a 168 en 1h)
curl -s -X POST http://127.0.0.1:4646/api/sessions/<id>/advance \
  -H 'Content-Type: application/json' -d '{"fromStep":0,"count":1,"timeframe":"15m"}'

# Terminar y revelar las fechas reales (repetirlo da lo mismo)
curl -s -X POST http://127.0.0.1:4646/api/sessions/<id>/finish -H 'Content-Type: application/json' -d '{}'

# Descartar una sesión abierta (204; no revela la fecha y libera el lugar de la sesión abierta)
curl -s -X POST http://127.0.0.1:4646/api/sessions/<id>/discard -H 'Content-Type: application/json' -d '{}'
```

Los esquemas exactos de pedidos y respuestas están en `src/practice/contract.ts` (lo comparten el servidor y el cliente).

| Ruta | Salida | Errores propios |
| --- | --- | --- |
| `POST /api/sessions` | 201, la vista de la sesión (`seq`, `repeated`, `startBarT`, `candles` de `15m` y `1h`, `indicatorSettings`, `step: 0`) | 409 `OPEN_SESSION_EXISTS` (trae el `sessionId` de la abierta), 503 `NO_VALID_START` |
| `GET /api/sessions` | 200, `{ items: [{ id, seq, status, repeated, step, createdAt, finishedAt }], nextBefore }` | |
| `GET /api/sessions/:id` | 200, la vista (las últimas 3000 velas de cada temporalidad; una descartada sale con `status: "discarded"` y `reveal: null`) | 404 `SESSION_NOT_FOUND` |
| `POST /api/sessions/:id/advance` | 200, `{ step, appended, stop }` con solo las velas que cerraron | 404, 409 `SESSION_STEP_MISMATCH` (otro pedido avanzó primero: pedí el estado y seguí), 409 `SESSION_FINISHED`, 409 `SESSION_DISCARDED` |
| `POST /api/sessions/:id/finish` | 200, la vista con `status: "finished"` y `reveal` (fechas en ISO 8601 UTC) | 404, 409 `SESSION_DISCARDED` |
| `POST /api/sessions/:id/discard` | 204 sin cuerpo (repetirlo sobre una descartada también da 204) | 404, 409 `SESSION_FINISHED`, 409 `SESSION_STEP_MISMATCH` |

Cada vela trae `t` (tiempo de sesión, en segundos), `m` (minuto del día en `America/Asuncion` de su apertura, 0 a 1439; el cliente rotula con `m`, no con `t`), `o`, `h`, `l`, `c` e `indicators`. En 15m: `rsi`, `atr`, `emaFast`, `emaSlow`; en 1h: `emaFast`, `emaSlow`, `adx` (cada uno `number` o `null`). `startBarT` es el `t` de la vela de 15m que cierra en el inicio (la vela 0: `(t − startBarT) ÷ 900` numera las velas). `seq` es el número de sesión (1, 2, 3…, no se reusa: una descartada conserva el suyo).

**Sin repetir tramos.** El sorteo elige solo inicios cuyo tramo (`initialHistoryDays` antes y `minRunwayDays` después) no se cruza con el de ninguna sesión anterior; las descartadas cuentan como vistas. Cuando ya no queda historia sin ver, no se corta: se sortea un tramo cualquiera y la sesión sale con `repeated: true` (en la vista y en la lista). Las repetidas no cuentan para medir el criterio (TB-48 y TB-49).

Errores comunes: 400 `INVALID_REQUEST`, 403 `FORBIDDEN_ORIGIN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 413 `BODY_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 421 `MISDIRECTED_REQUEST`, 500 `INTERNAL_ERROR`. Cuando `stop` es `{ "reason": "end_of_data" }`, el cursor llegó al final de los datos.

## Tiempo de sesión

Las respuestas de una sesión abierta no llevan fechas reales. Cada vela trae `t`, en segundos, sobre una época ficticia (`2000-01-01 00:00 UTC`): `t = época + (apertura de la vela − medianoche de Asunción del día de inicio)`. Así:

- las distancias son reales (un hueco de datos de 2 h es un salto de 7200 s);
- la vela de 1h y su primera vela de 15m tienen el mismo `t`;
- el `hh:mm` de `t` leído en UTC es la hora de Asunción del día de inicio; la fecha ficticia no dice ni el día ni el día de la semana. El cliente rotula con `m` y nunca muestra la fecha ficticia.

Solo salen velas cerradas hasta el "ahora" de la sesión: una vela de 1h aparece cuando su hora cerró, no antes (no hay vela de 1h en formación). Al terminar la sesión, `reveal` da las fechas reales y el cliente las muestra en `America/Asuncion`.

## Límites

- **El precio delata la época.** El nivel de precio y la forma de BTC son reales: BTC a 20.000 o a 100.000 dice en qué año se está. Ocultar la fecha es una mitigación, no una garantía.
- **El `hh:mm` de `t` se corre una hora si una sesión cruza un cambio de horario de antes de 2024.** Paraguay tenía horario de verano; el ancla fija la hora del día de inicio. Por eso cada vela trae `m`, la hora real de Asunción, exacta siempre. Que `m` salte una hora en el cambio da una pista leve de la estación (el CEO lo aceptó).
- **Antes de actualizar con la parte 5, copiá `data/practice/practice.db`:** al abrirlo, el store lo migra a la versión 2 (agrega `seq` y `repeated`, y el estado `discarded`) en una transacción, sin perder datos.
- **Los huecos de datos se ven como saltos** en el tiempo de la sesión (son pocos y cortos).
- Las sesiones no se sincronizan entre máquinas ni tienen respaldo: copiá `data/practice/practice.db` si querés conservarlas.

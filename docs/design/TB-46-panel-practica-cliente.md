# Panel de práctica: el cliente web

- **Estado:** aprobado
- **Fecha:** 2026-12-11
- **Encargo:** TB-46. Cómo se construye el cliente web del panel de práctica: la página local donde el CEO recorre BTCUSDT vela por vela con la fecha oculta. Tiene que dejar lugar para TB-47 (señales y decisiones), TB-48 (métricas) y TB-50 (modo en vivo).
- **Diseño de experiencia:** [`docs/design/TB-46-panel-replay.md`](TB-46-panel-replay.md) (aprobado)
- **Diseño de la API:** [`docs/design/TB-46-panel-replay-servidor.md`](TB-46-panel-replay-servidor.md) (aprobado)
- **Investigación:** [`docs/research/2026-12-11-panel-replay-referentes-y-graficos.md`](../research/2026-12-11-panel-replay-referentes-y-graficos.md)

## Decididas por el CEO (2026-12-11)

Las seis decisiones de "Decisiones para el CEO", aceptadas tal cual:

1. **La hora del eje** sale de `m`, el minuto del día en Asunción que manda el servidor (opción B). El cliente rotula el eje y la mira con ese valor, no con `t mod 86400`.
2. **Dependencias:** las de la tabla "Dependencias nuevas", aprobadas.
3. **Pedidos al backend 1 a 5:** aprobados. Los suma una parte 5 del diseño del servidor.
4. **Atribución:** en el pie de página, con texto y enlace.
5. **La reproducción se pausa** al ocultar la pestaña.
6. **`pnpm practice` arma el cliente** cada vez que arranca.

## Contexto

El proyecto no tiene frontend: es Node ≥ 22.12, TypeScript estricto (TS 6, `module: NodeNext`, `lib: ES2023`, `types: ["node"]`), pnpm, ESLint 10 con `typescript-eslint` y reglas con tipos (`projectService`), y Vitest 5 con los unitarios junto al archivo y la integración en `tests/`. La CI corre `pnpm lint`, `pnpm typecheck` y `pnpm test`.

El servidor (`src/practice/`, `pnpm practice`, solo en `127.0.0.1:4646`) ya está diseñado: REST JSON, velas con **tiempo de sesión** en lugar de fechas, indicadores calculados en el servidor, avance con `fromStep` y 409 si no coincide, y los estáticos servidos desde `web/dist` si existe. En desarrollo propone que el servidor de desarrollo del cliente reenvíe `/api` con un proxy.

Este documento define cómo se construye el cliente: dónde vive, con qué, cómo dibuja, cómo maneja el estado y las llamadas, cómo se prueba y en qué orden se implementa.

### Lo que cambian las decisiones del CEO en los dos diseños aprobados

| Decisión | Efecto en el cliente |
| --- | --- |
| 1. La hora de Asunción se ve, la fecha no; el ancla pasa a la medianoche de Asunción | El eje y la mira muestran `hh:mm`. Como `t = 946684800 + (openTime − medianoche de Asunción) ÷ 1000`, la hora del día es `t mod 86400`: se calcula con aritmética entera, **sin `Date`**. Ver el riesgo del horario de verano (decisión 1 de este documento) |
| 2. Precio real, tramos sin repetir | Nada en el cliente (lo sortea el servidor) |
| 3. EMA 50/200 en 15m y en 1h, rotuladas | El contrato del servidor hoy no trae EMA de 15m: es un pedido al backend (sección "Pedidos al backend") |
| 4. Capital fijo, 1%, sin componer | TB-47 (lo calcula el servidor) |
| 5, 6, 7, 8 | TB-47. Este diseño deja el lugar en el estado (`pendingSignal` bloquea el avance) |
| 9, 10, 11 | Sin etiqueta de tendencia, sin volumen, sin vela de 1h en formación: el cliente no dibuja nada de eso |
| 12. Una sesión abierta por vez | El inicio necesita descartar la abierta antes de crear otra: pedido al backend |
| 13. 20 días visibles | Unas 1.920 velas de 15m y 480 de 1h en la carga inicial |
| 14. `pnpm practice`, `src/practice/`, "práctica" | Los textos del designer que dicen "replay" pasan a "práctica": "Panel de práctica", la pantalla "Práctica". Las rutas (`/sesion/<id>`) no cambian |

## Alcance

**Incluye (solo web, escritorio):** el cliente de TB-46 completo (inicio, pantalla de práctica con los dos gráficos, controles, atajos, terminar y resumen mínimo, todos los estados), la estructura que usan TB-47, TB-48 y TB-50, los tests del cliente, los scripts y el prototipo de rendimiento.

**Queda afuera:**

- La tarjeta de señal, la decisión, las líneas de entrada, stop y objetivo dibujadas con datos reales, la lista de decisiones (TB-47); las métricas y la exportación (TB-48); el modo en vivo (TB-50). Se deja la interfaz preparada (sección "Lugar para los siguientes") pero no se implementan.
- Móvil y pantallas de menos de 1280 px: el designer lo descarta.
- Varias pestañas de la misma sesión coordinadas entre sí (por ejemplo con `BroadcastChannel`): el 409 ya evita que avancen dos veces; no hace falta más para un solo usuario.
- La pantalla "Faltan velas en la caché" completa: el servidor no arranca si faltan velas (termina en 1 con el comando a correr), así que el cliente nunca la ve. Lo único que llega es el 503 `NO_VALID_START`, que se muestra con la variante "no alcanzan para empezar una sesión" del designer.

## Referentes

Investigación: [`2026-12-11-panel-replay-referentes-y-graficos.md`](../research/2026-12-11-panel-replay-referentes-y-graficos.md).

| De la investigación | En este diseño | Por qué |
| --- | --- | --- |
| Lightweight Charts v5 (5.4.0, Apache-2.0 con atribución, ~63 KB gzip) | **Tomado** | Dibuja series que le pasamos (los indicadores ya vienen del servidor), tiene paneles, `update()` de a una vela, líneas de precio y marcadores |
| KLineChart v10 como alternativa sin atribución | **Descartado salvo que el prototipo falle** | Su forma de agregar velas (`setDataLoader`/`subscribeBar`) es más rígida para un avance a botón, y calcula indicadores propios que no queremos |
| `update()` en lugar de `setData()` para agregar | **Tomado**, con un límite medido en el prototipo | La documentación lo recomienda; para lotes grandes (TB-47 "Próxima señal") puede convenir `setData` (lo decide la medición) |
| Prototipo de aceptación (velas, 2 EMA, RSI, ADX, 3 líneas, 10.000 `update()`) | **Tomado como Parte 0** | La investigación no midió el rendimiento |
| Atribución en la página (NOTICE, enlace a tradingview.com) | **Tomado** en el pie, como pide el designer | Cumple la licencia aunque sea local |
| Avance, reproducir con velocidad, atajos (TradingView, FX Replay) | **Tomado** tal como lo definió el designer | Experiencia ya aprobada |

## Opciones

### 1. Dónde vive el cliente

| Opción | Ventajas | Desventajas | Costo |
| --- | --- | --- | --- |
| **A. Carpeta `web/` en el mismo paquete** (recomendada) | Un solo `package.json`, un solo lockfile, un solo `pnpm install`, la CI no cambia. Las dependencias del cliente van en `devDependencies`: se empaquetan en el build, así que una instalación de producción (`pnpm install --prod` en el VPS) no las baja | Hay que separar el `tsconfig` (DOM y JSX) y sumar un proyecto a Vitest | Bajo |
| B. Paquete aparte con un workspace de pnpm (`web/package.json`) | Dependencias aisladas | `pnpm-workspace.yaml`, scripts con `--filter`, dos `package.json` que mantener, la CI cambia. Nada lo justifica con un solo usuario y un solo cliente | Medio |
| C. Dentro de `src/practice/web/` | Todo el panel junto | Mezcla código que corre en Node con código de navegador en el árbol que compila el `tsconfig` de Node; las reglas de ESLint de `src/**` no aplican al navegador | Bajo, pero confuso |

**Recomiendo A.** El servidor ya espera `web/dist`.

### 2. Framework

| Opción | Ventajas | Desventajas | Peso (gzip) |
| --- | --- | --- | --- |
| TypeScript sin framework, con Vite | Sin dependencias de interfaz. Para TB-46 alcanza | TB-47 suma una tarjeta con formulario (motivo obligatorio, nota, foco que se mueve), una lista que crece, diálogos y estados que cambian juntos; TB-48 suma tablas y pestañas. Actualizar el DOM a mano para todo eso termina siendo un framework propio sin tests ni documentación | 0 KB |
| **React 19 con Vite** (recomendada) | El más conocido por quien implemente y por los agentes; componentes y estado declarativos para tarjetas, formularios y tablas; Testing Library para probar estados y foco; Vite da el servidor de desarrollo con proxy y el build | Unos 60 KB más. Hay que mantener el gráfico (imperativo) fuera del ciclo de render: se resuelve con un controlador aparte (sección "Estructura") | ~60 KB |
| Preact, Svelte o Solid | Más livianos | Svelte y Solid suman otro lenguaje o compilador al build, al lint y a los tests; Preact tiene diferencias sutiles con React en tipos y en Testing Library. El peso no importa: la página se sirve desde 127.0.0.1 | 4 a 15 KB |

**Recomiendo React 19 con Vite**, sin librería de rutas, sin librería de datos y sin librería de componentes:

- **Rutas:** son cuatro (`/`, `/sesion/:id`, `/sesion/:id/resumen` y, en TB-48, `/metricas`). Un enrutador propio de unas 40 líneas con la History API (`pushState`, `popstate` y `useSyncExternalStore`) alcanza. La prueba de borrarlo: sin él, cada pantalla leería `location` por su cuenta; con React Router se agrega una dependencia para cuatro patrones.
- **Datos:** no hay caché que compartir entre pantallas. La pantalla de práctica es una secuencia de comandos (`advance`, `finish`) con control de concurrencia, que no encaja en el modelo de consultas cacheadas de TanStack Query. Un cliente de API chico y un orquestador de la sesión (sección "Datos y estado") lo resuelven sin dependencia.
- **Componentes:** HTML nativo (`button`, `dialog`, `fieldset`), como pide el designer, y CSS con las variables (tokens) que nombra el designer.

### 3. Tests del cliente

| Opción | Ventajas | Desventajas |
| --- | --- | --- |
| A. Solo Vitest en entorno Node, para la lógica pura y el orquestador | Sin dependencias nuevas | No prueba estados de pantalla, diálogos ni foco, que el designer pide en detalle y TB-47 multiplica |
| **B. A, más Testing Library con happy-dom para los componentes** (recomendada) | Prueba "qué ve el CEO" (estados, textos, botones deshabilitados, foco, `<dialog>`) sin navegador. Solo `devDependencies`: no pesa en el build | Dos dependencias de desarrollo |
| C. Playwright con navegador real | Prueba el lienzo del gráfico de verdad | Pesado (descarga navegadores), lento en la CI; el lienzo igual no se puede afirmar más que con capturas |

**Recomiendo B.** happy-dom antes que jsdom porque implementa `HTMLDialogElement.showModal()`, que jsdom no. Lo que corre en el lienzo (Lightweight Charts) no se prueba en Vitest: se prueban sus opciones y sus datos (sección "Tests"), y el prototipo y el tester cubren lo visual.

## Estructura

```
vite.web.config.ts          config de Vite (raíz del repo, para que la cubra el tsconfig de Node); root: 'web'
web/
  index.html
  tsconfig.json             DOM + JSX; incluye web/src y src/practice/contract.ts
  prototype/                Parte 0: prototipo de rendimiento (se borra en la Parte 2)
  src/
    main.tsx                monta <App/>
    app/
      App.tsx               elige la pantalla según la ruta; pie con la atribución
      router.ts             parseRoute(path), navigate(path), useRoute()
    api/
      practice-api.ts       interfaz PracticeApi + createHttpApi(): fetch, tiempo límite, parseo con el contrato, ApiError
      fake-api.ts           createFakeApi(): el mismo contrato en memoria, con velas sintéticas (tests y desarrollo sin backend)
    session/
      practice-session.ts   createPracticeSession(): el orquestador de la sesión (estado, reproducir, 409, errores)
      speed.ts              velocidades y paso del temporizador (puro)
    chart/
      practice-charts.ts    createPracticeCharts(): el controlador de Lightweight Charts (único que lo importa)
      chart-options.ts      opciones y formateadores de los dos gráficos (puro)
      series-data.ts        Bar del contrato → datos de cada serie (puro)
    keys/
      shortcuts.ts          keyToCommand(evento, contexto) (puro)
      use-shortcuts.ts      escucha el teclado y despacha
    format/
      numbers.ts            precios, porcentajes, R, conteos (es-PY)
      session-time.ts       hh:mm de un t, número de vela, "9 h 15 min" (aritmética, sin Date)
      reveal.ts             fechas reveladas en America/Asuncion (único archivo con Date)
    screens/
      HomeScreen.tsx  PracticeScreen.tsx  SummaryScreen.tsx
    components/
      TopBar.tsx  Controls.tsx  SidePanel.tsx  ChartsArea.tsx  NoticeBar.tsx
      ConfirmDialog.tsx  ShortcutsDialog.tsx  Attribution.tsx  Skeleton.tsx
    text.ts                 todos los textos del designer, en un solo lugar
    styles/
      tokens.css            --fondo, --superficie, --texto, --texto-suave, --alcista, --bajista, --ema-50, --ema-200, --foco
      app.css
src/practice/contract.ts    esquemas Zod de las respuestas y tipos inferidos: lo comparten servidor y cliente
```

### El contrato compartido: `src/practice/contract.ts`

Esquemas Zod de `SessionView`, `SessionDelta`, `Bar`, la lista y el error, con los tipos inferidos (`z.infer`). Solo importa `zod` (ya instalada): nada de Node ni de navegador, así que compila en los dos `tsconfig`.

- El cliente parsea cada respuesta con él. Si el servidor manda algo inesperado, la pantalla muestra el error general en lugar de romperse.
- El servidor tipa sus respuestas con esos tipos, y `http.test.ts` parsea cada respuesta con el esquema: si el contrato y el servidor se separan, falla la CI.
- Los indicadores van con claves explícitas por temporalidad (`Bar15m` con `rsi`, `atr`, `emaFast`, `emaSlow`; `Bar1h` con `emaFast`, `emaSlow`, `adx`), no como `Record<string, …>`, para que un nombre mal escrito falle en el typecheck.

Lo crea la parte del cliente o la del backend que llegue primero (ver "Plan"); el PM coordina para que no lo escriban los dos.

### El controlador de gráficos: `chart/practice-charts.ts`

Es el módulo profundo del cliente: esconde Lightweight Charts detrás de una interfaz chica. Solo este archivo y `chart-options.ts` importan `lightweight-charts` (regla de ESLint, igual que el SDK de Binance solo en `src/exchange/`).

```ts
createPracticeCharts(el: { chart15m: HTMLElement; chart1h: HTMLElement }, settings: IndicatorSettings): {
  reset(view: SessionView): void;          // setData de todo, marcadores "Inicio" y "Última cerrada", sigue la última vela
  append(appended: SessionDelta['appended']): void;  // update() por serie y por vela, en orden
  recenter(): void;                        // vuelve a la última vela (R)
  onFollowChange(cb: (following: boolean) => void): () => void;  // para mostrar "Volver a la última vela"
  setPlan(plan: PlanLines | null): void;   // TB-47: entrada, stop, objetivo y marcador de la señal
  destroy(): void;
}
```

**Dos gráficos, cuatro paneles.** Un gráfico tiene una sola escala de tiempo y 15m y 1h tienen grillas distintas, así que son dos instancias de `createChart`:

| Gráfico | Panel 0 | Panel 1 |
| --- | --- | --- |
| 15m (≈55% del alto) | `CandlestickSeries` + `LineSeries` EMA 50 (`--ema-50`) y EMA 200 (`--ema-200`), de 15m | `LineSeries` RSI 14 con líneas de nivel en 40 y 60 (`createPriceLine`) |
| 1h (≈45%) | `CandlestickSeries` + EMA 50 y EMA 200 de 1h | `LineSeries` ADX 14 con línea de nivel en 25 |

- Los paneles se crean con `chart.addSeries(Def, opciones, paneIndex)` y se dimensionan con `chart.panes()[1].setHeight()`. `autoSize: true` sigue al contenedor.
- Los períodos y niveles salen de `indicatorSettings` de la respuesta, nunca escritos en el cliente. Se dibujan los niveles que pide el designer (RSI 40 y 60, ADX 25).
- Los rótulos ("EMA 50 (15m)", "RSI 14 (15m)", "ADX 14 (1h)") y la leyenda OHLC van en una capa HTML encima de cada panel (`pane.getHTMLElement()`), que el controlador actualiza **directo en el DOM** con `subscribeCrosshairMove`, no con estado de React (sería un render por cada movimiento del mouse).
- Sin volumen, sin etiqueta de tendencia.

**Sincronización.**

- Dentro de cada gráfico, el panel de precio y el de indicador comparten la escala de tiempo: ya están sincronizados.
- Entre los dos gráficos se sincroniza **la mira**: al mover el mouse sobre 15m, el gráfico de 1h pone su mira en la vela de 1h de esa hora (`floor(t ÷ 3600) × 3600`, porque con el ancla a medianoche las velas de 1h caen en múltiplos de 3600) con `setCrosshairPosition`, y la quita (`clearCrosshairPosition`) si esa hora todavía no cerró. Al revés, la vela de 1h lleva la mira a su primera vela de 15m. Un indicador de "estoy sincronizando" evita el rebote entre los dos.
- **No** se sincroniza el rango visible: la gracia de tener 1h al lado es ver más días que en 15m. Los dos siguen la última vela al avanzar.

**Velas de a una.** `append` recorre `appended['15m']` y `appended['1h']` en orden y llama `update()` en la vela y en cada línea. Un indicador `null` se manda como punto vacío (`{ time }`), que deja el hueco en la línea. Si el prototipo muestra que un lote grande (más de N velas, N medido) es lento con `update()`, `append` usa `setData` con la serie acumulada para ese lote; quien lo llama no se entera.

**Seguir la última vela y no ver más allá.** `shiftVisibleRangeOnNewBar` (por defecto) sigue la última vela mientras se está en el borde. `subscribeVisibleLogicalRangeChange` detecta si el CEO se fue hacia atrás y avisa por `onFollowChange` para mostrar "Volver a la última vela (R)"; `recenter` usa `scrollToRealTime()`. `fixRightEdge: true` con un `rightOffset` chico deja solo el margen vacío a la derecha (el prototipo confirma cómo se combinan). Del lado derecho no hay datos: no hay nada que ocultar, solo es lo que pide el designer.

**Tiempo de sesión.** `chart-options.ts` arma las opciones de los dos gráficos:

- `timeScale.tickMarkFormatter` devuelve **siempre** `hh:mm` (de `format/session-time.ts`), para cualquier `TickMarkType`. En los cortes de día, mes o año (que Lightweight Charts rotularía con la fecha ficticia del 2000) devuelve `00:00`.
- `localization.timeFormatter` (la etiqueta de la mira) devuelve "vela +37 · 21:15" en 15m y "21:00" en 1h. El número de vela es `(t − startBarT) ÷ 900`.
- `localization.locale: 'es-PY'` y `localization.priceFormatter` con `format/numbers.ts`, para que el eje de precios diga "67.250,00".
- La fecha ficticia (2000-01-01) no aparece nunca porque los dos formateadores la reemplazan; un test lo comprueba para todos los `TickMarkType`.

**Marcadores y líneas.** `createSeriesMarkers` sobre la serie de velas: "Inicio" en `startBarT` (en 15m; si quedó fuera de las velas recibidas, no se dibuja) y "Última cerrada" en la última vela de 1h, que se reemplaza en cada vela de 1h nueva. En TB-47, `setPlan` crea tres `createPriceLine` (Entrada gris, Stop rojo, Objetivo verde, cada una con `title` de texto, porque el color no puede ser la única señal) y el marcador de la señal, y guarda los manejadores para borrarlos con `removePriceLine`.

**Atribución.** El pie de la página (`Attribution.tsx`) lleva "Gráficos: TradingView Lightweight Charts" con el enlace a https://www.tradingview.com, y el texto que exija el `NOTICE` del paquete (quien implemente lo copia de `node_modules/lightweight-charts/NOTICE`). Con el pie, `layout.attributionLogo` va en `false` para no tapar la esquina de los gráficos, **salvo que el NOTICE exija el logo**: en ese caso queda en `true` en el gráfico de 15m (decisión 4).

### El orquestador de la sesión: `session/practice-session.ts`

El otro módulo profundo: toda la lógica de la pantalla de práctica sin React, sin DOM y sin Lightweight Charts, así que se prueba por su interfaz con la API falsa y un temporizador falso.

```ts
createPracticeSession(deps: {
  api: PracticeApi;
  charts: { reset(view: SessionView): void; append(a: SessionDelta['appended']): void };
  timer: { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
}): {
  load(id: string): Promise<void>;
  stepOnce(): void; togglePlay(): void; pause(): void; faster(): void; slower(): void;
  retry(): void; finish(): Promise<void>;
  getState(): SessionState; subscribe(listener: () => void): () => void;   // para useSyncExternalStore
}
```

`SessionState` lleva solo lo que muestra React: `status` (`loading`, `ready`, `not_found`, `error`, `finished`), `step`, `playing`, `speed`, `inFlight`, `atEnd`, `notice` (`advance_failed` o `null`), el resumen de la última vela de 15m y de 1h (precio, RSI, ADX: para la barra superior y la etiqueta accesible), `announcement` (el texto de `aria-live`, que cambia solo al pausar, avanzar una vela o frenar) y, desde TB-47, `pendingSignal`. **Las velas no viven en el estado de React:** van directo al controlador de gráficos.

Comportamiento:

- **Un pedido a la vez.** Si hay un `advance` en vuelo, `stepOnce` y el temporizador no mandan otro: se ignoran (nunca se acumulan). Mantener `→` apretado avanza al ritmo del servidor.
- **Reproducir.** Velocidades 1, 2, 5, 10 y 20 velas/s (por defecto 2). `speed.ts` calcula el paso: intervalo `max(1000 ÷ velocidad, 100 ms)` y `count = velocidad × intervalo ÷ 1000` (a 20 velas/s, un pedido de 2 velas cada 100 ms). El siguiente pedido se programa recién cuando volvió el anterior: si el servidor tarda, la velocidad real baja sola en lugar de encolar.
- **Frena** al llegar `stop` (`end_of_data` en TB-46; `signal` en TB-47), al fallar un pedido y cuando la pestaña se oculta (`visibilitychange`; ver decisión 5).
- **409 `SESSION_STEP_MISMATCH`:** la sesión avanzó por otro lado (otra pestaña, o un pedido que llegó al servidor pero cuya respuesta se perdió). Pausa, pide `GET /api/sessions/:id`, llama `charts.reset(view)` y sigue con el `step` nuevo. Sin mensaje: el gráfico queda al día.
- **409 `SESSION_FINISHED`:** navega al resumen.
- **Error de red, tiempo límite o 5xx al avanzar:** pausa, deja el gráfico como estaba y pone `notice: 'advance_failed'` ("No se pudo avanzar. Reintentá." con "Reintentar"). Sin reintentos automáticos: el servidor es local; si no responde, está caído. `retry` repite con el `step` actual (si el pedido anterior sí había entrado, vuelve un 409 y se resincroniza).
- **404 `SESSION_NOT_FOUND`** al cargar: `status: 'not_found'` ("No encontramos esa sesión.").

### El cliente de API: `api/practice-api.ts`

```ts
interface PracticeApi {
  createSession(): Promise<SessionView>;
  listSessions(q: { status?: 'open' | 'finished'; limit?: number; before?: number }): Promise<SessionList>;
  getSession(id: string): Promise<SessionView>;
  advance(id: string, body: { fromStep: number; count: number; timeframe: '15m' }): Promise<SessionDelta>;
  finish(id: string): Promise<SessionView>;
  discard(id: string): Promise<void>;     // pedido al backend (decisión 12 del CEO)
}
```

- `createHttpApi()` usa `fetch` con rutas relativas (`/api/...`): el mismo origen en uso normal y detrás del proxy en desarrollo. `Content-Type: application/json` en los `POST` (el servidor exige JSON). Tiempo límite con `AbortSignal.timeout` (15 s; crear una sesión es lo más lento) y cancelación con un `AbortSignal` del llamador al cambiar de pantalla.
- Toda respuesta pasa por el esquema del contrato. Un error HTTP se convierte en `ApiError { kind: 'http', status, code }` con el `code` estable del servidor; un fallo de red o de tiempo, en `ApiError { kind: 'network' }`; una respuesta que no cumple el esquema, en `ApiError { kind: 'contract' }`. **Ninguna pantalla muestra el `message` ni el `code`:** cada pantalla traduce el tipo a los textos del designer.
- `createFakeApi({ seed })` implementa la misma interfaz en memoria: velas sintéticas (paseo aleatorio con semilla) con `t` ya en tiempo de sesión, los mismos 409 y `end_of_data`, y opciones para forzar errores. Es la segunda implementación real de la interfaz: la usan los tests y el desarrollo antes de que el servidor exista (`pnpm web:dev` con `VITE_PRACTICE_FAKE_API=1`). En el build de producción no se incluye (se importa de forma condicional con `import.meta.env`, que Vite elimina).

### Atajos: `keys/shortcuts.ts` y `use-shortcuts.ts`

- `keyToCommand({ key, repeat, ctrl, meta, alt, targetIsEditable, dialogOpen }, { pendingSignal })` → `'step' | 'togglePlay' | 'faster' | 'slower' | 'recenter' | 'help' | null` (TB-47 suma `'nextSignal'`, `'take'`, `'skip'`, `'reason1'`…`'reason8'`, `'continue'`). Puro y probado.
- Se usa `event.key`, no `event.code`, para que `+`, `-` y `?` funcionen con el teclado latinoamericano o español del CEO: `→` es `ArrowRight`; `+` acepta `+` (y `=` en teclados de EE. UU.); `-` acepta `-`; `R` acepta `r` y `R`.
- Nada se activa con Ctrl, Cmd o Alt apretados (no se pisan atajos del navegador), con el foco en un campo de texto o con un `<dialog>` abierto (salvo `Esc`, que lo maneja el diálogo).
- **Espacio:** `preventDefault()` en `keydown` y en `keyup`, para que no haga scroll ni active además el botón que tenga el foco (si no, reproducir se activaría dos veces).
- `use-shortcuts.ts` es el único `addEventListener('keydown')` de la página; despacha al orquestador.

### Formatos

- **`format/numbers.ts`:** `Intl.NumberFormat('es-PY', …)` con **`useGrouping: 'always'`**: en español, CLDR no agrupa los números de 4 cifras ("1426" en lugar de "1.426"), y el designer pide "1.426" y "1.923 USDT". Precios con 2 decimales, BTC con 4, R con 2 y signo explícito (`signDisplay: 'always'`), porcentajes con 2.
- **`format/session-time.ts`:** `clock(t)` → `hh:mm` con `t mod 86400`; `barNumber(t, startBarT)` → `+37`; `elapsed(step)` → "9 h 15 min" o "14 d 20 h 30 min". Aritmética entera, sin `Date`.
- **`format/reveal.ts`:** las fechas de `reveal` (ISO UTC, solo con la sesión terminada) en `Intl.DateTimeFormat('es-PY', { timeZone: 'America/Asuncion', … })`: "14 mar 2023, 03:15". Es el **único** archivo del cliente que puede usar `Date`.

## Datos y estado

| Pantalla | Pide | Estado |
| --- | --- | --- |
| **Inicio** (`/`) | `GET /api/sessions?status=open&limit=1` al entrar. "Empezar sesión nueva": `POST /api/sessions` (si hay una abierta, primero la confirmación y `discard`) y navega a `/sesion/<id>` pasando la vista recién creada para no pedirla otra vez | Local de la pantalla (cargando, error, sesión abierta, creando). El botón queda deshabilitado mientras crea (sin doble envío) |
| **Práctica** (`/sesion/<id>`) | `GET /api/sessions/:id` al entrar (salvo que venga de crearla); `POST …/advance` con `count` según la velocidad; `POST …/finish` | El orquestador (`useSyncExternalStore`). Las velas, en el controlador de gráficos |
| **Resumen** (`/sesion/<id>/resumen`) | `GET /api/sessions/:id` (con `reveal`). Si llega de `finish`, usa esa respuesta | Local |

- **En la URL:** solo la ruta y el id (UUID al azar, no dice nada de la fecha). La velocidad y el estado de reproducción no van en la URL.
- **Caché:** ninguna entre pantallas. La sesión es del servidor (`data/practice/practice.db`); el cliente la vuelve a pedir al entrar. El servidor manda `Cache-Control: no-store` en `/api`.
- **Global:** nada. No hay sesión de usuario, tema ni preferencias compartidas.
- **Retomar:** al recargar la página, `GET` devuelve como mucho las últimas 3.000 velas de cada temporalidad (`stateCandleLimit`). En una sesión larga, el gráfico muestra menos historia que antes de recargar; es aceptable y no hace falta paginar hacia atrás.
- **Lo que el cliente nunca tiene:** fechas reales (salvo `reveal`, después de terminar), velas posteriores al cursor y velas de 1h en formación. El cliente no calcula indicadores ni decide nada: dibuja lo que manda el servidor.

### Pedidos al backend

Para que el cliente cumpla las decisiones del CEO y el diseño de pantallas, el contrato aprobado necesita estos cambios. Ninguno agrega una fecha real. El PM los pasa al arquitecto de backend antes de su Parte 1 (los campos de la vista) y su Parte 3 (los endpoints):

1. **EMA 50 y 200 de 15m** en cada vela de 15m (`emaFast`, `emaSlow`), por la decisión 3 del CEO. Son solo de pantalla (la estrategia no las usa), así que su ventana la elige el backend (una EMA 200 necesita más de 200 velas para estabilizarse). Las `hourlyEma*` y `hourlyAdx` de las velas de 15m no las dibuja ninguna pantalla: si TB-47 no las necesita, conviene sacarlas.
2. **`startBarT`** en `SessionView`: el tiempo de sesión de la vela 0 (la de 15m que cierra en el inicio). Sin él, el cliente no puede numerar las velas ("vela +37") ni poner el marcador "Inicio" después de recargar.
3. **`seq`** (número de sesión: 1, 2, 3…) en la vista y en la lista, para "Sesión 5". Si no, el cliente deja de mostrar el número.
4. **Descartar y una sola abierta** (decisión 12): `POST /api/sessions/:id/discard` (estado `discarded`, sin `reveal`; su tramo cuenta como visto para la decisión 2), y `POST /api/sessions` con una sesión abierta responde 409 `OPEN_SESSION_EXISTS`.
5. **El contrato en `src/practice/contract.ts`**, con los tipos del servidor salidos de ahí y la prueba de esquema en `http.test.ts`.
6. **La hora de cada vela** (`m`, minuto del día en Asunción), solo si el CEO elige la opción B de la decisión 1.
7. **Opcional:** `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:` en los estáticos. El build de Vite no tiene scripts en línea; es una barrera más contra contenido inyectado.

## Web y móvil

Solo web, escritorio, local. No hay app publicada ni versiones viejas conviviendo: el build se arma con el mismo código que el servidor (ver "Scripts"), así que cliente y API siempre van juntos.

## Rendimiento, errores y sin conexión

- **Peso:** React y React DOM (~60 KB gzip), Lightweight Charts (~63 KB), Zod (~15 KB) y la aplicación: unos 150 a 170 KB gzip. Se sirve desde 127.0.0.1, así que no hace falta carga diferida.
- **Render:** las velas no pasan por React. Durante la reproducción, React solo vuelve a pintar la barra superior (precio, número de vela) y el estado de los controles; el panel lateral no cambia salvo su contador. `memo` y compañía solo si el prototipo o el uso muestran un problema.
- **Datos en el navegador:** una sesión de 6 meses son unas 17.000 velas de 15m y 4.300 de 1h, por 4 series cada una. El prototipo mide que entra con holgura.
- **Errores:** los de la tabla de estados del designer, sin códigos ni trazas: servidor caído al cargar ("No se pudo hablar con el servidor del panel…" con "Reintentar"), al avanzar (barra "No se pudo avanzar. Reintentá."; el gráfico queda), sesión inexistente, fin de los datos (barra con "Terminar sesión"; avanzar y reproducir deshabilitados), `NO_VALID_START` ("no alcanzan para empezar una sesión"). Una respuesta que no cumple el contrato se trata como error del servidor.
- **Sin conexión:** no aplica (local, sin internet). Las fuentes son las del sistema: nada se baja de afuera.

### Accesibilidad (cómo se construye lo que pide el designer)

- Cada gráfico va en un contenedor `role="img"` con `aria-label` que arma el componente desde el resumen de la última vela del estado; una región `aria-live="polite"` oculta lee `announcement`. Las dos se actualizan solo en los eventos que nombra el designer, no en cada vela de la reproducción.
- Diálogos con `<dialog>` y `showModal()`: el foco queda atrapado y vuelve solo al botón que los abrió.
- Orden del DOM: barra superior, controles, panel lateral y gráficos al final (el orden de tabulación es el del designer sin `tabindex` positivos).
- Foco visible con `--foco` en todo lo interactivo; cada botón con atajo lo muestra en el texto.

## Configuración y herramientas

**`web/tsconfig.json`** (no hereda del de Node para no arrastrar `types: ["node"]`):

- `target`/`lib`: ES2023 más `DOM` y `DOM.Iterable`; `module: ESNext`, `moduleResolution: Bundler`, `jsx: react-jsx`, `types: ["vite/client"]`.
- Las mismas banderas estrictas del proyecto (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noImplicitOverride`).
- `include: ["src", "prototype", "../src/practice/contract.ts"]`; `tsBuildInfoFile` propio en `node_modules/.cache/`.

**Raíz:** el `tsconfig.json` de Node no incluye `web/` (hoy ya no lo hace); `vite.web.config.ts` entra solo por `*.config.ts`. `pnpm typecheck` pasa a correr los dos: `tsc --noEmit --incremental && tsc -p web --noEmit --incremental`. La CI no cambia.

**ESLint** (`eslint.config.js`):

- `web/dist/` y `web/prototype/` en `ignores` (este último hasta borrarlo).
- `projectService` encuentra solo el `web/tsconfig.json` para los archivos de `web/`.
- Para `web/**`: `eslint-plugin-react-hooks` (reglas de hooks), y `no-restricted-imports` que prohíbe `node:*`, cualquier archivo de `src/` salvo `src/practice/contract`, y `lightweight-charts` fuera de `web/src/chart/`.
- Para `web/src/**` salvo `format/reveal.ts`: `no-restricted-globals` con `Date`, con el mensaje "El cliente no maneja fechas reales: el tiempo de sesión se formatea en format/session-time.ts". Es la regla dura del encargo, escrita donde la CI la verifica.

**Vitest** (`vitest.config.ts`): dos proyectos con `test.projects`:

- `node`: el actual (`src/**/*.test.ts`, `tests/**/*.test.ts`), sin cambios.
- `web`: `web/src/**/*.test.{ts,tsx}`, entorno `happy-dom`, el plugin de React.

`pnpm test` y `pnpm vitest related <archivos> --run` corren los dos sin cambios en los comandos del `CLAUDE.md`.

**Vite** (`vite.web.config.ts`): `root: 'web'`, `build.outDir: 'dist'` (queda `web/dist`, ya ignorada por `dist/` del `.gitignore`), `emptyOutDir: true`. Servidor de desarrollo:

- `host: '127.0.0.1'`, `port: 5173`, `strictPort: true`.
- Proxy de `/api` a `http://127.0.0.1:4646` con **`changeOrigin: true`** y la cabecera **`Origin` reescrita a `http://127.0.0.1:4646`**. Sin las dos, el servidor rechaza los pedidos del proxy: el `Host` llegaría como `127.0.0.1:5173` (421) y el `Origin` de los `POST` como `http://127.0.0.1:5173` (403). El servidor no se afloja para desarrollo.

### Scripts

| Script | Qué hace |
| --- | --- |
| `pnpm web:dev` | `vite --config vite.web.config.ts`: el cliente con recarga en caliente en `http://127.0.0.1:5173`. Necesita `pnpm practice` corriendo en otra terminal, o `VITE_PRACTICE_FAKE_API=1` para trabajar con la API falsa |
| `pnpm web:build` | `vite build --config vite.web.config.ts`: arma `web/dist` |
| `pnpm practice` | `pnpm web:build && tsx src/commands/practice.ts`. **Arma el cliente antes de arrancar**, para no servir nunca un build viejo contra una API nueva después de un `git pull`. Suma 2 a 5 s a un arranque que ya tarda 3 a 8 s. `pnpm practice --port 5000` sigue funcionando: pnpm agrega los argumentos al final, que es el comando del servidor |

## Tests

Sin red ni servidor real: los tests del cliente usan `createFakeApi` o un `fetch` falso.

| Qué | Archivo | Casos |
| --- | --- | --- |
| **Sin fechas en pantalla** | `chart-options.test.ts` | `tickMarkFormatter` devuelve `^\d\d:\d\d$` para todos los `TickMarkType` y para `t` en cortes de día, mes y año; `timeFormatter` devuelve "vela +n · hh:mm"; ninguno devuelve "2000" ni nombres de mes o día |
| **Tiempo de sesión** | `session-time.test.ts` | `clock(946684800) = '00:00'`, `clock(946684800 + 76500) = '21:15'`; `barNumber` con negativos y 0; `elapsed` con minutos, horas y días |
| **Números** | `numbers.test.ts` | "67.250,00", "1.426" (agrupa 4 cifras), "+1,92 R", "-1,04 R", "-0,52%" |
| **Fecha revelada** | `reveal.test.ts` | ISO UTC → hora de Asunción, con un caso de horario de verano (2023) y uno sin (2025) |
| **Datos de series** | `series-data.test.ts` | Una `Bar` da la vela y un punto por línea; `null` da un punto vacío; el orden se conserva |
| **Contrato** | `practice-api.test.ts` | Respuesta válida se parsea; campo faltante o de más da `contract`; 409 con `SESSION_STEP_MISMATCH` da `http` con su código; red caída y tiempo límite dan `network`; los `POST` llevan `Content-Type: application/json` |
| **Orquestador** | `practice-session.test.ts` (API falsa y temporizador falso) | Un paso suma 1 y llama `append` una vez; con un pedido en vuelo, `stepOnce` se ignora; reproducir a 2 y a 20 velas/s pide lo que dice `speed.ts` y nunca dos a la vez; `end_of_data` frena y marca `atEnd`; error de red pausa, pone `notice` y no toca el gráfico; `retry` después de un pedido que sí entró da 409, resincroniza con `reset` y sigue; `SESSION_FINISHED` pide ir al resumen; ocultar la pestaña pausa |
| **Atajos** | `shortcuts.test.ts` | Cada tecla da su comando; con Ctrl/Cmd/Alt, en un campo de texto o con un diálogo abierto, `null`; `+` y `=`; `r` y `R` |
| **Enrutador** | `router.test.ts` | Las cuatro rutas, un id que no es UUID da "no encontrada", `navigate` y atrás del navegador |
| **Pantallas** | `HomeScreen.test.tsx`, `PracticeScreen.test.tsx`, `SummaryScreen.test.tsx` (Testing Library con la API falsa y el controlador de gráficos reemplazado por uno falso) | Esqueleto mientras carga; sesión en curso con "Continuar"; "Empezar" deshabilitado mientras crea; confirmación al empezar con una abierta; `NO_VALID_START`; servidor caído con "Reintentar"; barra de fin de datos con avanzar deshabilitado; diálogo de terminar y el foco que vuelve; sesión inexistente; el resumen con el período revelado; el pie con la atribución y su enlace |
| **Sin fechas en el cliente** | `pnpm lint` | La regla de `Date` falla fuera de `format/reveal.ts`; `lightweight-charts` fuera de `chart/` falla |

El controlador de gráficos (`practice-charts.ts`) no se prueba en Vitest (necesita un lienzo real): su lógica está en `chart-options.ts` y `series-data.ts`, que sí se prueban, y lo visual lo verifican el prototipo y el tester en el navegador.

## Lugar para los siguientes

- **TB-47:** `SessionDelta.stop.reason === 'signal'` → el orquestador pausa y guarda `pendingSignal`; mientras exista, `stepOnce`, `togglePlay` y "Próxima señal" no hacen nada y el componente lleva el foco a la tarjeta y anuncia "Decidí la señal antes de seguir." (decisión 5 del CEO). "Próxima señal" es un bucle de `advance` con `count = maxAdvance` hasta que llegue un `stop`. `setPlan` del controlador dibuja las líneas. La tarjeta es un componente nuevo en `SidePanel.tsx` con su formulario (motivo obligatorio al saltear, decisión 7); `keyToCommand` suma sus teclas. La API suma `decide()`.
- **TB-48:** una pantalla nueva (`/metricas`) con tablas; usa el mismo cliente de API y los mismos formatos. Sin gráficos nuevos.
- **TB-50:** la misma pantalla de práctica con otra fuente: un orquestador "en vivo" que recibe velas del servidor (eventos) en lugar de pedirlas, y los mismos `reset` y `append` del controlador. Lo que cambia en el controlador son los formateadores de tiempo (en vivo se ven las fechas): se agrega ese parámetro en TB-50, no antes.

## Plan de implementación

Cada parte deja `pnpm typecheck`, `pnpm lint` y `pnpm test` en verde y tiene hasta unos 8 archivos. Antes de la Parte 0, el CEO aprueba las dependencias.

| Parte | Qué | Archivos | ¿En paralelo con el backend? |
| --- | --- | --- | --- |
| **0. Base y prototipo de rendimiento** | Dependencias y scripts; configuración de TypeScript, ESLint, Vitest y Vite; el prototipo | `package.json`, `tsconfig.json` (solo el script, si hace falta), `web/tsconfig.json`, `vite.web.config.ts`, `eslint.config.js`, `vitest.config.ts`, `web/prototype/index.html`, `web/prototype/main.ts` | **Sí**, desde ya: no usa la API |
| **1. Contrato y cliente de API** | `src/practice/contract.ts` (si el backend no lo creó), `api/practice-api.ts` y su test, `api/fake-api.ts` y su test | 5 | **Sí**, con la API falsa. Hay que acordar el contrato con el backend **antes de su Parte 3**; si su Parte 1 ya lo creó, esta parte lo importa |
| **2. Formatos y gráficos** | `format/numbers.ts`, `format/session-time.ts`, `format/reveal.ts` con sus tests; `chart/chart-options.ts`, `chart/series-data.ts` con sus tests; `chart/practice-charts.ts`. Borra `web/prototype/` | 8 (más el borrado) | **Sí**, con datos de la API falsa |
| **3. Orquestador y atajos** | `session/practice-session.ts`, `session/speed.ts`, `keys/shortcuts.ts`, cada uno con su test; `keys/use-shortcuts.ts` | 7 | **Sí**, con la API falsa |
| **4. Esqueleto e inicio** | `web/index.html`, `main.tsx`, `app/App.tsx`, `app/router.ts` y su test, `text.ts`, `styles/tokens.css`, `styles/app.css`, `screens/HomeScreen.tsx` y su test, `components/Attribution.tsx` | 8 a 10: si se pasa, el test de `HomeScreen` va a la Parte 5 | **Sí**, con la API falsa |
| **5. Pantalla de práctica** | `screens/PracticeScreen.tsx` y su test, `components/TopBar.tsx`, `Controls.tsx`, `SidePanel.tsx`, `ChartsArea.tsx`, `NoticeBar.tsx`, `ShortcutsDialog.tsx` | 8 | **Sí**, con la API falsa |
| **6. Terminar, resumen y conexión real** | `ConfirmDialog.tsx`, `Skeleton.tsx`, `screens/SummaryScreen.tsx` y su test; `package.json` (`practice` con el build); `docs/practice.md` (sección del cliente); `CLAUDE.md` (comandos `web:dev`, `web:build` y `web/` en "Estructura"); `docs/project-map.md` | 8 | **No**: necesita la Parte 4 del backend (`pnpm practice` andando) y los pedidos 2 a 4 en la API. Se prueba de punta a punta con el servidor real y la caché |

**Coordinación con el backend:**

- Backend 1 (configuración, indicadores, sesión) y 2 (store) corren a la vez que las Partes 0 a 5 del cliente.
- Los pedidos 1 a 3 (EMA de 15m, `startBarT`, `seq`) entran en la Parte 1 del backend; el 4 (`discard` y `OPEN_SESSION_EXISTS`) y el 5 (contrato y test de esquema), en su Parte 3. La API falsa del cliente los implementa desde el principio, así que la Parte 6 solo verifica que el servidor real se comporte igual.
- Backend 4 (comando) y la Parte 6 del cliente tocan los dos `package.json` y `CLAUDE.md`: van en orden (primero backend 4) para no pisarse.

### Prototipo de rendimiento (Parte 0)

Una página aparte (`web/prototype/`, se abre con `pnpm web:dev` en `/prototype/`), con datos sintéticos, sin servidor:

- **Montaje:** los dos gráficos con sus cuatro paneles como en la sección "Estructura": 15m con velas, 2 EMA y RSI con 2 niveles; 1h con velas, 2 EMA y ADX con 1 nivel; 3 líneas de precio y 2 marcadores; mira sincronizada.
- **Carga:** `setData` con 1.920 velas de 15m y 480 de 1h (la carga real de 20 días).
- **Medición:**
  1. 10.000 velas de 15m (y 2.500 de 1h) de a una con `update()` en todas las series, a 20 velas/s con temporizador;
  2. las mismas lo más rápido posible;
  3. lotes de 672 velas (el tope de `advance`).
- **Qué se mide:** tiempo de cada tick (`performance.now`, p50 y p95), tareas largas (`PerformanceObserver` de `longtask`), memoria al final (`performance.memory` en Chrome), y que el mouse sobre el gráfico con 12.000 velas no se trabe.
- **Criterio de aceptación:** p95 del tick a 20 velas/s menor a 8 ms; ninguna tarea larga de más de 50 ms durante la reproducción; un lote de 672 velas en menos de 100 ms (si no, se fija el umbral desde el cual `append` usa `setData`); memoria menor a 150 MB.
- **Además confirma:** cómo se combinan `fixRightEdge` y `rightOffset`; que `setCrosshairPosition` no rebota entre los dos gráficos; que los formateadores no dejan ver la fecha con el zoom al máximo; las capas HTML de rótulos por panel; y qué exige el `NOTICE` sobre la atribución.

Los números van a un comentario del ticket TB-46 y a este documento. No es una prueba para decidir sobre la estrategia, así que no sigue el protocolo de validación (regla 8). **Si no cumple**, primero se ajusta (`setData` por lotes, menos velas visibles); si igual no cumple, se vuelve con KLineChart como alternativa (otra decisión del CEO).

#### Resultados (2026-12-11)

Medidos en el Chrome del CEO (el prototipo se borró en la Parte 2; su montaje quedó en `chart/practice-charts.ts`):

| Qué | Resultado | Criterio |
| --- | --- | --- |
| Carga inicial con `setData` (1.920 velas de 15m y 480 de 1h) | 5,7 ms | sin criterio |
| 20 velas/s con temporizador | tick p50 1,2 ms, p95 3,5 ms, máximo 8,2 ms; sin tareas largas | p95 < 8 ms y ninguna tarea larga: **pasa** |
| Máxima velocidad (11.920 velas de 15m) | tick p50 0,2 ms, p95 0,4 ms | sin criterio |
| Mouse y zoom con 11.920 velas | cuadro p95 14,2 ms; 6.372 movimientos, 6.357 sincronizaciones, **0 ecos** | sin trabarse: **pasa** |
| A ojo | todo se veía bien | |
| Lotes de 672 velas | **no se midió** | |
| Memoria | **no se midió** | |

**Decisión del PM sobre los lotes:** `append` usa `setData` con la serie acumulada cuando el lote pasa un umbral, y `update()` vela por vela por debajo. El umbral es configurable (`PracticeChartsOptions.setDataThreshold`, por defecto `DEFAULT_SET_DATA_THRESHOLD = 200` velas de 15m). Queda pendiente medir un lote de 672 velas y la memoria cuando TB-47 ("Próxima señal") use lotes grandes, y ajustar el umbral con esos números.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| **Una fecha aparece en pantalla** (la fecha ficticia del 2000 en un corte del eje, un formateador por defecto) | Los dos formateadores se reemplazan siempre y un test los recorre con todos los `TickMarkType`. La regla de ESLint prohíbe `Date` fuera de `reveal.ts` |
| **La hora del eje se corre una hora** en sesiones de 2021 a 2024 que cruzan un cambio de horario de Asunción (ancla única) | Decisión 1 |
| **El proxy de desarrollo choca con las defensas del servidor** (`Host`, `Origin`) | `changeOrigin` y `Origin` reescrito en `vite.web.config.ts`; la Parte 6 lo verifica contra el servidor real |
| **Se sirve un build viejo** contra una API nueva | `pnpm practice` arma el cliente cada vez |
| **El contrato del cliente y el del servidor se separan** | Un solo `contract.ts`; el servidor lo usa en sus tipos y lo prueba en `http.test.ts` |
| **Lightweight Charts no rinde** con cuatro paneles y velas de a una | El prototipo va primero, con criterio de aceptación y una salida (`setData` por lotes o KLineChart) |
| **Reproducir dispara pedidos de más** | Un pedido a la vez; el siguiente se programa al volver el anterior; probado con temporizador falso |
| **Espacio activa dos cosas** (el atajo y el botón con foco) | `preventDefault` en `keydown` y `keyup`; probado en el test de la pantalla |
| **El orden de las partes pisa archivos compartidos** (`package.json`, `CLAUDE.md`, `contract.ts`) | Orden fijo en "Coordinación con el backend" |

## Decisiones para el CEO

1. **La hora del eje y el horario de verano.** Con el ancla a la medianoche de Asunción, el cliente calcula la hora como `t mod 86400`. Asunción tuvo horario de verano hasta octubre de 2024. En una sesión de 2021 a 2024 que cruza un cambio, la hora queda corrida una hora desde ese punto: pasa en cerca de 1 de cada 5 sesiones. Además, el contexto de la señal de TB-47 ("Hora (Asunción)") la calcularía bien y no coincidiría con el eje.
   - **A.** Aceptar la diferencia: sin cambios en la API.
   - **B.** El servidor manda en cada vela su minuto del día en Asunción (`m`) y el cliente rotula el eje y la mira con ese valor. Es exacto en todos lados, cuesta un número por vela y deja ver un salto de una hora en el día del cambio (pista leve de la estación, que el designer ya aceptó).
   - **Recomiendo B**, porque viste la hora justamente para juzgar el horario (el motivo "Mal horario" de TB-47).
2. **Dependencias nuevas** (tabla de abajo). **Recomiendo aprobarlas:** todas van en `devDependencies` y no llegan a la instalación de producción.
3. **Pedidos al backend 1 a 5** (EMA de 15m, `startBarT`, `seq`, `discard` con una sola sesión abierta, contrato compartido). **Recomiendo aprobarlos** antes de que el backend empiece su Parte 3: son los que hacen falta para cumplir tus decisiones 3 y 12 y el diseño de pantallas.
4. **Atribución:** pie de página con el texto y el enlace, sin el logo dentro de los gráficos, salvo que el `NOTICE` del paquete exija el logo. **Recomiendo esto.**
5. **La reproducción se pausa al ocultar la pestaña.** El diseño de pantallas no lo dice. Si no se pausa, el navegador frena los temporizadores de las pestañas ocultas y la sesión avanzaría lento sin que la veas. **Recomiendo pausar.**
6. **`pnpm practice` arma el cliente antes de arrancar** (2 a 5 s más), para no servir nunca un build viejo. La alternativa es correr `pnpm web:build` a mano después de cada actualización. **Recomiendo armarlo siempre.**

### Dependencias nuevas

Todas van en `devDependencies`. Las versiones son las mayores propuestas: quien implemente fija la exacta que resuelva pnpm al instalar (queda en el lockfile), y si alguna mayor cambió, lo avisa antes de instalar.

| Paquete | Versión | Para qué | Peso en el build (gzip) | Por qué no alcanza lo que hay |
| --- | --- | --- | --- | --- |
| `lightweight-charts` | 5.4.0 (verificada en la investigación, 2026-12-09) | Gráficos | ~63 KB | El proyecto no dibuja gráficos; a mano son semanas |
| `react`, `react-dom` | 19.x | Interfaz | ~60 KB | Ver opción 2 |
| `@types/react`, `@types/react-dom` | 19.x | Tipos | 0 | |
| `vite` | la mayor que ya trae Vitest 5 (para no tener dos Vite) | Servidor de desarrollo con proxy y build | 0 | No hay herramienta de build para navegador |
| `@vitejs/plugin-react` | la compatible con esa Vite | JSX y recarga en caliente | 0 | |
| `happy-dom` | 20.x | DOM en los tests | 0 | Vitest no trae DOM |
| `@testing-library/react` (con `@testing-library/dom`) | 16.x (10.x) | Tests de pantallas | 0 | |
| `eslint-plugin-react-hooks` | 7.x | Reglas de hooks | 0 | `typescript-eslint` no las tiene |

No se suman librería de rutas, de datos, de estado, de componentes ni de estilos.

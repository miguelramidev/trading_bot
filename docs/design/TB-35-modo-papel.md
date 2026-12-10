# Modo papel: señales del DCA en vivo, registro y Telegram

- **Estado:** aprobado
- **Fecha:** 2026-12-10
- **Encargo:** un solo circuito para TB-35 (modo papel), TB-14 (registro en Postgres) y TB-13 (bot de Telegram): nace la señal del DCA con velas en vivo, se guarda, le llega al CEO, él marca qué hizo y queda registrado cómo terminó, con el mismo simulador del backtest. Después se parte en tickets.

## Contexto

**Lo que ya existe y se reutiliza:**

- `src/market/feed.ts` (`createMarketFeed`): carga el historial por REST, recibe velas cerradas por websocket (`k.x === true`), rellena huecos al reconectar con un único camino (`syncSeries`) y emite cada vela nueva **una vez y en orden** (`onCandleClosed`, con `source: 'ws' | 'rest'`). La carga inicial no se emite. Hoy sigue `1h` y `4h` (`src/config/market.ts`), 1000 velas por serie.
- `src/signals/advise.ts`: la cadena pura régimen → plan → resumen → `evaluateSignal`. Con la config por defecto, Grid (`grid_paused`) y breakout (`breakout_archived`) devuelven `none`: solo el DCA de 2 órdenes da señales.
- `src/backtest/engine.ts` (`runBacktest`): el motor vela por vela, puro y determinista. Decide en el cierre T, ejecuta en la apertura siguiente, aplica funding, avanza la posición con `dca-sim.ts` (`openDca`, `stepDca`, `applyDcaFunding`, `closeDcaAtOpen`), programa el cierre por `shouldCloseDca` en los cierres de 4h y lleva la cuenta simulada (`account.ts`: capital, "una a la vez", pérdidas del día). `data.ts` arma `SymbolData` (régimen por vela de 4h, tendencia diaria por vela de 1d, tramos contiguos) desde datos crudos con `assembleSymbolData`.
- `src/metrics/`: `computeMetrics`, `selectTrades(trades, 'all' | 'taken')` y `countSignals`, iguales para backtest, papel y real. `ClosedTrade.taken` ya está pensado para "tomadas contra todas".
- `src/db/client.ts`: `createDb` (postgres.js para Neon, pocas conexiones, la compute se duerme), `run` con un reintento solo si la falla fue antes de mandar la consulta, aviso de cuota (`53000`). `schema.ts` todavía no tiene tablas.
- `.env.example` ya trae `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` y `MODE=paper`; `src/config/env.ts` todavía no los valida.
- Decisión vigente de TB-24 (decisión 2): sin base mientras el bot corre, las señales salen igual con la nota "no se pudo registrar"; al **arrancar** sin base, el bot no emite señales hasta poder leer su estado.

**Lo que falta:** que alguien llame a `advise` con velas en vivo, siga cada señal hasta su cierre, guarde todo, mande el mensaje y reciba la respuesta del CEO. Además, `advise` del DCA necesita la tendencia diaria, y el bot en vivo no sigue velas de `1d`.

## Alcance

**Incluye:**

- El circuito en vivo del DCA en modo papel, en los 5 pares de la config, con la config por defecto.
- El seguimiento de **cada** señal aprobada con el simulador del backtest, con costos, sin depender de lo que marque el CEO ("si hubiera tomado todas").
- El esquema de TB-14: corridas, señales (aprobadas y rechazadas, con motivo), decisiones del CEO y resultados.
- El bot de Telegram de TB-13: mensaje de la señal, botones "La tomé" / "La ignoré", precio de entrada declarado (opcional), aviso de cierre recomendado, aviso de resultado y `/estado`.
- Idempotencia ante reconexiones, reinicios y updates repetidos de Telegram.
- La configuración y las variables de entorno nuevas.
- Los datos que hacen falta para la comparación backtest / "todas" / "tomadas" (el comando del informe se propone como ticket aparte).

**Queda afuera:**

- **Correr en el VPS con la rama `main`** (TB-21) y las 4 semanas que cuentan (TB-17), incluida su hipótesis escrita y commiteada antes de arrancar (regla 8).
- **Modo real** (`MODE=live`): resultados declarados por el CEO (`/abierto`, `/cerrado`), etapa de la escalera y `account_snapshots`. En papel el capital es fijo y sale de la config, así que esa tabla no se gana su lugar todavía (ver "Datos").
- **Razones a favor y en contra y puntaje** (TB-10).
- **Grid y breakout en vivo:** siguen en pausa y archivado. El diseño no los impide (el motor ya los sabe simular), pero no se prueban.
- **Comandos que operan o que cambian el estado del bot** (pausa, forzar cierre, etc.). Regla 1, y decisión 5 del CEO.
- **Notificaciones configurables** (on/silent/off por evento): descartadas por el informe de referentes; hay pocos mensajes por semana.
- **Gráficos.** La comparación es una tabla.

## Referentes

Informe: [`docs/research/TB-35-modo-papel-referentes.md`](../research/TB-35-modo-papel-referentes.md). Lo que el diseño hace con su tabla "A nuestra manera":

| Patrón | Decisión del informe | En este diseño |
| --- | --- | --- |
| Misma estrategia y simulador en backtest, papel y real (Freqtrade, Nautilus, Jesse) | Tomar | **Tomado, y llevado al extremo:** el papel no llama a `advise` ni a `dca-sim` por su cuenta; corre el mismo motor `runBacktest` sobre las velas en vivo de la corrida (sección "Opciones"). |
| Papel separado de lo real (Freqtrade: otra base) | Adaptar: columna `mode` | **Adaptado:** cada señal pertenece a una **corrida** (`runs`) con `mode` (`paper` o `live`). Una sola base; la rama `dev` de Neon para construir y `main` para las 4 semanas. |
| Evaluar solo sobre vela cerrada | Tomar | **Tomado:** el feed ya entrega solo velas cerradas; el motor decide en T con datos hasta T. |
| Precio de decisión contra precio de ejecución (Perold, Hasbrouck) | Adaptar | **Adaptado:** se guardan el precio de decisión (cierre de la vela T), el de entrada simulada (apertura siguiente con deslizamiento) y el que declara el CEO al tocar "La tomé" (opcional). |
| Curva en vivo contra backtest (QuantConnect) | Adaptar: tabla | **Adaptado:** como el papel corre el mismo motor con los mismos datos, el backtest del mismo período tiene que dar **las mismas operaciones**. La comparación es operación por operación (coinciden / solo en vivo / solo en backtest) más la tabla de métricas. |
| Registrar ignoradas y rechazadas | Tomar | **Tomado:** se guarda toda señal emitida (aprobada o rechazada, con código y motivo); las ignoradas y sin respuesta se siguen igual que las tomadas. |
| Botones y editar el mensaje | Adaptar | **Adaptado:** botones inline, `answerCallbackQuery` siempre, edición del mensaje con lo marcado y la hora de Asunción; se puede cambiar mientras la señal simulada siga abierta (ver "Preguntas para el CEO", 2). |
| Anti-duplicados: clave natural + `ON CONFLICT DO NOTHING` | Adaptar (inferencia del informe) | **Tomado:** clave única (corrida, par, estrategia, cierre T); se manda a Telegram solo lo que el insert devolvió. En las decisiones, clave única por `update_id`. |
| Al reiniciar, reconciliar con las velas | Adaptar | **Tomado:** el estado del papel se **recalcula** con las velas desde el inicio de la corrida; no se guarda estado de simulación en la base. |
| Comandos de solo lectura | Adaptar: `/estado` | **Tomado `/estado`.** `/resumen` queda afuera: el informe de la comparación es un comando de consola (ticket aparte). |
| Notificaciones configurables | Descartar | Descartado. Lo único configurable son las horas sin sonido. |
| Comandos que operan | Descartar | Descartado (regla 1). |
| Billetera simulada con libro de órdenes | Descartar el libro | Descartado: se usa el deslizamiento del backtest. |
| `account_snapshots` solo ante eventos | Adaptar | **Postergado:** en papel el capital es fijo; llega con el modo real. |
| Mensaje con par, dirección, entrada, stop, TP | Tomar | Tomado, sin las razones (TB-10) por decisión del CEO. |

## Opciones

La pregunta de fondo es cómo seguir cada señal "con el mismo simulador del backtest" sin duplicar lógica, y cómo sobrevivir a reconexiones y reinicios.

### Opción A: plegado incremental propio

Un módulo nuevo en `tracking/` llama a `advise` en cada cierre de 1h y, para la señal abierta, llama a `openDca`, `applyDcaFunding`, `stepDca` y `closeDcaAtOpen` en el mismo orden que el motor. El estado (posición simulada, pérdidas del día) vive en memoria y se reconstruye de la base al reiniciar.

- **Ventajas:** cada cierre hace poco trabajo; no toca el motor.
- **Desventajas:** duplica la orquestación del motor (orden de cierres programados, entradas, funding, paso de la vela, cierre por régimen, cuenta, "una a la vez", qué cuenta como hueco). Es justo la parte donde backtest y papel pueden divergir sin que nadie lo note. Hay que guardar o reconstruir estado de simulación, y decidir qué pasa con los cierres que ocurrieron mientras el bot estuvo caído. Costo: medio a alto, más un test de paridad que mantener para siempre.

### Opción B (recomendada): reejecutar el motor del backtest sobre la corrida

En cada cierre, el papel arma `BacktestData` con las velas en vivo desde el inicio de la corrida (con la misma historia previa que carga el backtest) y corre `runBacktest` sobre `[inicio de la corrida, T)`. Del resultado salen las señales emitidas, las operaciones cerradas, la posición abierta y los cierres programados. Una función pura compara eso con lo ya registrado y produce los efectos nuevos (insertar, mandar, editar).

- **Ventajas:**
  - **Mismo código por construcción** (regla 7): no hay orquestación paralela que mantener. "Todas las señales" es, literalmente, el backtest del período en vivo.
  - **Reinicios y reconexiones gratis:** el estado es una función de las velas; reiniciar es recalcular. Lo que ya está registrado no se duplica (clave única) y lo que faltó evaluar durante una caída aparece solo, marcado como atrasado.
  - **"Una a la vez" y pérdidas del día** salen de la cuenta simulada del motor, igual que en el backtest.
  - **La comparación con el backtest se vuelve una prueba:** el mismo período en la caché tiene que dar las mismas operaciones; una diferencia es un bug o un dato distinto, y se ve.
- **Desventajas:**
  - Cada cierre recalcula toda la corrida. Para 4 semanas son ~670 velas de 1h por par: barato (medirlo es parte del plan; meta < 2 s).
  - Pide cambios chicos y opcionales al motor (exponer lo que hoy descarta) y mover `assembleSymbolData` a un archivo sin SQLite.
  - Las velas viejas tienen que estar en memoria: para una corrida de 4 semanas son ~4.700 velas de 1h por par, nada.
- **Costo:** medio, concentrado en el armado de datos en vivo (historia, funding, barrera de cierre).

**Recomendación: B.** Es la única que garantiza que papel y backtest son el mismo cálculo, y además resuelve la idempotencia y la recuperación sin estado extra.

## Diseño propuesto

### Flujo

```mermaid
flowchart LR
  WS[Binance websocket + REST] --> FEED[market/feed\nvelas cerradas 1h, 4h, 1d]
  FEED --> LIVE[market/live-data\nhistoria de la corrida, funding,\nbarrera del cierre T]
  LIVE -->|cierre T completo| RUN[tracking/paper-runner]
  RUN --> REPLAY[tracking/replay\nassembleSymbolData + runBacktest\nadvise, risk/, dca-sim]
  REPLAY --> REC[tracking/reconcile\nqué es nuevo]
  REC --> STORE[(tracking/store\nPostgres)]
  STORE -->|solo lo insertado| NOTIF[notifier\nTelegram]
  NOTIF -->|La tomé / La ignoré / precio| STORE
  NOTIF -->|/estado| RUN
```

### Dónde vive cada pieza y qué es puro

| Pieza | Archivo | Puro | Red | Base | Reloj |
| --- | --- | --- | --- | --- | --- |
| Feed de velas (se agrega `1d`) | `src/market/feed.ts` (existe) | no | sí | no | timers |
| Datos de la corrida en vivo | `src/market/live-data.ts` (nuevo) | no | sí (vía `ExchangeAdapter`) | no | timers de la barrera y espera del funding |
| Armado de `SymbolData` | `src/backtest/assemble.ts` (se mueve desde `data.ts`) | sí | — | — | — |
| Motor | `src/backtest/engine.ts` (opciones nuevas) | sí | — | — | — |
| `advise`, `risk/`, `strategies/`, `dca-sim` | existen, sin cambios de lógica | sí | — | — | — |
| Recalcular la corrida | `src/tracking/replay.ts` (nuevo) | sí | — | — | — |
| Comparar con lo registrado | `src/tracking/reconcile.ts` (nuevo) | sí (recibe `now` como dato) | — | — | — |
| Registro | `src/tracking/store.ts` (nuevo) | no | — | sí | no |
| Orquestador | `src/tracking/paper-runner.ts` (nuevo) | no | — | vía `store` | sí (latencia, "atrasada") |
| Texto de los mensajes y horas sin sonido | `src/notifier/format.ts`, `src/notifier/quiet-hours.ts` (nuevos) | sí (`now` y zona como dato) | — | — | — |
| Bot de Telegram | `src/notifier/telegram.ts` (nuevo, grammY) | no | sí | no (recibe callbacks) | sí |
| Armado | `src/app.ts`, `src/index.ts` | no | | | |

`tracking/` depende de `backtest/` (motor y armado, ambos puros); `backtest/` nunca importa `tracking/`. `notifier/` no conoce la base: recibe funciones de `tracking/` para registrar decisiones y leer el estado.

### 1. Datos en vivo de la corrida (`market/live-data.ts`)

Un módulo profundo: quien lo usa pide "los datos completos hasta el cierre T" y recibe un aviso por cada cierre listo. Esconde la historia, el funding y la barrera.

- **Interfaz:** `createLiveMarketData({ adapter, feed, symbols, runStart, historyCandles, historyDays, config, logger, clock })` con `start()`, `onCloseReady(listener: (T, info: { late: boolean }) => void)`, `rawAt(T): Record<string, RawSymbolData>` y `stop()`.
- **Historia igual a la del backtest.** Al arrancar baja por REST (paginado, `startTime`) las velas desde las mismas fechas que `readSymbol` de `data.ts`: 1h y 4h desde `runStart − historyCandles × 4h`, 1d desde `runStart − historyDays días`, y funding desde `runStart − 24 h`. La fórmula de esas fechas se extrae de `data.ts` a una función compartida (`historyRange`), así hay una sola fuente. Con la misma historia, el régimen (EMA200 sembrada desde el inicio de la serie) da lo mismo en vivo y en el backtest del período.
- **Se suscribe al feed antes de bajar la historia** y fusiona por `openTime` (sin duplicados, en orden), para no perder velas que cierren durante la carga.
- **Barrera del cierre T.** Un cierre T está completo cuando llegaron las velas de 1h de los 5 pares que terminan en T, y además las de 4h si T es múltiplo de 4 h y las de 1d si T es 00:00 UTC. Recién ahí emite `onCloseReady(T)`. **Un cierre incompleto no se evalúa.** Se exige la serie de 1h hasta T, la de 4h hasta el último cierre de 4h ≤ T, la de 1d hasta el último cierre diario ≤ T y la fila de funding de los cobros vencidos. A los `closeBarrierMs` se registra `close_barrier_timeout` y se sigue esperando; a los `slowCloseBarrierMs` (tope largo para 4h, 1d y funding) se registra `close_incomplete` y T no se evalúa. Cuando llega lo que falta, el recálculo del cierre siguiente incluye T y sus señales salen como nuevas y atrasadas. `reconcile` compara además `status` y lado de lo registrado con el recálculo: toda diferencia es una divergencia (`paper_divergence`, con la clave y el estado registrado y el nuevo) y no se reemplaza ni se vuelve a anunciar nada; a una clave registrada que no es `approved` no se le asignan resultados ni avisos de cierre.
- **Funding liquidado, no el estimado.** El motor usa las filas de `fundingRate` (la última liquidada hasta T para `advise`, y cada cobro para la posición). En cada cierre T, para cada par cuyo próximo cobro (`nextFundingTime`, de `getFunding`) sea ≤ T, pide las filas nuevas con `getFundingRateHistory` y, si la del cobro todavía no está publicada, reintenta hasta `slowCloseBarrierMs`; si no aparece, registra `funding_row_late` y T no se evalúa hasta que aparezca (`close_incomplete`). Son unas 3 llamadas por par por día.
- **Filtros del par:** se toman los del arranque de la corrida y se guardan con ella (ver "Datos"). Si el refresco diario del feed trae otros, se registra `filters_changed` y se avisa por Telegram, pero la corrida sigue con los suyos: si cambiaran a mitad de corrida, recalcular el pasado cambiaría planes ya mandados.
- **Velas atrasadas.** Si el feed rellena un hueco (`source: 'rest'`), esas velas entran igual; el cierre se emite con `late: true` si `now − T > lateAfterMs`.

El feed pasa a seguir `['1h', '4h', '1d']` por defecto (`src/config/market.ts`): el DCA necesita la tendencia diaria (51 días cerrados seguidos como mínimo) y el bot en vivo hoy no la tiene.

### 2. Recalcular la corrida (`tracking/replay.ts`, puro)

`replayRun(raw, run, T) → PaperSnapshot`:

1. `assembleSymbolData` por par (régimen por vela de 4h, tendencia diaria por vela de 1d, tramos), con la config de régimen y tendencia de la corrida.
2. `runBacktest(data, spec)` con:
   - `period: { from: run.startedAt, to: T }`, `symbols` en el orden de la config;
   - `strategies`: las habilitadas, con la misma función que usa `--strategy all` (hoy en `backtest-args.ts`; se extrae para no repetirla). Hoy da `['dca']`. **No** se pasa el Grid: el motor fuerza `enabled: true` cuando se lo pide explícitamente;
   - `configs` y `costs` de la corrida (`costsOf`), `capitalMode: 'fixed'` y `fixedCapital` de la corrida;
   - las opciones nuevas del motor (abajo).
3. Devuelve `PaperSnapshot`: las señales emitidas hasta T con su plan o motivo, las operaciones cerradas, las entradas que no se pudieron abrir, la posición abierta (si hay) con su marca a mercado al último cierre, los cierres programados y el estado del día (pérdidas seguidas, ocupado o libre).

**Cambios al motor (`engine.ts`), todos opcionales y apagados por defecto,** para que el backtest siga dando exactamente lo mismo:

- `RunSpec.live?: { recordAdvice: true; keepOpenAtEnd: true }`.
- Con `recordAdvice`, `RunResult.live.advice` trae una entrada por cada `advise` que no fue `none` (y por cada `skipped_gap`): `{ t, symbol, strategy, advice, regime, dailyTrend, decisionPrice }`, donde `decisionPrice` es el cierre de la vela de 1h en T. Hoy `handleAdvice` descarta el plan y el texto del motivo.
- Con `keepOpenAtEnd`, `closeRemaining` no cierra lo abierto con `end_of_data`: lo devuelve en `RunResult.live.open` (posición, estrategia, capital), junto con `scheduledEntries` (señal en el último T, entra en la apertura siguiente), `scheduledCloses` (`{ symbol, reason, decidedAt }`) y `droppedEntries` (`{ symbol, decidedAt }`).
- La operación del DCA trae su precio de entrada simulado: `DcaPosition` guarda el precio de llenado de la base y `ClosedPosition` lo expone como `entryPrice` (aditivo; si cambia el JSON del informe, se sube `REPORT_SCHEMA_VERSION`).

Una señal aprobada se une con su operación por `(par, estrategia, openedAt = T)`: el motor abre la base en la apertura de la vela que empieza en T (el id de la operación ya es `${symbol}-${strategy}-${openedAt}`).

**`assembleSymbolData` y `historyRange` se mueven a `src/backtest/assemble.ts`** (sin importar la caché SQLite); `data.ts` los reexporta. Así el bot en vivo no carga `better-sqlite3`.

### 3. Qué es nuevo (`tracking/reconcile.ts`, puro)

`reconcile(snapshot, recorded, now, config) → Effects`, donde `recorded` es lo que ya hay en la base para la corrida (cargado al arrancar y mantenido en memoria):

- **Señales nuevas:** las entradas de `advice` cuya clave `(symbol, strategy, t)` no está registrada → insertar. Las aprobadas se marcan para mandar; con `late` si `now − t > lateAfterMs`.
- **Resultados nuevos:** cada operación cerrada o entrada caída cuya señal no tiene resultado → insertar resultado y marcar para avisar.
- **Avisos de cierre:** cada cierre programado (`close_signal`) de una señal sin `close_alert_at` → avisar y anotar.
- **Divergencias:** una señal registrada que el recálculo ya no produce (por ejemplo, porque una vela llegó tarde y cambió el orden) se registra como `paper_divergence` en el log, sin borrar nada: lo registrado y mandado es la verdad del papel. La comparación con el backtest la va a mostrar.

### 4. El orquestador (`tracking/paper-runner.ts`)

- **Arranque:**
  1. Lee `MODE`. `live` → error claro ("el modo real todavía no está implementado") y sale.
  2. Abre o retoma la corrida (ver "Corridas"). **Sin base no arranca la evaluación** (decisión 2 de TB-24): reintenta con espera creciente y registra `paper_waiting_db`; `/estado` responde que está esperando la base.
  3. Carga lo registrado de la corrida en una sola consulta por tabla: señales (clave, id, `telegram_message_id`, `notified_at`, `close_alert_at`), decisiones y resultados.
  4. Arranca el feed y los datos en vivo; hace un recálculo hasta el último cierre completo. Lo que falte (cierres durante la caída) se inserta como atrasado.
  5. Reintenta los mensajes que habían quedado sin mandar (`notified_at` nulo).
- **En cada `onCloseReady(T)`:** `replayRun` → `reconcile` → **una transacción** con todos los inserts del cierre (`ON CONFLICT DO NOTHING RETURNING id`) → Telegram solo para lo que devolvió fila → actualizar `notified_at` y `telegram_message_id`. Si no hay efectos, no toca la base.
- **Un recálculo a la vez.** Si llega otro cierre o una vela atrasada mientras corre uno, se hace uno más al terminar (se juntan).
- **Mide** `replay_ms` y `signal_latency_ms` (desde T hasta el OK de Telegram) y los registra con Pino.
- **Expone** `status()` para `/estado`, desde memoria (sin consultar la base).

### 5. Corridas

Una **corrida de papel** es el período continuo en que el bot evalúa con una configuración fija. Es lo que TB-17 compara contra el backtest del mismo período.

- Al arrancar, si no hay corrida abierta del modo, se crea con `started_at` = la próxima hora en punto (UTC) y una foto de la configuración que decide (DCA, riesgo, régimen, tendencia, comisiones, deslizamiento, pares, capital, filtros de los pares) con su hash.
- Si hay una abierta y el hash de la configuración actual **coincide**, se retoma. Si **no coincide**, el bot no arranca y lo dice ("la configuración cambió desde que empezó la corrida N; para empezar otra, `pnpm dev --new-run`"). Cambiar la config a mitad de corrida sería una variante escondida (regla 8).
- `pnpm dev --new-run` cierra la corrida abierta (`ended_at`) y abre otra.
- El cierre "oficial" al final de las 4 semanas (con `end_of_data`, igual que el backtest) va con el comando del informe (ticket T5).

### 6. Velas cerradas e idempotencia

- **Una evaluación por cierre:** el motor decide una vez por cierre T de 1h, con velas cerradas hasta T. Recalcular no evalúa "de nuevo" en el sentido que importa: produce la misma señal con la misma clave.
- **Reconexión:** el feed rellena el hueco y emite las velas faltantes en orden; el recálculo siguiente las incluye. Lo que ya estaba registrado choca con la clave única y no se manda otra vez.
- **Reinicio:** el estado se recalcula desde `started_at`. Nada de la simulación se guarda en la base: ni posiciones, ni llenados, ni pérdidas del día.
- **Clave única:** `signals (run_id, symbol, strategy, decided_at)`, con `decided_at` = T (fin exacto de la vela de 1h, `openTime + 1h`; no el `closeTime` de Binance, que termina en ...59.999). Resultados: uno por señal (`signal_id` como clave primaria). Decisiones: `telegram_update_id` único.
- **Se manda solo lo insertado:** si el insert no devolvió fila, otro proceso o un intento anterior ya la registró.
- **Un solo proceso por base y por bot de Telegram.** Long polling de grammY; dos procesos con el mismo token reciben `409 Conflict` de Telegram, que se registra y corta el arranque.

### 7. Riesgo diario y "una a la vez" en vivo

**En papel cuenta la señal simulada, no lo que tomó el CEO.** El `RiskState` de cada evaluación lo arma el motor con su cuenta simulada: la posición simulada abierta ocupa el único lugar, y las pérdidas del día son las de las operaciones simuladas. Es lo que hace el backtest, y es la única forma de que "todas las señales" sea comparable con él (decisión 3 del CEO).

Consecuencia: si el CEO marcó "La tomé" y su operación sigue abierta cuando la simulada ya cerró, el bot puede mandar otra señal. En papel no importa (no hay dinero en juego, ver "Preguntas", 1). En modo real (fuera de alcance) el lugar lo ocupa lo que el CEO tiene abierto.

Pausa por drawdown de la etapa: con capital fijo no se dispara (como la corrida fija del backtest).

### 8. Telegram (TB-13)

**Acceso.** Solo se procesan updates cuyo `chat.id` sea `TELEGRAM_CHAT_ID`. El resto se ignora sin responder y se registra `telegram_foreign_chat` (con el id del chat, sin el texto). Comandos: `/estado` y `/ayuda`. Cualquier otro texto: "Solo está disponible /estado." Ningún comando opera ni cambia la configuración.

**Horas sin sonido.** Entre `quietHours.start` (23:00) y `quietHours.end` (07:00) de `America/Asuncion`, todo mensaje sale con `disable_notification: true`. La hora se calcula con `Intl` y la zona (no con un desfase fijo). Función pura `isQuietAt(now, config)`.

**Mensaje de la señal** (HTML de Telegram, con escape; números con coma decimal; precios con los decimales del `tickSize` del par; horas en Asunción). Ejemplo ilustrativo (capital $50, stop a 3%):

```
🟢 DCA LONG · SOLUSDT
Vela de 1h cerrada a las 14:00 (Asunción) · precio de decisión 151,59

Régimen 4h: tendencia alcista · Tendencia diaria: alcista (canal de 50 días)
Pérdida máxima (todas las órdenes llenas y stop): 1,00 USDT (2,0% de 50)
Ganancia esperada (solo la base y TP): 0,10 USDT · ganancia/pérdida máx.: 0,10
Costos estimados: 0,006 USDT comisiones + 0,003 USDT funding (1 día) = 9% de la ganancia esperada

Configurar en Binance (Futures DCA, margen AISLADO)
1. Dirección: Long · Apalancamiento: 2x
2. Condición de inicio: inmediata (orden base a mercado)
3. Margen de la orden base: 3,20 USDT
4. Margen de la orden DCA: 4,80 USDT · Multiplicador de margen: 1,5
5. Órdenes DCA: 2 · Desvío de precio: 0,42% · Multiplicador de desvío: 1
6. Take profit por ronda: 1,50% (sobre el precio promedio)
7. Stop loss: 3,00% (desde la orden base)
8. Terminar tras esta ronda: sí · Agregar margen automático: no

Liquidación estimada (todo lleno): 75,80
[ La tomé ]  [ La ignoré ]
```

- Todos los campos salen del plan y del resumen que ya arma `advise` (`plan.binance`, `maxLossUsdt`, `summary.expectedProfitUsdt`, `feesUsdt`, `fundingRate` × `fundingNotionalUsdt`, `context`). El mensaje no recalcula nada.
- **R:R:** el DCA no tiene R:R por diseño (`docs/risk-and-goals.md`, "Por qué el R:R no se aplica al Grid ni al DCA"). Se muestra el cociente ganancia esperada / pérdida máxima como dato informativo, no como regla (ver "Preguntas", 8).
- El orden y los nombres del bloque siguen `BinanceDcaFields`; los "pendientes de confirmar en la app" de `docs/strategy.md` siguen pendientes y el texto se ajusta cuando se confirmen.
- **Señal atrasada:** primera línea extra "⚠️ Atrasada: la vela cerró hace N min (el bot estuvo sin datos). Mirá el precio antes de abrir."
- **Sin registro:** si la base falló, línea extra "⚠️ No quedó registrada; se reintenta. Puede llegar repetida si el bot se reinicia."

**Botones.** `callback_data` = `d:<signalId>:t` o `d:<signalId>:i` (validado con una expresión regular; el id tiene que ser una señal aprobada de la corrida abierta). Al tocar:

1. Si `update_id` ya está registrado → solo `answerCallbackQuery` ("Ya estaba registrado").
2. Si la acción es igual a la vigente → `answerCallbackQuery` ("Ya estaba marcada así"), sin escribir.
3. Si la señal simulada ya cerró → `answerCallbackQuery` ("La señal ya cerró; no se puede cambiar") (ver "Preguntas", 2).
4. Si no → insertar la decisión (`ON CONFLICT (telegram_update_id) DO NOTHING`), `answerCallbackQuery` ("Registrado: la tomaste") y editar el mensaje agregando "Marcaste: La tomé · 14:32 (Asunción)". Los botones quedan para poder cambiar mientras la señal siga abierta.
5. Si la base falla → `answerCallbackQuery` ("No pude registrarlo, probá de nuevo"), sin editar.

`answerCallbackQuery` se llama siempre, para que Telegram no deje el botón cargando.

**Precio declarado (opcional).** Después de "La tomé", el bot manda "¿A qué precio se llenó la orden base? Respondé a este mensaje con el número (por ejemplo 151,62). Si no la abriste de verdad, ignoralo." con `force_reply`. La respuesta (un update con `reply_to_message` de ese mensaje) se valida: número positivo, coma o punto decimal, dentro de ±`declaredPriceMaxDeviation` del precio de decisión; si no, se pide de nuevo. Se guarda como decisión de tipo `entry_price`.

**Aviso de cierre recomendado** (cuando el motor programa `close_signal`), como respuesta al mensaje de la señal:

```
⚠️ Conviene cerrar el DCA LONG de SOLUSDT: el régimen de 4h pasó a lateral (18:00, Asunción).
El simulador lo cierra a mercado en la apertura de la próxima vela.
```

**Aviso de resultado** (cuando la operación simulada cierra), como respuesta al mensaje de la señal, y se edita el mensaje original (resultado, sin botones):

```
Cerró DCA LONG · SOLUSDT: take profit · +0,21 USDT neto (+0,21 R)
Órdenes llenas: 2 de 3 · comisiones 0,02 · funding −0,01 · 9 h abierta
Entrada simulada 151,66 (decisión 151,59) · Marcaste: La tomé, entraste a 151,70
```

Si la entrada no se pudo abrir (`not_opened`), lo dice con el motivo.

**`/estado`** (desde memoria, sin consultar la base):

```
Modo papel · corrida 3 desde el 01/12 00:00 (9 días) · DCA en SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT, AAVEUSDT
Último cierre evaluado: 14:00 (hace 2 min) · Binance: conectado · Base: OK

Abierta (simulada): DCA LONG SOLUSDT desde 10:00
Entrada 151,66 · promedio 150,90 · órdenes 2 de 3
TP 153,16 · stop 147,04 (a 2,4%) · resultado no realizado −0,12 USDT
Marcaste: La tomé

Hoy: 1 pérdida seguida (con 2 no hay más señales hasta el día UTC siguiente)
Corrida: 14 señales (5 aprobadas, 9 rechazadas) · tomadas 3 · ignoradas 1 · sin respuesta 1
Cerradas: todas 4 → 3 ganadas, +0,41 USDT, +0,10 R media · tomadas 2 → +0,35 USDT
```

Las métricas salen de `computeMetrics` y `selectTrades` sobre los resultados en memoria.

**Fallas:**

| Falla | Qué pasa |
| --- | --- |
| Telegram caído o lento al mandar una señal | Timeout `sendTimeoutMs`; hasta `sendRetries` reintentos con espera creciente y variación (respetando `retry_after` en un 429). Si igual falla: la señal queda registrada con `notified_at` nulo y `notify_error`; se reintenta en el próximo cierre (desde memoria) y al arrancar, marcada como atrasada. |
| Base caída al registrar | La señal se manda igual con la línea "no quedó registrada" (decisión 2 de TB-24); los inserts quedan en una cola en memoria y se reintentan en el próximo cierre. |
| Base caída al arrancar | No se evalúa ni se manda nada hasta leer la corrida (decisión 2 de TB-24). |
| Cuota de Neon agotada (`53000`) | Igual que base caída, con el aviso de cuota que ya hace `createDbGuard`; además, un mensaje a Telegram por día: "Base sin cuota: las señales salen pero no se registran." |
| Una vela o la fila de funding llega tarde | T no se evalúa incompleto (`close_barrier_timeout` a los `closeBarrierMs`, `close_incomplete` a los `slowCloseBarrierMs`); al llegar lo que falta sale en el recálculo siguiente, como atrasada. Si el recálculo difiere de lo registrado, `paper_divergence` con el estado registrado y el nuevo, sin reemplazar ni volver a anunciar. |
| Telegram reenvía un update | Clave única por `update_id`; se contesta sin escribir. |
| Dos procesos con el mismo token | `409 Conflict` al hacer long polling: se registra y el proceso nuevo termina. |

**Menos de 10 s desde el cierre de la vela.** Presupuesto por paso (p95 esperado):

| Paso | Tiempo |
| --- | --- |
| El websocket entrega la vela final | ≤ 1 s después de T |
| Barrera de los 5 pares (y 4h/1d si corresponde) | ≤ `closeBarrierMs` (3 s; normalmente < 1 s); el tope largo es `slowCloseBarrierMs` (30 s) |
| Fila de funding en las horas de cobro (en paralelo con la barrera) | ≤ `slowCloseBarrierMs` (30 s), solo 3 veces por día |
| Recálculo de la corrida | < 2 s para 4 semanas (a medir) |
| Insert en Neon (puede despertar la compute) | 0,5 a 3 s |
| Envío a Telegram | < 1 s |

El criterio de aceptación es `signal_latency_ms < 10.000` en cada señal no atrasada durante la prueba local. Si el despertar de Neon lo rompe, la alternativa es mandar primero y registrar después (con dedupe en memoria), a costa de un posible mensaje repetido si el proceso se cae entre los dos pasos.

## Datos

Tablas nuevas en `src/db/schema.ts` (Drizzle). Nombres de columnas en inglés, `snake_case`. Montos en USDT y precios como `numeric` (sin coma flotante en la base; Drizzle los lee con `mode: 'number'` o como texto que se convierte en el borde). Porcentajes como fracción. Fechas `timestamptz` en UTC. El detalle de tipos e índices lo afina el departamento de base de datos.

**`runs`** (corridas):

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | `bigint` identidad | |
| `mode` | `text` | `paper` o `live` (check). Es la columna `mode` del encargo: cada señal pertenece a una corrida. |
| `started_at` | `timestamptz` | Apertura de la primera vela evaluada (hora en punto). |
| `ended_at` | `timestamptz` null | |
| `config_hash` | `text` | Hash de la configuración que decide. |
| `config` | `jsonb` | Foto de la configuración, capital fijo y filtros de los pares (unos KB). |
| `created_at` | `timestamptz` default now | |

Índice único parcial: una sola corrida abierta por modo (`unique (mode) where ended_at is null`).

**`signals`** (toda señal emitida: aprobada o rechazada; lo que no tiene setup no se guarda):

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | `bigint` identidad | Va en el `callback_data`. |
| `run_id` | `bigint` fk → `runs` | |
| `symbol` | `text` | |
| `strategy` | `text` | `dca` (el motor ya sabe `grid` y `breakout`). |
| `decided_at` | `timestamptz` | T, fin exacto de la vela de 1h. |
| `status` | `text` | `approved`, `strategy_rejected`, `risk_rejected`, `skipped_gap` (los `SignalOutcome` de `metrics/`). |
| `reject_code` | `text` null | `dca:stop_too_close`, `risk:max_open_bots`, ... (regla 3). |
| `reject_reason` | `text` null | El motivo en español. |
| `side` | `text` null | `long`/`short` si hubo plan. |
| `regime` | `text` | Régimen confirmado de 4h en T. |
| `daily_trend` | `text` | Tendencia diaria en T. |
| `decision_price` | `numeric` | Cierre de la vela de 1h en T. |
| `plan` | `jsonb` null | Plan completo (aprobadas), con el bloque de Binance. |
| `summary` | `jsonb` null | Resumen de `risk/` (aprobadas). |
| `max_loss_usdt` | `numeric` null | Para consultas sin abrir el JSON. |
| `late` | `boolean` | Registrada más de `lateAfterMs` después de T. |
| `notified_at` | `timestamptz` null | |
| `telegram_message_id` | `bigint` null | Para editar y responder. |
| `notify_error` | `text` null | Último error de envío (sin el token). |
| `close_alert_at` | `timestamptz` null | Cuándo se avisó "conviene cerrar". |
| `created_at` | `timestamptz` default now | |

Único: `(run_id, symbol, strategy, decided_at)`. Cubre también la carga al arrancar (por `run_id`).

**`decisions`** (lo que marca el CEO, solo se agrega):

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | `bigint` identidad | |
| `signal_id` | `bigint` fk → `signals` | Índice. |
| `kind` | `text` | `taken`, `ignored` o `entry_price`. |
| `declared_price` | `numeric` null | Solo `entry_price`. |
| `marked_at` | `timestamptz` | Hora del servidor al recibir el update. |
| `telegram_update_id` | `bigint` | Único: un update repetido no duplica. |

La marca vigente es la última `taken`/`ignored`; el precio vigente, el último `entry_price`. Sin marca = "sin respuesta" (cuenta como no tomada).

**`outcomes`** (cómo terminó cada señal aprobada en la simulación):

| Columna | Tipo | Notas |
| --- | --- | --- |
| `signal_id` | `bigint` pk, fk → `signals` | Uno por señal. |
| `status` | `text` | `closed` o `not_opened` (la base quedó en cantidad 0 o faltó la vela). |
| `source` | `text` | `simulated` (papel). `declared` queda para el modo real. |
| `opened_at` | `timestamptz` null | Apertura de la vela donde se llenó la base. |
| `entry_price` | `numeric` null | Llenado simulado de la base (con deslizamiento). |
| `closed_at` | `timestamptz` null | |
| `exit_reason` | `text` null | `take_profit`, `stop`, `liquidation`, `close_signal`, `end_of_data`. |
| `exit_price` | `numeric` null | |
| `filled_orders`, `total_orders` | `integer` null | |
| `capital_at_open`, `risk_usdt`, `gross_pnl_usdt`, `fees_usdt`, `funding_usdt`, `net_pnl_usdt` | `numeric` null | Los campos de `ClosedTrade`. |
| `created_at` | `timestamptz` default now | |

**Sin `account_snapshots` por ahora.** En papel el capital es fijo (el de la corrida) y el estado de riesgo del día sale del recálculo; no hay nada que guardar. La tabla llega con el modo real y la escalera.

**Migración de datos existentes:** ninguna (no hay tablas). La migración se prueba en la rama `dev` de Neon antes de `main` (PGlite trae Postgres 19).

**Volumen:** unas pocas señales aprobadas por semana y algunas rechazadas por día (sobre todo `risk:max_open_bots` mientras hay una abierta): cientos de filas por mes, KB.

### Cómo sale la comparación

Con estas tablas, el informe (ticket T5, `pnpm paper:report --run <id>`) arma:

1. **"Todas":** los resultados de las señales aprobadas de la corrida, como `ClosedTrade[]`, y `computeMetrics`.
2. **"Tomadas":** los mismos con `taken` según la marca vigente; `selectTrades(trades, 'taken')`.
3. **Backtest del mismo período:** `runBacktest` sobre la caché local (`candles:sync` y `funding:sync` del período) con la configuración y los filtros guardados en `runs.config`, `--mode single` y `capitalMode: 'fixed'`.
4. **Operación por operación:** une "todas" y el backtest por `(par, apertura)`: coinciden / solo en vivo / solo en backtest, con la diferencia de neto. Con el mismo motor y los mismos datos deberían coincidir todas; cada diferencia se explica (vela atrasada, funding tardío, dato distinto) o es un bug.
5. **Desvío de ejecución** (implementation shortfall) de las tomadas con precio declarado: `(declarado − decisión) / decisión` con el signo del lado, y lo mismo para la entrada simulada contra la decisión.
6. **Señales:** `countSignals` con los `status` y códigos de rechazo.

## Seguridad y costos

- **El bot no opera** (regla 1): no se agrega ninguna llamada `TRADE` ni de cuenta; solo `klines`, `fundingRate`, `premiumIndex` y `exchangeInfo`, sin API key.
- **Secretos:** `TELEGRAM_BOT_TOKEN` solo en `.env`; nunca en logs ni en `notify_error` (se registra el mensaje del error de grammY, no el objeto de la petición, que lleva la URL con el token).
- **Acceso al bot:** cualquiera puede escribirle al bot si conoce su nombre; se ignora todo chat que no sea `TELEGRAM_CHAT_ID`. El `callback_data` y el precio declarado se validan; ningún texto del usuario llega a una consulta sin parámetros.
- **Neon Free:** a lo sumo una transacción por cierre de 1h, y solo si hay efectos. Peor caso: 24 despertares por día ≈ 0,5 CU-horas por día ≈ 15 de las 100 CU-horas del mes (cuenta de TB-24: unas 0,021 CU-horas por despertar). Sin consultas periódicas: `/estado` lee de memoria.
- **Binance:** al arrancar, unas 6 llamadas de `klines` por par (historia de la corrida; 1500 velas por pedido) más las del feed; después, unas 3 de `fundingRate` por par por día. Muy por debajo del límite de peso.
- **Telegram:** gratis; pocos mensajes por día.
- **Recursos nuevos en la nube:** ninguno. Costo nuevo: US$0.

## Configuración

**`src/config/paper.ts`** (nuevo, Zod, con valor por defecto y explicación de cada uno):

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `closeBarrierMs` | 3000 | Cuánto se espera a que lleguen todas las velas del cierre T antes de registrar `close_barrier_timeout` (se sigue esperando: un cierre incompleto no se evalúa). |
| `slowCloseBarrierMs` | 30000 | Tope largo para las velas de 4h y de 1d y la fila de funding de un cobro: si vence, `close_incomplete` y T no se evalúa. |
| `fundingRetryMs` | 1000 | Espera entre dos reintentos de la fila de funding. |
| `lateAfterMs` | 120000 | Una señal registrada más tarde que esto después de T se marca y se manda como atrasada. |
| `replayWarnMs` | 3000 | Un recálculo más lento que esto se registra como aviso. |
| `capitalMode` | `fixed` | Solo `fixed` en papel (la escalera llega con el modo real). El capital es `backtest.fixedCapital` (50). |

**`src/config/telegram.ts`** (nuevo):

| Parámetro | Por defecto | Qué es |
| --- | --- | --- |
| `timeZone` | `America/Asuncion` | Zona de las horas de los mensajes. |
| `quietHours` | `{ start: '23:00', end: '07:00' }` | Horas sin sonido (`disable_notification`). |
| `sendTimeoutMs` | 10000 | Timeout de cada llamada a Telegram. |
| `sendRetries` | 3 | Reintentos de un envío (red, timeout, 429, 5xx). |
| `declaredPriceMaxDeviation` | 0.1 | Desvío máximo del precio declarado contra el de decisión (10%). |

**`src/config/market.ts`:** `intervals` pasa a `['1h', '4h', '1d']` por defecto.

**Variables de entorno** (`src/config/env.ts`; ninguna nueva en `.env.example`, ya están):

- `MODE`: `paper` | `live`, por defecto `paper`. `live` falla al arrancar hasta que exista el modo real.
- `TELEGRAM_BOT_TOKEN`: texto con el formato de BotFather (`^\d+:[A-Za-z0-9_-]+$`). Secreto.
- `TELEGRAM_CHAT_ID`: entero con signo (`^-?\d+$`).
- Las dos de Telegram son obligatorias con `NODE_ENV=production`. En `development`, si faltan, el notificador queda en "solo log" (registra `telegram_disabled` al arrancar y cada mensaje como `signal_message` en el log), así el circuito se puede construir y probar antes de TB-13.

**Comando:** `pnpm dev` pasa a ser el bot en modo papel; `pnpm dev --new-run` cierra la corrida abierta y empieza otra.

## Plan de implementación

Un departamento de backend (con el de base de datos para el esquema). No hay frontend. El proyecto no usa colección de Postman (no expone HTTP).

| Ticket | Qué entrega (se prueba solo) | Bloqueado por | En paralelo con |
| --- | --- | --- | --- |
| **T1 · TB-14: esquema y registro** | Tablas `runs`, `signals`, `decisions`, `outcomes` y su migración; `tracking/store.ts`: abrir o retomar corrida (con el hash), cargar lo registrado, registrar los efectos de un cierre en una transacción con `ON CONFLICT DO NOTHING RETURNING`, registrar decisiones por `update_id`, marcar envíos. Tests con PGlite (incluidos los duplicados). Migración probada en `dev`. | — | T2 |
| **T2 · TB-35 parte 1: circuito en vivo sin base** | Feed con `1d`; `market/live-data.ts` (historia igual a la del backtest, funding liquidado, barrera); `backtest/assemble.ts` movido; opciones `live` del motor; `tracking/replay.ts` y `tracking/reconcile.ts`; `paper-runner` que registra las señales en el log. **Test de paridad:** con velas de fixture, el recálculo en vivo y `runBacktest` del mismo período dan las mismas señales y operaciones, y el backtest sin las opciones nuevas da exactamente lo mismo que antes. Test de reconexión y reinicio con el adaptador falso. | — | T1 |
| **T3 · TB-35 parte 2: circuito con registro** | El runner escribe con `store`; corridas (`--new-run`, hash, rechazo si cambió la config); arranque sin base (espera); cola de reintentos en memoria; prueba de punta a punta local con la rama `dev`. | T1, T2 | T4a |
| **T4a · TB-13 parte 1: textos** | `notifier/format.ts` y `quiet-hours.ts`, puros, con tests de texto exacto (señal, atrasada, sin registro, cierre recomendado, resultado, `/estado`). | T2 (tipos del snapshot) | T1, T3 |
| **T4b · TB-13 parte 2: bot de Telegram** | grammY (dependencia nueva, ver "Decisiones"), filtro de chat, envío con reintentos, botones e idempotencia por `update_id`, precio declarado, `/estado`, `/ayuda`, avisos de cierre y de resultado, medición de latencia. Prueba local con un bot de prueba. | T3, T4a | — |
| **T5 · informe de la corrida** (puede ir en TB-17) | `pnpm paper:report --run <id>` (comparación de la sección "Datos") y el cierre oficial de la corrida con `end_of_data`. | T3 | T4b |

Documentación en cada ticket: `docs/strategy.md` (sección 4: los botones pasan a "La tomé" / "La ignoré"; sección 5: el seguimiento en papel), `docs/risk-and-goals.md` (en papel, "una a la vez" y pérdidas del día salen de la simulación), `docs/backtest.md` (opciones `live` del motor), `CLAUDE.md` (el bot en vivo usa 1h, 4h y 1d; `pnpm dev` es el modo papel; `--new-run`), `docs/project-map.md` y el glosario (términos propuestos abajo).

**Términos para el glosario** (los agrega quien implemente T3; este diseño no escribe fuera de `docs/design/`):

- **corrida de papel:** período continuo en que el bot evalúa en vivo con una configuración fija, desde `started_at` hasta `ended_at`; es la unidad que se compara con el backtest del mismo período. No se dice "sesión" ni "prueba".
- **señal tomada / ignorada / sin respuesta:** la marca vigente del CEO sobre una señal aprobada. Sin marca, no cuenta como tomada.
- **precio de decisión:** el cierre de la vela de 1h en la que se decidió la señal. No se dice "precio de entrada" (esa es la del llenado, simulado o declarado).
- **señal atrasada:** registrada más de `lateAfterMs` después del cierre de su vela.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Una vela (1h, 4h o 1d) o la fila de funding llega tarde y el recálculo cambiaría el estado de una señal ya registrada | No se evalúa un cierre incompleto: se espera hasta `slowCloseBarrierMs` y, si vence, se registra `close_incomplete` y T se evalúa en el aviso siguiente, con sus señales como atrasadas. Si aun así un recálculo difiere de lo registrado (estado, lado o clave que desaparece), `reconcile` lo marca como `paper_divergence` y no reemplaza ni vuelve a anunciar nada; no se asignan resultados a una clave que no estaba `approved`. |
| La fila de funding del cobro se publica tarde y la decisión en T usa la anterior | Se espera la fila hasta `slowCloseBarrierMs`; si no alcanza, `funding_row_late` y `close_incomplete`, y T no se evalúa hasta que aparezca. |
| El recálculo se vuelve lento con corridas largas | Se mide `replay_ms`. Para 4 semanas se espera menos de 2 s. Si una corrida larga lo vuelve lento, se agrega un punto de partida con la cuenta vacía (sin posición abierta) como optimización, sin cambiar el resultado. |
| El despertar de Neon rompe los 10 s | Se mide; alternativa: mandar antes de registrar (ver Telegram). |
| Cambiar el motor cambia el backtest | Opciones apagadas por defecto y un test que compara el resultado del backtest antes y después en los escenarios existentes. |
| Filtros del par cambian a mitad de corrida | La corrida usa los suyos y avisa. |
| El bot de desarrollo y el del VPS mandan al mismo chat a la vez | Un bot de Telegram distinto para `dev` y para `main` (ver "Preguntas", 9); un mismo token en dos procesos da `409` y el segundo termina. |
| Señal repetida tras base caída + reinicio | La línea "puede llegar repetida" en el mensaje; es la decisión 2 de TB-24. |
| Sesgo al marcar "La tomé" después de ver el resultado | Botones solo mientras la señal simulada siga abierta (ver "Preguntas", 2). |
| La notebook se duerme durante la construcción | Al despertar, el feed rellena y las señales del intervalo salen como atrasadas; no afecta a TB-17, que corre en el VPS. |

## Decisiones para el CEO

- **Dependencia nueva: `grammy`.** Ya está en el stack del `CLAUDE.md`, pero no está instalada. Recomiendo aprobarla (es la librería prevista, mantenida y conocida). No hace falta ningún plugin.
- **`pnpm dev` pasa a ser el bot en modo papel** y se niega a retomar una corrida si la configuración cambió (`--new-run` para empezar otra). Recomiendo aprobarlo: protege la regla 8.

## Preguntas para el CEO

1. **En papel, ¿"La tomé" quiere decir que abriste el bot en Binance con dinero real?** Recomiendo que no: en papel "La tomé" es "la habría tomado" (o la abriste en una cuenta de prueba), y el resultado de las tomadas es el simulado. El precio declarado es opcional y solo tiene sentido si de verdad la abriste en algún lado.
2. **¿Hasta cuándo se puede marcar o cambiar?** Recomiendo: hasta que la señal simulada cierre. Después, los botones desaparecen y, si no marcaste, cuenta como "sin respuesta". Si se pudiera marcar después de ver el resultado, "las tomadas" quedaría sesgada.
3. **¿Las señales rechazadas van a Telegram?** Recomiendo que no: solo cuentan en `/estado` y en el informe. Serían varias por día (sobre todo `max_open_bots`) y no piden ninguna acción.
4. **¿Se mandan el aviso de cierre recomendado y el aviso de resultado?** Recomiendo que sí, como respuesta al mensaje de la señal y sin sonido de 23 a 7. Son parte de "registrar cómo terminó", y el de cierre es el que te dice cuándo cerrar el bot si lo abriste.
5. **Señales atrasadas** (el bot estuvo caído o sin datos): recomiendo mandarlas con el aviso "atrasada, mirá el precio antes de abrir", porque cuentan en "todas". La otra opción es registrarlas y no mandarlas.
6. **Configuración a mitad de corrida:** recomiendo que cualquier cambio obligue a empezar una corrida nueva (y, para TB-17, a volver a contar las 4 semanas).
7. **Capital en papel:** recomiendo fijo en $50 (como la corrida fija del backtest con la que se compara), sin escalera.
8. **R:R en el mensaje:** el DCA no tiene R:R por diseño. Recomiendo mostrar "ganancia esperada / pérdida máxima" como dato informativo, aclarando que no es una regla. La otra opción es no mostrar nada parecido al R:R.
9. **Un bot de Telegram para desarrollo y otro para el VPS:** recomiendo crear con BotFather un segundo bot para `dev` (gratis), así las pruebas locales no se mezclan con las señales de las 4 semanas en tu chat.

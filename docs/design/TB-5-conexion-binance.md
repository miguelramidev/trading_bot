# Conexión a Binance: velas por REST y websocket

- **Estado:** aprobado
- **Fecha:** 2026-12-09
- **Encargo:** TB-5. Recibir velas cerradas en vivo de los pares y temporalidades elegidos, solo lectura y sin API key, y recuperarse solo si se corta la conexión.

## Contexto

- No existen `src/exchange/` ni `src/market/`. `src/index.ts` solo valida el entorno, escribe un log y termina; `tests/index.test.ts` lo corre como subproceso y espera exit 0.
- El detector de régimen (`src/regime/`) ya espera velas con `openTime`, `high`, `low` y `close` (`RegimeBar`) y 1000 velas al arrancar.
- `.env.example` todavía tiene `SYMBOLS=SOLUSDT,XRPUSDT,DOGEUSDT`. El CEO decidió que los pares vayan en `src/config/`, así que esa variable se borra.
- Las decisiones del CEO que figuran en el encargo (pares, temporalidades, dependencias, URLs, tiempos de reconexión, alcance) se toman como fijas y no se repiten acá.

## Alcance

**Incluye:** la configuración, los tipos, el REST (exchangeInfo, klines, premiumIndex y hora del servidor), el websocket con reconexión, el control de peso y de reloj, las velas en memoria con relleno de huecos, y `pnpm dev` con los logs `market_ready` y `candle_closed`.

**Queda afuera:** el aviso por Telegram (TB-13; acá queda el log `market_data_stalled`), el stream de precio marca, la caché de velas del backtest (TB-6), el redondeo de precios y cantidades (lo hacen `risk/` y `signals/` con los filtros que entrega este ticket) y la actualización periódica del funding (la pide `signals/` cuando la necesite, con `getFunding`).

## Referentes

La base es la investigación rápida que trae el encargo. Lo que se **toma**: el REST es la fuente de verdad y el websocket solo avisa; el almacén de velas es idempotente y está indexado por `openTime`; al reconectar se abre el socket y se guardan los mensajes en un buffer antes de pedir el REST; se descarta la vela del REST con `closeTime >= horaDelServidor`; el backoff lleva variación aleatoria y se reinicia con el primer mensaje; y ante un 429 o un 418 se espera `Retry-After`.

**Se adapta:** "espaciar la carga inicial" se resuelve con pedidos en serie, de a uno. La carga entera pesa unos 62 sobre 2400 por minuto, así que no hacen falta pausas.

**Se descarta:** ccxt y el bus de mensajes al estilo nautilus, porque son demasiado para esta escala. Tampoco entra la **rotación a las 23 h**. Ningún referente la usa, y el relleno por REST ya garantiza que el corte de las 24 h no pierda velas: cuesta una reconexión de alrededor de 1 s y unos 10 de peso. Abrir dos sockets a la vez y quitar los duplicados sería código nuevo sin beneficio. Queda como mejora si los logs muestran que el corte molesta.

## Diseño propuesto

```
Binance REST ─┐                          ┌─ candle_closed (log y, más adelante, estrategias)
              ├─ src/exchange/ (adapter) ┤
Binance WS  ──┘   reloj, peso, reintentos └─ src/market/feed ── CandleStore (memoria, puro)
```

**`src/exchange/`** es lo único que importa el SDK y `ws` (se impone con una regla de ESLint, `no-restricted-imports`, en todo el resto de `src/`). Adentro resuelve el reloj, el peso, los reintentos, la validación de las respuestas con Zod y la reconexión. Afuera entrega velas cerradas, ya tipadas.

**`src/market/`** no tiene red. Guarda las series en memoria, detecta huecos, decide cuándo rellenar y emite cada vela nueva una sola vez y en orden.

### Tipos e interfaz (`src/exchange/types.ts`)

```ts
type Interval = '15m' | '1h' | '4h';             // '15m' queda para candles:sync (TB-6); el bot usa 1h y 4h
const INTERVAL_MS: Record<Interval, number>;
interface SeriesKey { symbol: string; interval: Interval }

interface Candle {                               // compatible con RegimeBar
  symbol: string; interval: Interval;
  openTime: number; closeTime: number;           // ms UTC
  open: number; high: number; low: number; close: number;
  volume: number; quoteVolume: number; trades: number;
}

interface SymbolFilters {
  symbol: string;
  tickSize: number; tickDecimals: number;        // los decimales salen del texto ("0.0010" → 3), para redondear sin flotantes raros
  stepSize: number; stepDecimals: number;
  minQty: number; minNotional: number;           // USDT
}

interface Funding {
  symbol: string; markPrice: number;
  lastFundingRate: number;                       // fracción, como la entrega Binance (0.0001 = 0,01 %)
  nextFundingTime: number; time: number;
}

type StreamState = 'connecting' | 'open' | 'down';
interface KlineHandlers {
  onCandle(c: Candle): void;                     // solo k.x === true
  onOpen(info: { reconnect: boolean }): void;    // después de resincronizar el reloj
  onDown(reason: string): void;
}
interface KlineSubscription {
  status(): { state: StreamState; lastMessageAt: number | null; downSince: number | null };
  close(): Promise<void>;
}

interface ExchangeAdapter {
  getExchangeInfo(symbols: readonly string[]): Promise<Map<string, SymbolFilters>>;
  getKlines(symbol: string, interval: Interval, opts: { startTime?: number; limit: number }): Promise<Candle[]>; // solo cerradas, ascendentes
  getFunding(symbols: readonly string[]): Promise<Map<string, Funding>>;
  subscribeKlines(series: readonly SeriesKey[], handlers: KlineHandlers): KlineSubscription;
}
```

`getExchangeInfo` falla si algún par no existe, no está en `TRADING` o no es un perpetuo en USDT, y el error nombra el par. Hay una sola implementación real (`createBinanceAdapter(config, logger)`) y un adaptador falso, que vive solo en los tests. El backtest (TB-16) lee la caché local y no necesita websocket, así que no usa el adaptador falso.

### Archivos de `src/exchange/`

| Archivo | Qué hace |
|---|---|
| `clock.ts` | `createServerClock(fetchServerTime)` devuelve `{ now(), sync(), offsetMs }`. La diferencia se calcula como `serverTime - (t0 + t1) / 2` con `GET /fapi/v1/time`. Se sincroniza al arrancar, en cada reconexión y en el refresco diario. Si la diferencia pasa `clockSkewWarnMs`, deja un log `clock_skew` de nivel `warn`, sin fallar (en otra PC hubo 11 min de desfase). Ninguna decisión usa `Date.now()` directo. |
| `weight-gate.ts` | `acquire(cost)` antes de cada pedido y `update(usedWeight)` con `X-MBX-USED-WEIGHT-1m`. Si `usado + costo > weightSoftRatio × weightLimit1m`, espera hasta el próximo minuto según la hora del servidor (log `rate_limit_throttle`, `warn`). Con un 429 o un 418, `ban(retryAfterMs)`: ningún pedido sale hasta que pase el plazo; sin `Retry-After`, se usa `rateLimitFallbackMs` (log `rate_limited`, `error`, con el status). |
| `rest.ts` | Envuelve el SDK. Recibe el cliente tipado como `Pick<…, 'checkServerTime' \| 'exchangeInformation' \| 'klineCandlestickData' \| 'markPrice'>` (el developer confirma los nombres en el SDK). Así, un endpoint TRADE ni siquiera compila. El SDK se crea **sin apiKey ni secret**, con `timeout = restTimeoutMs` y **sus reintentos en 0**, para que el único control sea el nuestro. Reintenta solo errores de red, timeouts y 5xx, hasta `restMaxRetries`, con backoff y jitter; un 4xx que no sea 429 ni 418 no se reintenta. Valida cada respuesta con Zod y convierte los textos en números. `getKlines` descarta las velas con `closeTime >= clock.now()`. `premiumIndex` se pide en una sola llamada sin `symbol` (peso 10) y se filtra. |
| `kline-stream.ts` | El websocket con `ws` y la URL combinada `<wsBaseUrl>?streams=solusdt@kline_1h/...` (10 streams; no manda mensajes salientes). Valida cada mensaje con Zod: uno inválido o de otro stream se ignora, con un log `ws_message_invalid` de nivel `warn`, como mucho uno por minuto. Solo entrega `k.x === true`. Si pasan `staleAfterMs` sin mensajes, hace `terminate()` (log `ws_stale`). Al cerrarse o fallar, reconecta con `reconnectDelay(attempt)`: `min(max, base·2^n)` con variación aleatoria en `[50 %, 100 %]`. Los intentos vuelven a 0 con el **primer mensaje**, no con el `open`. No puede haber dos reconexiones programadas a la vez. El ping y el pong los responde `ws` solo. |
| `binance-adapter.ts` | Junta `rest`, `clock`, `weight-gate` y `kline-stream`. Con cada `open` de reconexión, sincroniza el reloj y recién después llama a `onOpen`. |
| `index.ts` | Exporta los tipos, `createBinanceAdapter` e `INTERVAL_MS`. |

### Archivos de `src/market/`

- **`candle-store.ts` (puro):** `createCandleStore(maxPerSeries)` devuelve `{ merge(key, candles): { added: Candle[]; gapAt: number | null }, last(key), series(key) }`. Invariante: cada serie es ascendente, contigua y sin duplicados. Una vela repetida (mismo `openTime`) se ignora. Una vela que deja un hueco no se agrega y devuelve `gapAt`. Guarda como máximo `historyCandles` por serie y descarta las más viejas.
- **`feed.ts`:** `createMarketFeed({ adapter, config, logger })` devuelve `{ start(), candles(key), filters(symbol), funding(symbol), onCandleClosed(fn), stop() }`. Cada serie está en estado `syncing` o `live`. Mientras está en `syncing`, las velas del websocket van a su buffer. `syncSeries(key)` pide el REST desde `last.openTime + intervalo`; si el hueco supera `historyCandles`, recarga la serie entera. Después fusiona, vacía el buffer en el store y pasa a `live`. Es el único camino para rellenar, y se usa al arrancar, al reconectar y cuando `merge` devuelve un `gapAt`. Si falla, reintenta con el mismo backoff del websocket, y las velas siguen llegando al buffer. Cada vela agregada se emite una vez, en orden (`source: 'ws' | 'rest'`). La carga inicial no se emite vela por vela: se emite `market_ready`.
- **`index.ts`:** exporta `createMarketFeed`, `createCandleStore` y los tipos.

### Flujo de arranque

1. `clock.sync()` → `getExchangeInfo(symbols)` → `getFunding(symbols)`.
2. Todas las series pasan a `syncing` y se llama a `subscribeKlines`. Desde ese momento, las velas cerradas quedan en el buffer.
3. Por cada serie, en serie: `getKlines(limit = historyCandles)`, después `merge` y el vaciado del buffer.
4. Log `market_ready` (`info`) con los pares, las temporalidades, las velas por serie, `clockOffsetMs` y el peso usado.
5. Cada 24 h (`exchangeInfoRefreshMs`) se vuelve a pedir exchangeInfo y se resincroniza el reloj. Si falla, deja un `warn` y sigue con los filtros anteriores.

Si algo de los pasos 1 a 3 falla después de los reintentos, el proceso registra `market_start_failed` (`error`, con el par o el paso) y termina con código 1.

### Flujo de reconexión

`onDown`: todas las series pasan a `syncing` y se registra `ws_disconnected` (`warn`, con el código, el motivo y la próxima espera). Si la caída dura más de `stalledWarnMs`, se registra una vez `market_data_stalled` (`warn`), que es el evento que va a escuchar TB-13. `onOpen({ reconnect: true })` llega con el reloj ya resincronizado y dispara `syncSeries` en cada serie (log `gap_filled`, con la serie, desde dónde y la cantidad). La vela que llega durante el relleno queda en el buffer y se fusiona sin duplicarse. Como el REST pide hasta "ahora", no quedan huecos.

## Configuración (`src/config/market.ts`)

Sigue el mismo modelo que `regime.ts`: `marketConfigSchema` (`strictObject`), `defaultMarketConfig` y `parseMarketConfig`.

| Parámetro | Por defecto | Explicación |
|---|---|---|
| `symbols` | `SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT, AAVEUSDT` | Pares de TB-4. Únicos, con el formato `^[A-Z0-9]+USDT$` |
| `intervals` | `1h, 4h` | Temporalidades en vivo; no vacía y sin repetidos |
| `historyCandles` | 1000 | Velas por serie al arrancar y tope en memoria (entre 1 y 1500) |
| `restBaseUrl` | `https://fapi.binance.com` | Base del REST |
| `wsBaseUrl` | `wss://fstream.binance.com/market/stream` | Ruta `/market` (las viejas ya no funcionan). Los tests la apuntan a un servidor local |
| `restTimeoutMs` | 10 000 | Timeout de cada pedido REST |
| `restMaxRetries` | 3 | Reintentos ante red, timeout o 5xx |
| `reconnectBaseMs` / `reconnectMaxMs` | 1 000 / 60 000 | Backoff del websocket y del relleno (base ≤ máximo) |
| `staleAfterMs` | 120 000 | Sin mensajes durante este tiempo, la conexión se da por muerta |
| `stalledWarnMs` | 300 000 | Datos caídos durante este tiempo: `market_data_stalled` |
| `weightLimit1m` | 2 400 | Límite de peso por minuto de Binance. Si `exchangeInfo.rateLimits` dice otro valor, se registra un `warn` y se usa el de Binance |
| `weightSoftRatio` | 0.6 | Fracción del límite a partir de la cual se frena |
| `rateLimitFallbackMs` | 60 000 | Espera ante un 429 o un 418 sin `Retry-After` |
| `clockSkewWarnMs` | 1 000 | Diferencia de reloj que dispara un `warn` |
| `exchangeInfoRefreshMs` | 86 400 000 | Refresco de los filtros (`docs/binance.md`: los mínimos cambian) |

## Cómo se prueba sin red

- **Fixtures** en `tests/fixtures/binance/`: `exchangeInfo.json` recortado a los 5 pares, `premiumIndex.json` y klines en el formato crudo de Binance. Son sintéticos, con el formato de la documentación oficial; no se descargan.
- **`rest.test.ts`:** un cliente SDK falso (cumple el `Pick`) y timers falsos. Cubre la conversión, que Zod rechace una respuesta mal formada, el descarte de la vela abierta según el reloj corregido, los reintentos de 5xx y de red (y que un 400 no se reintente), y el throttle al 60 %. Con un 429 y `Retry-After`, ningún pedido sale antes del plazo; con un 418, lo mismo; sin la cabecera, se usa el valor de respaldo.
- **`clock.test.ts`:** la diferencia con un reloj del sistema 11 min atrasado.
- **`kline-stream.test.ts`:** un servidor `ws` real en `127.0.0.1` con puerto 0 (`tests/helpers/fake-ws-server.ts`; es loopback, sin internet) y una configuración con tiempos cortos (base de 10 ms, `staleAfterMs` de 50 ms), con timers reales. Los timers falsos no se mezclan con sockets. Cubre: solo se entregan las velas con `k.x`; el servidor corta y el cliente reconecta; el servidor acepta y no manda nada, y el cliente detecta la conexión muerta y reconecta; un mensaje inválido se ignora; `close()` no deja timers vivos. `reconnectDelay` se prueba aparte, como función pura con un random inyectado.
- **`candle-store.test.ts`:** las velas duplicadas, el hueco, el orden y el tope.
- **`feed.test.ts`:** con `tests/helpers/fake-exchange.ts`, un `ExchangeAdapter` falso sobre las fixtures, que permite disparar a mano velas, cortes (`onDown` y después `onOpen({ reconnect: true })`), huecos (una vela que el websocket "pierde" pero el REST tiene), duplicados y velas que llegan durante el relleno. Comprueba que la secuencia de `candle_closed` quede contigua y sin repetidos.
- **`tests/index.test.ts`:** cuando el entorno es válido, `index.ts` ahora conecta, así que esos casos pasan a `tests/app.test.ts`, que corre `startApp` en el mismo proceso con el adaptador falso y comprueba `market_ready`, que la contraseña no aparezca y el comportamiento con `LOG_LEVEL=error`. En el subproceso quedan los casos que terminan en 1 antes de conectar. El caso de `--env-file-if-exists` pasa a usar un archivo con un `LOG_LEVEL` inválido: termina en 1 y nombra la variable, lo que prueba que leyó el archivo.

## Seguridad y costos

- **Regla 1:** no hay key ni secret. `rest.ts` solo puede llamar a los cuatro métodos del `Pick`, y ESLint impide importar el SDK fuera de `src/exchange/`. Nada lee `BINANCE_API_KEY`.
- No se registran secretos (no hay); los logs llevan solo el par, la temporalidad, los tiempos y los códigos.
- **Costo: US$0.** Los datos públicos de Binance son gratis. Tráfico: el kline stream se actualiza cada 250 ms; con 10 streams son unos 40 mensajes por segundo, alrededor de 2 GB por mes de entrada (en un VPS la entrada no suele cobrarse). La base no se usa.

## Plan de implementación

Todo lo hace dept-backend en la rama `task/TB-5-conexion-a-binance-velas-por-rest`, en tres partes que se prueban por separado. Al final, dept-docs.

**Parte 1: configuración, tipos y REST**
- `package.json` y `pnpm-lock.yaml`: `@binance/derivatives-trading-usds-futures`.
- `src/config/market.ts` y `market.test.ts`.
- `src/exchange/types.ts`, `clock.ts` (+test), `weight-gate.ts` (+test) y `rest.ts` (+test).
- `tests/fixtures/binance/*.json`.
- `eslint.config.js`: `no-restricted-imports` del SDK y de `ws` fuera de `src/exchange/`.
- `.env.example`: borrar `SYMBOLS` y su comentario.

**Parte 2: websocket y reconexión**
- `package.json`: `ws` y `@types/ws` (dev).
- `src/exchange/kline-stream.ts` (+test, con `reconnectDelay`), `binance-adapter.ts` e `index.ts`.
- `tests/helpers/fake-ws-server.ts`.

**Parte 3: velas en memoria y `pnpm dev`**
- `src/market/candle-store.ts` (+test), `feed.ts` (+test) e `index.ts`.
- `tests/helpers/fake-exchange.ts`.
- `src/app.ts`: `startApp({ env, logger, adapter })`, que arranca el feed y registra `candle_closed` (`info`: par, temporalidad, `openTime` en ISO, cierre y `source`).
- `src/index.ts`: arma el adaptador real, llama a `startApp` y, con SIGINT o SIGTERM, ejecuta `stop()` y termina en 0.
- `tests/app.test.ts` y `tests/index.test.ts` ajustado.

**Documentación (dept-docs), al final:**
- `docs/binance.md`: el ejemplo de stream sin `@markPrice` y el aviso de "datos detenidos" como log de TB-13.
- `docs/project-map.md`: `src/exchange/`, `src/market/` y `src/config/market.ts`.
- `CLAUDE.md`: qué hace hoy `pnpm dev`.

**Prueba de humo del CEO:** `pnpm dev` muestra `market_ready` y, en el siguiente cierre de hora, 5 líneas `candle_closed` de 1h (10 en los cierres de 4h). Cortar el wifi alrededor de 1 min y volver tiene que mostrar `ws_disconnected`, `ws_connected` y `gap_filled`, sin velas repetidas.

**QA:** `pnpm lint`, `pnpm typecheck` y `pnpm test` sin `.env` y sin internet.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| El SDK no expone las cabeceras de peso o `Retry-After` | El developer lo verifica en la parte 1. Si no las expone, `weight-gate` cuenta el peso con la tabla oficial (klines con `limit` 1000 = 5, exchangeInfo = 1, premiumIndex sin par = 10) y usa `rateLimitFallbackMs` |
| El SDK exige apiKey o reintenta por su cuenta | Se crea sin key y con reintentos en 0; si no lo permite, el developer lo para y lo reporta (ver la decisión 2) |
| Binance vuelve a cambiar las URLs (ya pasó en marzo de 2026) | Las URLs están en la configuración; con `ws_stale` y `market_data_stalled` en los logs se nota enseguida |
| El reloj local está muy desfasado | La diferencia se mide contra el servidor y se resincroniza en cada reconexión; la conexión muerta se detecta con timers, no con la hora |
| Un baneo 418 por exceso de peso | Pedidos en serie, presupuesto chico (unos 62 al arrancar y unos 10 por reconexión) y ningún pedido hasta que vence `Retry-After` |
| Velas repetidas o huecos al reconectar | La invariante del store, más el buffer durante el relleno, cubierto por `feed.test.ts` |
| Reconexiones duplicadas o timers que no se cierran | Una sola reconexión programada a la vez; tests de `close()` |

## Decisiones para el CEO

1. **Rotación a las 23 h:** queda afuera, como mejora (ver "Referentes"). Recomiendo confirmarlo.
2. **Si el SDK no se puede usar sin key o sin sus reintentos:** recomiendo que el developer frene y lo consulte antes de reemplazarlo por `fetch`. Sería quitar una dependencia ya aprobada.

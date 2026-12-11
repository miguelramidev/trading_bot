// Sesión del panel de práctica (TB-46): sorteo del inicio sin huecos y sin repetir tramos, cursor, corte "solo velas cerradas hasta el cursor"
// en un único lugar (`visibleRange`) y tiempo de sesión (`toSessionTime`, único camino de una hora de mercado hacia afuera; `minuteOfDay`, el
// único camino al minuto del día en Asunción). Funciones puras sobre `IntradayData`: sin red, base ni reloj; el azar, los ids y el "ahora"
// entran por parámetro. Tiempos internos en ms UTC. Los tipos de lo que sale al cliente viven en `contract.ts`.
import type { IntradayData } from '../backtest/intraday-data.js';
import type { PracticeConfig } from '../config/practice.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import { at } from '../indicators/guards.js';
import type { Bar15m, Bar1h, SessionDelta, SessionStatus, SessionView } from './contract.js';
import { indexOfOpenTime, indicatorReader, indicatorSettings, lowerBound, WARMUP_CANDLES } from './indicators.js';

const BAR_MS = INTERVAL_MS['15m'];
const HOUR_MS = INTERVAL_MS['1h'];
const DAY_MS = INTERVAL_MS['1d'];
const MINUTE_MS = 60_000;

/** Temporalidades que el panel entrega. */
export type PracticeTimeframe = '15m' | '1h';

/** Una sesión de práctica. Los campos `*Time` son secretos: nunca salen en una respuesta mientras la sesión esté abierta. */
export interface PracticeSession {
  /** UUID al azar: no deriva de ninguna fecha. */
  id: string;
  /** Número de sesión (1, 2, 3…): lo asigna el store al guardarla y no se reusa. */
  seq: number;
  symbol: string;
  status: SessionStatus;
  /** El inicio se sorteó en un tramo ya visto porque no quedaba historia sin ver: no cuenta para medir el criterio (TB-48 y TB-49). */
  repeated: boolean;
  /** Primer "ahora" (cierre de 15m), ms UTC. */
  startTime: number;
  /** "Ahora" actual: la última vela de 15m visible cierra exactamente acá, ms UTC. */
  cursorTime: number;
  /** Medianoche de `anchorTimeZone` del día de inicio, ms UTC: es el instante que va a la época ficticia. */
  anchorTime: number;
  /** Pasos de 15m avanzados desde el inicio (control de concurrencia). */
  step: number;
  /** Hora real de la máquina en que se creó (no es dato de mercado), ms UTC. */
  createdAt: number;
  /** Hora real de la máquina en que se terminó o se descartó, ms UTC. */
  finishedAt: number | null;
}

/** Sesión recién sorteada, todavía sin `seq`. */
export type NewPracticeSession = Omit<PracticeSession, 'seq'>;

/** Tramo ya visto de una sesión, en ms UTC: desde `initialHistoryDays` antes del inicio hasta el cursor. */
export interface SeenSpan {
  from: number;
  to: number;
}

/** Fuentes de azar, identidad y hora real de `createSession`. */
export interface CreateSessionDeps {
  /** Número en [0, 1). */
  random: () => number;
  newId: () => string;
  /** Hora real de la máquina, ms UTC. */
  now: number;
}

export type CreateSessionResult = { ok: true; session: NewPracticeSession } | { ok: false; code: 'NO_VALID_START' };

/** Pedido de avance: `count` velas de `timeframe`. */
export interface AdvanceRequest {
  count: number;
  timeframe: PracticeTimeframe;
}

/** Cierre de la última vela de 15m de los datos: el cursor nunca pasa de acá. */
function lastCloseOf(data: IntradayData): number {
  const last = data.candles15m.at(-1);
  return last === undefined ? 0 : last.openTime + BAR_MS;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Un formateador por zona, reusado: crearlo en cada llamada cuesta decenas de ms por cada estado de sesión. */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const known = formatters.get(timeZone);
  if (known !== undefined) return known;
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  formatters.set(timeZone, created);
  return created;
}

/** Diferencia entre la hora de pared de `timeZone` y UTC en `instant`, en ms (Asunción: -3 h o -4 h según la fecha). */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? Number.NaN);
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wallAsUtc - Math.floor(instant / 1000) * 1000;
}

/** Instante (ms UTC) de la medianoche en `timeZone` del día local de `instant`. Se corrige una vez por si el cambio de horario cae entre medianoche y `instant`. */
export function localMidnight(instant: number, timeZone: string): number {
  const offset = zoneOffsetMs(instant, timeZone);
  const wallMidnight = Math.floor((instant + offset) / DAY_MS) * DAY_MS;
  return wallMidnight - zoneOffsetMs(wallMidnight - offset, timeZone);
}

/** Desfase de la zona por hora UTC. Exacto mientras el cambio de horario caiga en un borde de hora (en Asunción siempre cae). */
const offsetByHour = new Map<string, Map<number, number>>();

function hourOffsetMs(hour: number, timeZone: string): number {
  let zone = offsetByHour.get(timeZone);
  if (zone === undefined) {
    zone = new Map();
    offsetByHour.set(timeZone, zone);
  }
  const known = zone.get(hour);
  if (known !== undefined) return known;
  const computed = zoneOffsetMs(hour * HOUR_MS, timeZone);
  zone.set(hour, computed);
  return computed;
}

/** Minuto del día (0 a 1439) en `timeZone` del instante `openTime`, con la base IANA del runtime: la hora real de Asunción de la vela, exacta aun al cruzar un cambio de horario. */
export function minuteOfDay(openTime: number, timeZone: string): number {
  const wall = openTime + hourOffsetMs(Math.floor(openTime / HOUR_MS), timeZone);
  return Math.floor((((wall % DAY_MS) + DAY_MS) % DAY_MS) / MINUTE_MS);
}

/**
 * Tiempo de sesión de una vela, en segundos: `fakeEpochSeconds + (openTime − anchorTime) ÷ 1000`. Es la única función que convierte una
 * hora de mercado en lo que sale al cliente. Con la época a las 00:00 UTC y el ancla en la medianoche de Asunción, el `hh:mm` de `t`
 * (leído en UTC) es la hora de Asunción; la fecha no dice nada del mercado.
 */
export function toSessionTime(openTime: number, anchorTime: number, fakeEpochSeconds: number): number {
  return fakeEpochSeconds + Math.round((openTime - anchorTime) / 1000);
}

/**
 * El corte en el presente, en un solo lugar: índices `[from, to)` de las velas de `series` con `openTime >= firstOpenTime` que ya
 * cerraron en `cursorTime` (`openTime + intervalMs <= cursorTime`). Solo velas cerradas (regla 4) y nada posterior al "ahora".
 */
function visibleRange(
  series: readonly Candle[],
  intervalMs: number,
  firstOpenTime: number,
  cursorTime: number,
): { from: number; to: number } {
  return { from: lowerBound(series, firstOpenTime), to: lowerBound(series, cursorTime - intervalMs + 1) };
}

interface IndexRange {
  from: number;
  to: number;
}

/** Campos comunes de una vela hacia el cliente: tiempo de sesión, minuto del día y precios. */
function barBase(candle: Candle, session: PracticeSession, config: PracticeConfig): Omit<Bar15m, 'indicators'> {
  return {
    t: toSessionTime(candle.openTime, session.anchorTime, config.fakeEpochSeconds),
    m: minuteOfDay(candle.openTime, config.anchorTimeZone),
    o: candle.open,
    h: candle.high,
    l: candle.low,
    c: candle.close,
  };
}

/** Velas de 15m en `[from, to)` con sus indicadores (`rsi`, `atr`, `emaFast`, `emaSlow`) y su tiempo de sesión. */
function toBars15m(data: IntradayData, range: IndexRange, session: PracticeSession, config: PracticeConfig): Bar15m[] {
  const reader = indicatorReader(data);
  const bars: Bar15m[] = [];
  for (let i = range.from; i < range.to; i++) {
    const value = reader.bar15m(i);
    bars.push({
      ...barBase(at(data.candles15m, i), session, config),
      indicators: { rsi: value.rsi ?? null, atr: value.atr ?? null, emaFast: value.emaFast ?? null, emaSlow: value.emaSlow ?? null },
    });
  }
  return bars;
}

/** Velas de 1h en `[from, to)` con sus indicadores (`emaFast`, `emaSlow`, `adx`) y su tiempo de sesión. */
function toBars1h(data: IntradayData, range: IndexRange, session: PracticeSession, config: PracticeConfig): Bar1h[] {
  const reader = indicatorReader(data);
  const bars: Bar1h[] = [];
  for (let i = range.from; i < range.to; i++) {
    const value = reader.bar1h(i);
    bars.push({
      ...barBase(at(data.candles1h, i), session, config),
      indicators: { emaFast: value.emaFast ?? null, emaSlow: value.emaSlow ?? null, adx: value.adx ?? null },
    });
  }
  return bars;
}

/** Límites de los cierres de 15m sorteables: desde el rango pedido y la historia que alcanza para los indicadores, hasta el recorrido mínimo. */
function drawBounds(data: IntradayData, config: PracticeConfig): { lower: number; upper: number } | null {
  const first15m = data.candles15m[0];
  const first1h = data.candles1h[0];
  if (first15m === undefined || first1h === undefined) return null;
  const from = Math.max(
    Date.parse(`${config.rangeFrom}T00:00:00Z`),
    first15m.openTime + WARMUP_CANDLES['15m'] * BAR_MS,
    first1h.openTime + WARMUP_CANDLES['1h'] * HOUR_MS,
  );
  const runwayEnd = lastCloseOf(data) - config.minRunwayDays * DAY_MS;
  const to = config.rangeTo === null ? runwayEnd : Math.min(Date.parse(`${config.rangeTo}T00:00:00Z`), runwayEnd);
  const lower = Math.ceil(from / BAR_MS) * BAR_MS;
  const upper = Math.floor(to / BAR_MS) * BAR_MS;
  return upper < lower ? null : { lower, upper };
}

/** El inicio es válido si en `startTime` todos los indicadores tienen valor: ventanas completas y sin huecos (el primer cuadro sale completo). */
function isValidStart(data: IntradayData, startTime: number): boolean {
  const index = indexOfOpenTime(data.candles15m, startTime - BAR_MS);
  if (index === null) return false;
  return Object.values(indicatorReader(data).bar15m(index)).every((value) => value !== null);
}

/** Rango de índices de cierre sorteables, ambos incluidos; el índice `k` es el cierre `lower + k × 15m`. */
interface CloseRange {
  lo: number;
  hi: number;
}

/**
 * Cierres sorteables que no repiten tramo: se restan del rango los inicios `T` cuyo tramo inicial `[T − historia, T + recorrido]` se cruza
 * con algún tramo visto, es decir `T` en `[from − recorrido, to + historia]` de cada uno. Devuelve los rangos libres, ordenados.
 */
function freeCloseRanges(closes: number, lower: number, seen: readonly SeenSpan[], config: PracticeConfig): CloseRange[] {
  const history = config.initialHistoryDays * DAY_MS;
  const runway = config.minRunwayDays * DAY_MS;
  const blocked = seen
    .map((span) => ({
      lo: Math.max(0, Math.ceil((span.from - runway - lower) / BAR_MS)),
      hi: Math.min(closes - 1, Math.floor((span.to + history - lower) / BAR_MS)),
    }))
    .filter((range) => range.lo <= range.hi)
    .sort((a, b) => a.lo - b.lo);
  const free: CloseRange[] = [];
  let next = 0;
  for (const range of blocked) {
    if (range.lo > next) free.push({ lo: next, hi: range.lo - 1 });
    next = Math.max(next, range.hi + 1);
  }
  if (next <= closes - 1) free.push({ lo: next, hi: closes - 1 });
  return free;
}

/** El `k`-ésimo cierre de los `ranges` (en orden), con `k` uniforme entre todos. */
function pickClose(ranges: readonly CloseRange[], random: () => number): number {
  const total = ranges.reduce((sum, range) => sum + range.hi - range.lo + 1, 0);
  let k = Math.floor(random() * total);
  for (const range of ranges) {
    const size = range.hi - range.lo + 1;
    if (k < size) return range.lo + k;
    k -= size;
  }
  return 0;
}

/** Sortea un inicio uniforme entre los cierres de `ranges` con ventanas completas y sin huecos, hasta `maxStartAttempts`; `null` si ninguno sirve. */
function drawStart(
  data: IntradayData,
  config: PracticeConfig,
  lower: number,
  ranges: readonly CloseRange[],
  random: () => number,
): number | null {
  if (ranges.length === 0) return null;
  for (let attempt = 0; attempt < config.maxStartAttempts; attempt++) {
    const startTime = lower + pickClose(ranges, random) * BAR_MS;
    if (isValidStart(data, startTime)) return startTime;
  }
  return null;
}

/**
 * Sortea el inicio de una sesión: un cierre de 15m uniforme en el tiempo (no se elige por régimen, eso sería mirar el futuro) en
 * `[rangeFrom, fin − minRunwayDays]`, con ventanas completas y sin huecos, entre los que no repiten un tramo de `seen`. Cuando ya no queda
 * historia sin ver, sortea entre todos y marca la sesión como `repeated` (decisión 9, opción B). `NO_VALID_START` solo si ningún sorteo
 * cae en un punto válido. Sin `seq`: lo asigna el store al guardarla.
 */
export function createSession(
  data: IntradayData,
  config: PracticeConfig,
  deps: CreateSessionDeps,
  seen: readonly SeenSpan[] = [],
): CreateSessionResult {
  const bounds = drawBounds(data, config);
  if (bounds === null) return { ok: false, code: 'NO_VALID_START' };
  const closes = (bounds.upper - bounds.lower) / BAR_MS + 1;
  const all: CloseRange[] = [{ lo: 0, hi: closes - 1 }];
  const free = seen.length === 0 ? all : freeCloseRanges(closes, bounds.lower, seen, config);
  const fresh = drawStart(data, config, bounds.lower, free, deps.random);
  const repeatedStart = fresh === null && seen.length > 0 ? drawStart(data, config, bounds.lower, all, deps.random) : null;
  const startTime = fresh ?? repeatedStart;
  if (startTime === null) return { ok: false, code: 'NO_VALID_START' };
  return {
    ok: true,
    session: {
      id: deps.newId(),
      symbol: config.symbol,
      status: 'open',
      repeated: fresh === null,
      startTime,
      cursorTime: startTime,
      anchorTime: localMidnight(startTime, config.anchorTimeZone),
      step: 0,
      createdAt: deps.now,
      finishedAt: null,
    },
  };
}

/** Cierre al que lleva el pedido, sin recortar: `count` cierres de 15m, o `count` cierres de hora (el primero es el de la hora en curso). */
function requestedCursor(cursorTime: number, request: AdvanceRequest): number {
  if (request.timeframe === '15m') return cursorTime + request.count * BAR_MS;
  return (Math.floor(cursorTime / HOUR_MS) + request.count) * HOUR_MS;
}

/**
 * Avanza el cursor y devuelve las velas que cerraron en el avance, con sus indicadores. El cursor nunca pasa del último cierre de 15m de
 * los datos; si llega ahí (por recorte o justo), `stop` es `end_of_data`. Un hueco no frena el avance: el cursor sigue y no hay velas
 * nuevas en ese tramo. El llamador comprueba antes que la sesión esté abierta y que `request` sea válido (`count` entero de 1 a `maxAdvance`).
 */
export function advanceSession(
  session: PracticeSession,
  data: IntradayData,
  config: PracticeConfig,
  request: AdvanceRequest,
): { session: PracticeSession; delta: SessionDelta } {
  const end = lastCloseOf(data);
  const cursorTime = Math.min(requestedCursor(session.cursorTime, request), end);
  const next: PracticeSession = {
    ...session,
    cursorTime,
    step: session.step + (cursorTime - session.cursorTime) / BAR_MS,
  };
  // Las velas que cierran después del cursor anterior: `openTime + intervalMs > cursor anterior`.
  const range15m = visibleRange(data.candles15m, BAR_MS, session.cursorTime - BAR_MS + 1, cursorTime);
  const range1h = visibleRange(data.candles1h, HOUR_MS, session.cursorTime - HOUR_MS + 1, cursorTime);
  return {
    session: next,
    delta: {
      step: next.step,
      appended: { '15m': toBars15m(data, range15m, next, config), '1h': toBars1h(data, range1h, next, config) },
      stop: cursorTime >= end ? { reason: 'end_of_data' } : null,
    },
  };
}

/** Termina la sesión (idempotente: una ya terminada se devuelve igual, con su `finishedAt` original). `now` es la hora real de la máquina. */
export function finishSession(session: PracticeSession, now: number): PracticeSession {
  return session.status === 'finished' ? session : { ...session, status: 'finished', finishedAt: now };
}

/**
 * Descarta la sesión: no se revela y su tramo cuenta como visto. Idempotente (una ya descartada se devuelve igual, con su `finishedAt`
 * original). El llamador comprueba antes que no esté terminada. `now` es la hora real de la máquina.
 */
export function discardSession(session: PracticeSession, now: number): PracticeSession {
  return session.status === 'discarded' ? session : { ...session, status: 'discarded', finishedAt: now };
}

/** Las últimas `limit` velas del rango, con el aviso de si quedaron más viejas afuera. */
function limitRange(range: IndexRange, limit: number): { range: IndexRange; truncated: boolean } {
  const truncated = range.to - range.from > limit;
  return { range: truncated ? { from: range.to - limit, to: range.to } : range, truncated };
}

/**
 * Estado de la sesión en su cursor, ya enmascarado: velas cerradas desde `initialHistoryDays` antes del inicio hasta el cursor
 * (las últimas `stateCandleLimit` de cada temporalidad), sin ninguna hora de mercado. `reveal` solo con la sesión terminada.
 */
export function sessionView(session: PracticeSession, data: IntradayData, config: PracticeConfig): SessionView {
  const historyStart = session.startTime - config.initialHistoryDays * DAY_MS;
  const m15 = limitRange(visibleRange(data.candles15m, BAR_MS, historyStart, session.cursorTime), config.stateCandleLimit);
  const h1 = limitRange(visibleRange(data.candles1h, HOUR_MS, historyStart, session.cursorTime), config.stateCandleLimit);
  return {
    id: session.id,
    seq: session.seq,
    status: session.status,
    repeated: session.repeated,
    symbol: session.symbol,
    step: session.step,
    startBarT: toSessionTime(session.startTime - BAR_MS, session.anchorTime, config.fakeEpochSeconds),
    candles: { '15m': toBars15m(data, m15.range, session, config), '1h': toBars1h(data, h1.range, session, config) },
    truncated: { '15m': m15.truncated, '1h': h1.truncated },
    atEnd: session.cursorTime >= lastCloseOf(data),
    indicatorSettings: indicatorSettings(),
    reveal:
      session.status === 'finished'
        ? {
            startedAt: new Date(session.startTime).toISOString(),
            endedAt: new Date(session.cursorTime).toISOString(),
            firstVisibleAt: new Date(historyStart).toISOString(),
          }
        : null,
  };
}

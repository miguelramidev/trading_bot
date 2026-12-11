// API falsa del panel de práctica (TB-46): la misma interfaz `PracticeApi` en memoria, con velas sintéticas y los mismos códigos de error que el servidor.
// La usan los tests y el desarrollo sin servidor. No usa `Date`: el tiempo es "de sesión" (segundos) y las horas de las sesiones son contadores.
// Supuesto: `step` cuenta velas de 15m desde la vela 0 (la de `startBarT`), como en el servidor (`session.ts`).
import {
  advanceBody,
  type Bar15m,
  type Bar1h,
  type IndicatorSettings,
  type SessionListItem,
  type SessionStatus,
  type SessionView,
} from '../../../src/practice/contract';
import { ERROR_CODES, PracticeApiError, type PracticeApi } from './practice-api';

/** Opciones de la API falsa; todas tienen valor por defecto. */
export interface FakeApiOptions {
  /** Semilla de las velas: la misma semilla da las mismas sesiones. */
  readonly seed?: number;
  /** Velas de 15m que se pueden recorrer después de la vela 0 (por defecto 2.880: 30 días). */
  readonly runBars?: number;
  /** Cambio de horario: las velas desde `afterStep` velas de la vela 0 llevan `m` corrido `minutes`. `null` lo quita. Por defecto, +60 a los 10 días. */
  readonly dstShift?: { readonly afterStep: number; readonly minutes: number } | null;
  /** Qué sesiones nacen con `repeated: true` (por defecto, ninguna). */
  readonly isRepeated?: (seq: number) => boolean;
}

/** La API falsa más lo que sirve para forzar fallos en los tests. */
export interface FakeApi extends PracticeApi {
  /** El próximo pedido (de cualquier método) falla con este error; los siguientes pedidos de la cola, uno por uno. */
  failNext(error: PracticeApiError): void;
}

/** Tiempo de sesión de la medianoche de Asunción del ancla (2000-01-01), igual al `fakeEpochSeconds` del servidor. */
const FAKE_EPOCH = 946_684_800;
const BAR_SECONDS = 900;
const HOUR_SECONDS = 3600;
const DAY_MINUTES = 1440;
/** 20 días de historia visible al empezar. */
const HISTORY_BARS = 1920;
/** Tope de velas por temporalidad en `GET` (`stateCandleLimit` del servidor). */
const STATE_CANDLE_LIMIT = 3000;
const MAX_ADVANCE = { '15m': 672, '1h': 168 } as const;
/** Hora (ms) de creación de la sesión 0; cada sesión suma un minuto. Es un contador, no un reloj. */
const CREATED_AT_BASE = 1_700_000_000_000;
const LIST_DEFAULT_LIMIT = 20;
/** Fechas reveladas fijas de la sesión terminada (el servidor las saca de las velas reales). */
const FAKE_REVEAL = { startedAt: '2023-03-14T06:00:00.000Z', endedAt: '2023-04-13T06:00:00.000Z', firstVisibleAt: '2023-02-22T06:00:00.000Z' };

const SETTINGS: IndicatorSettings = {
  emaFastPeriod: 50,
  emaSlowPeriod: 200,
  adxPeriod: 14,
  adxTrendMin: 25,
  adxRangeMax: 20,
  rsiPeriod: 14,
  rsiLongLevel: 40,
  rsiShortLevel: 60,
  atrPeriod: 14,
};

interface Ohlc {
  readonly t: number;
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
}

type Indicator = number | null;

/** Todas las velas de una sesión, con indicadores calculados solo con datos hasta cada vela. */
interface Series {
  readonly bars15m: readonly Bar15m[];
  readonly bars1h: readonly Bar1h[];
  /** Posición, en `bars15m`, de la última vela de 15m de cada vela de 1h: la de 1h cierra con esa. */
  readonly closeIndex1h: readonly number[];
  /** Posición de la vela 0 en `bars15m`. */
  readonly startIndex: number;
  readonly startBarT: number;
}

interface FakeSession {
  readonly id: string;
  readonly seq: number;
  readonly repeated: boolean;
  readonly series: Series;
  status: SessionStatus;
  /** Posición, en `bars15m`, de la última vela visible. */
  cursor: number;
}

const mod = (n: number, m: number): number => ((n % m) + m) % m;

/** Generador pseudoaleatorio con semilla (mulberry32): devuelve números en [0, 1). */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function emaOf(bars: readonly Ohlc[], period: number): Indicator[] {
  const out: Indicator[] = bars.map(() => null);
  const k = 2 / (period + 1);
  let prev = 0;
  let sum = 0;
  bars.forEach((bar, i) => {
    if (i < period - 1) {
      sum += bar.c;
      return;
    }
    prev = i === period - 1 ? (sum + bar.c) / period : bar.c * k + prev * (1 - k);
    out[i] = prev;
  });
  return out;
}

function rsiOf(bars: readonly Ohlc[], period: number): Indicator[] {
  const out: Indicator[] = bars.map(() => null);
  let gain = 0;
  let loss = 0;
  bars.forEach((bar, i) => {
    const before = bars[i - 1];
    if (before === undefined) return;
    const change = bar.c - before.c;
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (i >= period) out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  });
  return out;
}

function trueRange(bar: Ohlc, before: Ohlc): number {
  return Math.max(bar.h - bar.l, Math.abs(bar.h - before.c), Math.abs(bar.l - before.c));
}

function atrOf(bars: readonly Ohlc[], period: number): Indicator[] {
  const out: Indicator[] = bars.map(() => null);
  let atr = 0;
  bars.forEach((bar, i) => {
    const before = bars[i - 1];
    if (before === undefined) return;
    const tr = trueRange(bar, before);
    atr = i <= period ? atr + tr / period : (atr * (period - 1) + tr) / period;
    if (i >= period) out[i] = atr;
  });
  return out;
}

function adxOf(bars: readonly Ohlc[], period: number): Indicator[] {
  const out: Indicator[] = bars.map(() => null);
  let smoothTr = 0;
  let smoothUp = 0;
  let smoothDown = 0;
  let adx = 0;
  let dxSum = 0;
  bars.forEach((bar, i) => {
    const before = bars[i - 1];
    if (before === undefined) return;
    const upMove = bar.h - before.h;
    const downMove = before.l - bar.l;
    const up = upMove > downMove && upMove > 0 ? upMove : 0;
    const down = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = trueRange(bar, before);
    if (i <= period) {
      smoothTr += tr;
      smoothUp += up;
      smoothDown += down;
    } else {
      smoothTr += tr - smoothTr / period;
      smoothUp += up - smoothUp / period;
      smoothDown += down - smoothDown / period;
    }
    if (i < period) return;
    const diUp = (100 * smoothUp) / smoothTr;
    const diDown = (100 * smoothDown) / smoothTr;
    const dx = diUp + diDown === 0 ? 0 : (100 * Math.abs(diUp - diDown)) / (diUp + diDown);
    if (i < 2 * period - 1) {
      dxSum += dx;
    } else if (i === 2 * period - 1) {
      adx = (dxSum + dx) / period;
      out[i] = adx;
    } else {
      adx = (adx * (period - 1) + dx) / period;
      out[i] = adx;
    }
  });
  return out;
}

/** Paseo aleatorio con tendencia lenta; cada vela abre donde cerró la anterior. `firstT` es el `t` de la primera. */
function randomWalk(random: () => number, count: number, firstT: number): Ohlc[] {
  const bars: Ohlc[] = [];
  let price = 40_000 + random() * 20_000;
  const phase = random() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const open = price;
    const drift = Math.sin(i / 400 + phase) * 0.0006;
    const close = open * (1 + drift + (random() - 0.5) * 0.008);
    const high = Math.max(open, close) * (1 + random() * 0.002);
    const low = Math.min(open, close) * (1 - random() * 0.002);
    bars.push({ t: firstT + i * BAR_SECONDS, o: round2(open), h: round2(high), l: round2(low), c: round2(close) });
    price = close;
  }
  return bars;
}

/** Agrupa las velas de 15m que forman una hora completa (empieza en múltiplo de 3600 en tiempo de sesión). */
function hourlyOf(bars15m: readonly Ohlc[]): { bars: Ohlc[]; closeIndex: number[] } {
  const bars: Ohlc[] = [];
  const closeIndex: number[] = [];
  bars15m.forEach((first, i) => {
    const group = bars15m.slice(i, i + 4);
    if (mod(first.t, HOUR_SECONDS) !== 0 || group.length < 4) return;
    bars.push({
      t: first.t,
      o: first.o,
      h: Math.max(...group.map((b) => b.h)),
      l: Math.min(...group.map((b) => b.l)),
      c: group[3]?.c ?? first.c,
    });
    closeIndex.push(i + 3);
  });
  return { bars, closeIndex };
}

function buildSeries(seed: number, runBars: number, dstShift: FakeApiOptions['dstShift']): Series {
  const random = createRandom(seed);
  // La vela 0 cae en cualquier cuarto de hora del primer día del ancla.
  const startBarT = FAKE_EPOCH + Math.floor(random() * 96) * BAR_SECONDS;
  const startIndex = HISTORY_BARS - 1;
  const raw15m = randomWalk(random, HISTORY_BARS + runBars, startBarT - startIndex * BAR_SECONDS);
  const hourly = hourlyOf(raw15m);
  const shiftFromT = dstShift === null || dstShift === undefined ? null : startBarT + dstShift.afterStep * BAR_SECONDS;
  const minuteOf = (t: number): number => {
    const shift = shiftFromT !== null && dstShift && t >= shiftFromT ? dstShift.minutes : 0;
    return mod(Math.floor((t - FAKE_EPOCH) / 60) + shift, DAY_MINUTES);
  };
  const emaFast15 = emaOf(raw15m, SETTINGS.emaFastPeriod);
  const emaSlow15 = emaOf(raw15m, SETTINGS.emaSlowPeriod);
  const rsi = rsiOf(raw15m, SETTINGS.rsiPeriod);
  const atr = atrOf(raw15m, SETTINGS.atrPeriod);
  const emaFast1h = emaOf(hourly.bars, SETTINGS.emaFastPeriod);
  const emaSlow1h = emaOf(hourly.bars, SETTINGS.emaSlowPeriod);
  const adx = adxOf(hourly.bars, SETTINGS.adxPeriod);
  const at = (values: readonly Indicator[], i: number): Indicator => values[i] ?? null;
  return {
    bars15m: raw15m.map((b, i) => ({
      ...b,
      m: minuteOf(b.t),
      indicators: { rsi: at(rsi, i), atr: at(atr, i), emaFast: at(emaFast15, i), emaSlow: at(emaSlow15, i) },
    })),
    bars1h: hourly.bars.map((b, i) => ({
      ...b,
      m: minuteOf(b.t),
      indicators: { emaFast: at(emaFast1h, i), emaSlow: at(emaSlow1h, i), adx: at(adx, i) },
    })),
    closeIndex1h: hourly.closeIndex,
    startIndex,
    startBarT,
  };
}

const httpError = (status: number, code: string, sessionId: string | null = null): PracticeApiError =>
  new PracticeApiError({ kind: 'http', status, code, sessionId });

/** Velas de 1h ya cerradas cuando la última vela de 15m visible es `cursor`. */
function visible1h(series: Series, cursor: number): Bar1h[] {
  return series.bars1h.filter((_, i) => (series.closeIndex1h[i] ?? Infinity) <= cursor);
}

function viewOf(session: FakeSession): SessionView {
  const { series, cursor } = session;
  const bars15m = series.bars15m.slice(0, cursor + 1);
  const bars1h = visible1h(series, cursor);
  return {
    id: session.id,
    seq: session.seq,
    status: session.status,
    repeated: session.repeated,
    symbol: 'BTCUSDT',
    step: cursor - series.startIndex,
    startBarT: series.startBarT,
    candles: { '15m': bars15m.slice(-STATE_CANDLE_LIMIT), '1h': bars1h.slice(-STATE_CANDLE_LIMIT) },
    truncated: { '15m': bars15m.length > STATE_CANDLE_LIMIT, '1h': bars1h.length > STATE_CANDLE_LIMIT },
    atEnd: cursor >= series.bars15m.length - 1,
    indicatorSettings: SETTINGS,
    reveal: session.status === 'finished' ? FAKE_REVEAL : null,
  };
}

const createdAtOf = (seq: number): number => CREATED_AT_BASE + seq * 60_000;

function listItemOf(session: FakeSession): SessionListItem {
  const createdAt = createdAtOf(session.seq);
  return {
    id: session.id,
    seq: session.seq,
    status: session.status,
    repeated: session.repeated,
    step: session.cursor - session.series.startIndex,
    createdAt,
    finishedAt: session.status === 'open' ? null : createdAt + 30_000,
  };
}

/** Posición de la última vela de 15m visible después de pedir `count` velas de `timeframe` desde `cursor`, sin pasar del final. */
function cursorAfter(series: Series, cursor: number, timeframe: '15m' | '1h', count: number): number {
  const last = series.bars15m.length - 1;
  if (timeframe === '15m') return Math.min(cursor + count, last);
  // Cierre actual en tiempo de sesión; `count` cierres de hora desde ahí (el primero es el de la hora en curso).
  const closeT = (series.bars15m[cursor]?.t ?? 0) + BAR_SECONDS;
  const targetCloseT = (Math.floor(closeT / HOUR_SECONDS) + count) * HOUR_SECONDS;
  return Math.min(cursor + (targetCloseT - closeT) / BAR_SECONDS, last);
}

/** Crea la API falsa. Cada sesión tiene su propia serie (semilla + número de sesión). Respeta los 409, 404 y 400 del servidor. */
export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
  const seed = options.seed ?? 1;
  const runBars = options.runBars ?? 2880;
  const dstShift = options.dstShift === undefined ? { afterStep: 960, minutes: 60 } : options.dstShift;
  const isRepeated = options.isRepeated ?? (() => false);
  const sessions: FakeSession[] = [];
  const queuedFailures: PracticeApiError[] = [];

  /** Lanza el fallo forzado, si hay uno; si no, sigue. */
  function checkForcedFailure(): void {
    const failure = queuedFailures.shift();
    if (failure) throw failure;
  }

  /** Convierte lo que lanza `fn` en un rechazo, como un pedido real. */
  function respond<T>(fn: () => T): Promise<T> {
    return new Promise((resolve) => {
      resolve(fn());
    });
  }

  function find(id: string): FakeSession {
    const session = sessions.find((s) => s.id === id);
    if (!session) throw httpError(404, ERROR_CODES.notFound);
    return session;
  }

  return {
    failNext: (error) => {
      queuedFailures.push(error);
    },

    createSession: () =>
      respond(() => {
        checkForcedFailure();
        const open = sessions.find((s) => s.status === 'open');
        if (open) throw httpError(409, ERROR_CODES.openSessionExists, open.id);
        const seq = sessions.length + 1;
        const series = buildSeries(seed + seq * 7919, runBars, dstShift);
        const session: FakeSession = {
          id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
          seq,
          repeated: isRepeated(seq),
          series,
          status: 'open',
          cursor: series.startIndex,
        };
        sessions.push(session);
        return viewOf(session);
      }),

    listSessions: (query) =>
      respond(() => {
        checkForcedFailure();
        const limit = query.limit ?? LIST_DEFAULT_LIMIT;
        const matching = sessions
          .filter((s) => query.status === undefined || s.status === query.status)
          .filter((s) => query.before === undefined || createdAtOf(s.seq) < query.before)
          .sort((a, b) => b.seq - a.seq);
        const items = matching.slice(0, limit).map(listItemOf);
        const last = items[items.length - 1];
        return { items, nextBefore: matching.length > limit && last ? last.createdAt : null };
      }),

    getSession: (id) =>
      respond(() => {
        checkForcedFailure();
        return viewOf(find(id));
      }),

    advance: (id, body) =>
      respond(() => {
        checkForcedFailure();
        const parsed = advanceBody.safeParse(body);
        if (!parsed.success || parsed.data.count > MAX_ADVANCE[parsed.data.timeframe]) throw httpError(400, 'INVALID_REQUEST');
        const { fromStep, count, timeframe } = parsed.data;
        const session = find(id);
        if (session.status === 'finished') throw httpError(409, ERROR_CODES.finished);
        if (session.status === 'discarded') throw httpError(409, ERROR_CODES.discarded);
        const { series } = session;
        if (fromStep !== session.cursor - series.startIndex) throw httpError(409, ERROR_CODES.stepMismatch);
        const before = session.cursor;
        session.cursor = cursorAfter(series, before, timeframe, count);
        const closed1h = series.bars1h.filter((_, i) => {
          const close = series.closeIndex1h[i] ?? Infinity;
          return close > before && close <= session.cursor;
        });
        return {
          step: session.cursor - series.startIndex,
          appended: { '15m': series.bars15m.slice(before + 1, session.cursor + 1), '1h': closed1h },
          stop: session.cursor >= series.bars15m.length - 1 ? { reason: 'end_of_data' } : null,
        };
      }),

    finish: (id) =>
      respond(() => {
        checkForcedFailure();
        const session = find(id);
        if (session.status === 'discarded') throw httpError(409, ERROR_CODES.discarded);
        session.status = 'finished';
        return viewOf(session);
      }),

    discard: (id) =>
      respond(() => {
        checkForcedFailure();
        const session = find(id);
        if (session.status === 'finished') throw httpError(409, ERROR_CODES.finished);
        session.status = 'discarded';
      }),
  };
}

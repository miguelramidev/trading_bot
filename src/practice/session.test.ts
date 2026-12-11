// Prueba la sesión del panel de práctica (TB-46): que no se entregue nunca una vela del futuro (propiedad con 200 sesiones al azar e
// invariancia por recorte), que no salga ninguna fecha real mientras la sesión está abierta, el tiempo de sesión (hora de Asunción sin
// fecha), el minuto del día en Asunción (`m`, también al cruzar un cambio de horario), el sorteo del inicio (huecos, rango, recorrido
// mínimo, tramos ya vistos y `repeated`), el avance (15m, 1h, recorte al final, hueco), la vista (`startBarT`, claves del contrato),
// el cierre y el descarte.
import { describe, expect, it } from 'vitest';
import { assembleIntradayData, type IntradayData } from '../backtest/intraday-data.js';
import { INTERVAL_MS, type Candle } from '../exchange/types.js';
import { DAY, HOUR, M15, T0, practiceConfig, practiceData, practiceRaw, seededRandom, withFutureScrambled } from '../../tests/helpers/practice-data.js';
import type { SessionDelta, SessionView } from './contract.js';
import {
  advanceSession,
  createSession,
  discardSession,
  finishSession,
  localMidnight,
  minuteOfDay,
  sessionView,
  toSessionTime,
  type NewPracticeSession,
  type PracticeSession,
  type SeenSpan,
} from './session.js';

const config = practiceConfig();
const EPOCH = config.fakeEpochSeconds;
/** `random` que da el 0,5 de siempre: con los datos de 90 días y 10 de recorrido, el inicio es el 2024-03-01 20:00 UTC (a mano: 1000 h + 460 h). */
const MID_START = Date.UTC(2024, 2, 1, 20);
/** Medianoche de Asunción (UTC−3 en marzo de 2024) del 2024-03-01. */
const MID_ANCHOR = Date.UTC(2024, 2, 1, 3);

/** El store le pone el `seq` a una sesión recién sorteada: acá va siempre el 1. */
function withSeq(session: NewPracticeSession): PracticeSession {
  return { ...session, seq: 1 };
}

function open(data = practiceData(), random = 0.5, cfg = config): PracticeSession {
  const result = createSession(data, cfg, { random: () => random, newId: () => 'sesion-1', now: 1_700_000_000_000 });
  if (!result.ok) throw new Error('la sesión de prueba tendría que crearse');
  return withSeq(result.session);
}

/** Vuelve a calcular el `openTime` de una vela a partir de su `t`, del lado del test (con el ancla secreta de la sesión). */
function openTimeOf(t: number, session: Pick<PracticeSession, 'anchorTime'>): number {
  return session.anchorTime + (t - EPOCH) * 1000;
}

describe('sin futuro: toda vela entregada ya cerró en el cursor', () => {
  it('en 200 sesiones con semilla y avances al azar, ninguna vela de la vista ni de un avance cierra después del cursor', () => {
    const data = practiceData();
    let bars = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const random = seededRandom(seed);
      const created = createSession(data, config, { random, newId: () => `s${seed}`, now: seed });
      if (!created.ok) throw new Error(`la semilla ${seed} no dio inicio`);
      let session = withSeq(created.session);
      const seen = { '15m': new Set<number>(), '1h': new Set<number>() };
      const check = (timeframe: '15m' | '1h', list: readonly { t: number }[], current: PracticeSession): void => {
        for (const bar of list) {
          const openTime = openTimeOf(bar.t, current);
          expect(openTime + INTERVAL_MS[timeframe]).toBeLessThanOrEqual(current.cursorTime);
          expect(openTime % INTERVAL_MS[timeframe]).toBe(0);
          expect(seen[timeframe].has(bar.t)).toBe(false); // una vela sale una sola vez
          seen[timeframe].add(bar.t);
          bars++;
        }
      };
      const view = sessionView(session, data, config);
      check('15m', view.candles['15m'], session);
      check('1h', view.candles['1h'], session);
      const advances = 1 + Math.floor(random() * 6);
      for (let k = 0; k < advances; k++) {
        const timeframe = random() < 0.5 ? '15m' : '1h';
        const count = 1 + Math.floor(random() * (timeframe === '15m' ? 40 : 10));
        const next = advanceSession(session, data, config, { count, timeframe });
        session = next.session;
        check('15m', next.delta.appended['15m'], session);
        check('1h', next.delta.appended['1h'], session);
      }
    }
    expect(bars).toBeGreaterThan(200 * 288); // el test recorrió velas de verdad
  });

  it('con el cursor a mitad de hora no está la vela de 1h en formación, y aparece una sola vez al cerrar la hora', () => {
    const data = practiceData();
    let session = open(data); // 20:00, justo en punto
    const hourBarT = toSessionTime(Date.UTC(2024, 2, 1, 20), MID_ANCHOR, EPOCH);
    const appearances: number[] = [];
    for (let step = 1; step <= 8; step++) {
      const next = advanceSession(session, data, config, { count: 1, timeframe: '15m' });
      session = next.session;
      appearances.push(next.delta.appended['1h'].filter((bar) => bar.t === hourBarT).length);
      const view = sessionView(session, data, config);
      const lastHour = view.candles['1h'].at(-1);
      const hasHourBar = view.candles['1h'].some((bar) => bar.t === hourBarT);
      // la hora de las 20:00 solo está en la vista desde que el cursor llegó a las 21:00 (paso 4)
      expect(hasHourBar).toBe(step >= 4);
      expect(lastHour?.t).toBe(step >= 8 ? hourBarT + 3600 : step >= 4 ? hourBarT : hourBarT - 3600);
    }
    // aparece en `appended` solo en el 4.º avance de 15m (el cierre de las 21:00)
    expect(appearances).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
  });
});

describe('invariancia por recorte: cambiar el futuro no cambia lo entregado', () => {
  /** Corre una sesión con avances fijos y devuelve cada respuesta serializada, en orden. */
  function run(data: ReturnType<typeof practiceData>, seed: number): { outputs: string[]; final: PracticeSession } {
    const random = seededRandom(seed);
    const created = createSession(data, config, { random, newId: () => `s${seed}`, now: 5 });
    if (!created.ok) throw new Error('sin inicio');
    let session = withSeq(created.session);
    const outputs = [JSON.stringify(sessionView(session, data, config))];
    for (let k = 0; k < 5; k++) {
      const timeframe = k % 2 === 0 ? '15m' : '1h';
      const next = advanceSession(session, data, config, { count: 1 + Math.floor(random() * 30), timeframe });
      session = next.session;
      outputs.push(JSON.stringify(next.delta));
      outputs.push(JSON.stringify(sessionView(session, data, config)));
    }
    return { outputs, final: session };
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('con la semilla %i, la vista y los avances son idénticos byte a byte con otro futuro', (seed) => {
    const data = practiceData();
    const original = run(data, seed);
    const cursor = original.final.cursorTime;
    const other = withFutureScrambled(data, cursor, seed + 1000);
    // el recorte tiene que ser real: hay velas después del cursor y cambiaron
    const lastOriginal = data.candles15m.at(-1);
    const lastOther = other.candles15m.at(-1);
    expect(lastOriginal).toBeDefined();
    expect(lastOther?.close).not.toBe(lastOriginal?.close);
    expect(other).not.toBe(data);
    const scrambled = run(other, seed);
    expect(scrambled.final.cursorTime).toBe(cursor);
    expect(scrambled.outputs).toEqual(original.outputs);
  });

  it('también es idéntico si se cambia justo la vela de 15m y la de 1h que cierran después del cursor', () => {
    const data = practiceData();
    const session = open(data);
    const before = JSON.stringify(sessionView(session, data, config));
    const other = withFutureScrambled(data, session.cursorTime, 99);
    expect(JSON.stringify(sessionView(session, other, config))).toBe(before);
  });
});

/** Revisa que un valor de respuesta no tenga ninguna fecha real: claves prohibidas, números con forma de ms y textos con forma de fecha ISO. */
function dateLeaks(value: unknown, path = '$'): string[] {
  const forbidden = new Set(['startTime', 'cursorTime', 'anchorTime', 'openTime', 'closeTime']);
  if (typeof value === 'number') return value >= 1e12 && value < 1e13 ? [`${path}: número con forma de ms (${value})`] : [];
  if (typeof value === 'string') return /\d{4}-\d{2}-\d{2}/.test(value) ? [`${path}: texto con forma de fecha (${value})`] : [];
  if (Array.isArray(value)) return value.flatMap((item, i) => dateLeaks(item, `${path}[${i}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => [...(forbidden.has(key) ? [`${path}.${key}: clave prohibida`] : []), ...dateLeaks(item, `${path}.${key}`)]);
  }
  return [];
}

describe('sin fechas: con la sesión abierta no sale ninguna fecha real', () => {
  it('el revisor detecta cada tipo de fuga (el test de abajo no es vacío)', () => {
    expect(dateLeaks({ openTime: 5 })).toHaveLength(1);
    expect(dateLeaks({ a: [1_700_000_000_000] })).toHaveLength(1);
    expect(dateLeaks({ reveal: { startedAt: '2024-03-01T20:00:00.000Z' } })).toHaveLength(1);
    expect(dateLeaks({ t: 946_684_800, o: 1.5, nested: { ok: 'sesion-1' } })).toEqual([]);
  });

  it('la vista y cada avance de 15m y de 1h no llevan startTime, cursorTime, anchorTime, openTime ni closeTime, ni ms ni fechas ISO', () => {
    const data = practiceData();
    let session = open(data);
    const view = sessionView(session, data, config);
    expect(dateLeaks(view)).toEqual([]);
    expect(view.reveal).toBeNull();
    expect(view.candles['15m'].length).toBeGreaterThan(0);
    for (const request of [
      { count: 1, timeframe: '15m' },
      { count: 3, timeframe: '1h' },
      { count: 50, timeframe: '15m' },
      { count: 100_000, timeframe: '1h' }, // hasta el final de los datos
    ] as const) {
      const next = advanceSession(session, data, config, request);
      session = next.session;
      expect(dateLeaks(next.delta)).toEqual([]);
      expect(dateLeaks(sessionView(session, data, config))).toEqual([]);
    }
  });

  it('en los primeros y en los últimos cuadros de una sesión larga tampoco hay fugas, aun con la hora del día visible', () => {
    const data = practiceData();
    for (const random of [0, 0.25, 0.75, 0.9999]) {
      const view = sessionView(open(data, random), data, config);
      expect(dateLeaks(view)).toEqual([]);
      const times = [...view.candles['15m'], ...view.candles['1h']].map((bar) => bar.t);
      expect(times.every((t) => Number.isInteger(t) && t < 1e11)).toBe(true);
    }
  });

  it('con finishSession la vista trae reveal con las tres fechas reales en ISO 8601 UTC', () => {
    const data = practiceData();
    const session = advanceSession(open(data), data, config, { count: 8, timeframe: '15m' }).session;
    const finished = finishSession(session, 1_800_000_000_000);
    const view = sessionView(finished, data, config);
    expect(view.status).toBe('finished');
    expect(view.reveal).toEqual({
      startedAt: '2024-03-01T20:00:00.000Z',
      endedAt: '2024-03-01T22:00:00.000Z',
      firstVisibleAt: '2024-02-27T20:00:00.000Z', // 3 días de historia visible
    });
  });
});

describe('tiempo de sesión', () => {
  it('toSessionTime es la época más la distancia en segundos al ancla (también antes del ancla)', () => {
    expect(toSessionTime(1_000_000, 1_000_000, 946_684_800)).toBe(946_684_800);
    expect(toSessionTime(1_000_000 + 900_000, 1_000_000, 946_684_800)).toBe(946_685_700);
    expect(toSessionTime(1_000_000 - 3_600_000, 1_000_000, 946_684_800)).toBe(946_681_200);
  });

  it('la vela de 1h y su primera vela de 15m tienen el mismo t', () => {
    const data = practiceData();
    const session = advanceSession(open(data), data, config, { count: 10, timeframe: '1h' }).session;
    const view = sessionView(session, data, config);
    const t15 = new Set(view.candles['15m'].map((bar) => bar.t));
    expect(view.candles['1h'].length).toBeGreaterThan(24);
    for (const bar of view.candles['1h']) expect(t15.has(bar.t)).toBe(true);
    // los cuatro cuartos de la hora: t, t+900, t+1800, t+2700
    const hour = view.candles['1h'].at(-1);
    expect(hour).toBeDefined();
    for (const offset of [0, 900, 1800, 2700]) expect(t15.has((hour?.t ?? 0) + offset)).toBe(true);
  });

  it('la medianoche de Asunción del día de inicio es la época ficticia', () => {
    const data = practiceData();
    const session = open(data);
    expect(session.anchorTime).toBe(MID_ANCHOR);
    const view = sessionView(session, data, config);
    const midnight = view.candles['15m'].find((bar) => bar.t === EPOCH);
    expect(midnight).toBeDefined();
    expect(midnight?.o).toBe(data.candles15m.find((c) => c.openTime === MID_ANCHOR)?.open);
  });

  it('t mod 86400 es 0 exactamente en la primera vela de cada día de Asunción, y su hh:mm UTC es la hora de Asunción', () => {
    const data = practiceData();
    const view = sessionView(open(data), data, config);
    const midnights = view.candles['15m'].filter((bar) => bar.t % 86_400 === 0);
    // historia visible: 2024-02-27 20:00Z a 2024-03-01 20:00Z = medianoches (Asunción, UTC−3) del 28, 29 de febrero y 1 de marzo
    expect(midnights.map((bar) => bar.t)).toEqual([EPOCH - 2 * 86_400, EPOCH - 86_400, EPOCH]);
    // la vela que abre a las 19:45 UTC es la de las 16:45 de Asunción
    const last = view.candles['15m'].at(-1);
    const hh = Math.floor(((last?.t ?? 0) % 86_400) / 3600);
    const mm = Math.floor(((last?.t ?? 0) % 3600) / 60);
    expect([hh, mm]).toEqual([16, 45]);
  });

  it('un hueco de 2 h entre dos velas deja un salto de 7200 s sobre el paso normal', () => {
    const gap = { from: Date.UTC(2024, 2, 2, 10), to: Date.UTC(2024, 2, 2, 12) };
    const data = practiceData({ gaps: [gap] });
    const session = open(data);
    const { delta } = advanceSession(session, data, config, { count: 24, timeframe: '1h' });
    const t = delta.appended['15m'].map((bar) => bar.t);
    const jumps = t.slice(1).map((value, i) => value - (t[i] ?? 0));
    expect(jumps.filter((jump) => jump !== 900)).toEqual([900 + 7200]);
    const t1h = delta.appended['1h'].map((bar) => bar.t);
    expect(t1h.slice(1).map((value, i) => value - (t1h[i] ?? 0)).filter((jump) => jump !== 3600)).toEqual([3600 + 7200]);
  });

  describe('localMidnight', () => {
    const asuncion = 'America/Asuncion';
    const midnight = (iso: string): string => new Date(localMidnight(Date.parse(iso), asuncion)).toISOString();

    it('en verano (UTC−3) es 03:00 UTC del mismo día', () => {
      expect(midnight('2024-01-15T12:00:00Z')).toBe('2024-01-15T03:00:00.000Z');
    });

    it('en invierno (UTC−4) es 04:00 UTC del mismo día', () => {
      expect(midnight('2024-07-15T12:00:00Z')).toBe('2024-07-15T04:00:00.000Z');
    });

    it('un instante a las 02:00 UTC todavía es el día local anterior', () => {
      expect(midnight('2024-01-15T02:00:00Z')).toBe('2024-01-14T03:00:00.000Z');
      expect(midnight('2024-07-15T02:00:00Z')).toBe('2024-07-14T04:00:00.000Z');
    });

    it('en el instante exacto de la medianoche local ya es el día nuevo, y un segundo antes es el anterior', () => {
      expect(midnight('2024-01-15T03:00:00Z')).toBe('2024-01-15T03:00:00.000Z');
      expect(midnight('2024-01-15T02:59:59Z')).toBe('2024-01-14T03:00:00.000Z');
      expect(midnight('2024-07-15T04:00:00Z')).toBe('2024-07-15T04:00:00.000Z');
    });

    it('desde octubre de 2024 Paraguay queda en UTC−3 todo el año', () => {
      expect(midnight('2025-07-15T12:00:00Z')).toBe('2025-07-15T03:00:00.000Z');
      expect(midnight('2025-01-15T12:00:00Z')).toBe('2025-01-15T03:00:00.000Z');
    });

    it('el día en que termina el horario de verano (2024-03-24) usa el desfase de cada tramo', () => {
      // a las 03:30Z ya rige UTC−4 pero la hora local es 23:30 del sábado 23, cuya medianoche fue en UTC−3
      expect(midnight('2024-03-24T03:30:00Z')).toBe('2024-03-23T03:00:00.000Z');
      expect(midnight('2024-03-24T10:00:00Z')).toBe('2024-03-24T04:00:00.000Z');
    });

    it('el día en que empieza el horario de verano (2023-10-01) el día local arranca a la 01:00', () => {
      expect(midnight('2023-10-01T12:00:00Z')).toBe('2023-10-01T04:00:00.000Z');
      expect(midnight('2023-10-01T03:30:00Z')).toBe('2023-09-30T04:00:00.000Z');
    });

    it('con UTC como zona es la medianoche UTC', () => {
      expect(new Date(localMidnight(Date.parse('2024-05-05T17:45:00Z'), 'UTC')).toISOString()).toBe('2024-05-05T00:00:00.000Z');
    });
  });
});

describe('sorteo del inicio', () => {
  const deps = (random: () => number) => ({ random, newId: () => 'sesion-1', now: 123 });

  it('con random 0,5 el inicio es el esperado, alineado a 15m, y la sesión nace abierta en el paso 0', () => {
    const result = createSession(practiceData(), config, deps(() => 0.5));
    expect(result).toEqual({
      ok: true,
      session: {
        id: 'sesion-1',
        symbol: 'BTCUSDT',
        status: 'open',
        startTime: MID_START,
        cursorTime: MID_START,
        anchorTime: MID_ANCHOR,
        repeated: false,
        step: 0,
        createdAt: 123,
        finishedAt: null,
      },
    });
    expect(MID_START % M15).toBe(0);
  });

  it('con random 0 es la primera hora con 1000 velas de 1h detrás, y con casi 1 el último cierre con recorrido', () => {
    const data = practiceData();
    expect(open(data, 0).startTime).toBe(T0 + 1000 * HOUR); // 2024-02-12 16:00 UTC
    expect(open(data, 0.9999999).startTime).toBe(T0 + 80 * DAY); // 90 días de datos menos 10 de recorrido
  });

  it('el inicio queda alineado a 15m en cualquier sorteo', () => {
    const data = practiceData();
    for (let seed = 1; seed <= 60; seed++) {
      const result = createSession(data, config, deps(seededRandom(seed)));
      expect(result.ok && result.session.startTime % M15).toBe(0);
    }
  });

  it('respeta rangeFrom y rangeTo', () => {
    const data = practiceData();
    const from = open(data, 0, practiceConfig({ rangeFrom: '2024-03-01' }));
    expect(from.startTime).toBe(Date.UTC(2024, 2, 1));
    const to = open(data, 0.9999999, practiceConfig({ rangeTo: '2024-03-10' }));
    expect(to.startTime).toBe(Date.UTC(2024, 2, 10));
  });

  it('respeta minRunwayDays: con más recorrido exigido el último inicio posible es más temprano', () => {
    const data = practiceData();
    expect(open(data, 0.9999999, practiceConfig({ minRunwayDays: 30 })).startTime).toBe(Date.UTC(2024, 2, 1));
    expect(open(data, 0.9999999, practiceConfig({ minRunwayDays: 1 })).startTime).toBe(T0 + 89 * DAY);
  });

  it('no sortea nada con un rangeFrom o un rangeTo que dejan el rango vacío', () => {
    const data = practiceData();
    const empty = (cfg: ReturnType<typeof practiceConfig>) => createSession(data, cfg, deps(() => 0.5));
    expect(empty(practiceConfig({ rangeFrom: '2024-03-25' }))).toEqual({ ok: false, code: 'NO_VALID_START' }); // pasado el último con recorrido
    expect(empty(practiceConfig({ rangeTo: '2024-02-01' }))).toEqual({ ok: false, code: 'NO_VALID_START' }); // antes de tener 1000 h de historia
    expect(empty(practiceConfig({ minRunwayDays: 85 }))).toEqual({ ok: false, code: 'NO_VALID_START' });
  });

  it('si el punto sorteado tiene un hueco en la ventana de 1h, vuelve a sortear', () => {
    const data = practiceData({ gaps: [{ from: T0 + 100 * HOUR, to: T0 + 101 * HOUR }] });
    const draws = [0, 0.5];
    const result = createSession(data, config, { random: () => draws.shift() ?? 0.5, newId: () => 'a', now: 1 });
    expect(draws).toEqual([]); // usó los dos sorteos
    expect(result.ok && result.session.startTime).toBe(MID_START);
  });

  it('si el hueco es solo de 15m (la ventana de 200 de la estrategia lo incluye), también vuelve a sortear', () => {
    const gap = { from: T0 + 1000 * HOUR - 5 * HOUR, to: T0 + 1000 * HOUR - 4 * HOUR };
    const data = practiceData({ gaps: [gap], keepHourly: true });
    const draws = [0, 0.5];
    const result = createSession(data, config, { random: () => draws.shift() ?? 0.5, newId: () => 'a', now: 1 });
    expect(draws).toEqual([]);
    expect(result.ok && result.session.startTime).toBe(MID_START);
  });

  it('con huecos en todo el rango da NO_VALID_START tras maxStartAttempts sorteos, ni uno más', () => {
    const data = practiceData({ gaps: [{ from: Date.UTC(2024, 1, 20), to: Date.UTC(2024, 1, 20, 1) }] });
    const cfg = practiceConfig({ rangeFrom: '2024-03-01', rangeTo: '2024-03-02', maxStartAttempts: 5 });
    let calls = 0;
    const result = createSession(data, cfg, { random: () => (calls++ % 7) / 7, newId: () => 'a', now: 1 });
    expect(result).toEqual({ ok: false, code: 'NO_VALID_START' });
    expect(calls).toBe(5);
  });

  it('sin historia suficiente (30 días de datos, no alcanzan 1000 h) da NO_VALID_START', () => {
    const data = practiceData({ days: 30 });
    expect(createSession(data, config, deps(() => 0.5))).toEqual({ ok: false, code: 'NO_VALID_START' });
  });

  it('sin ninguna vela da NO_VALID_START y no revienta', () => {
    const data = practiceData({ days: 0 });
    expect(data.candles15m).toHaveLength(0);
    expect(createSession(data, config, deps(() => 0.5))).toEqual({ ok: false, code: 'NO_VALID_START' });
  });

  it('el id sale de newId y la hora de creación de now (no del mercado)', () => {
    const result = createSession(practiceData(), config, { random: () => 0.5, newId: () => 'otro-id', now: 42 });
    expect(result.ok && [result.session.id, result.session.createdAt]).toEqual(['otro-id', 42]);
  });
});

describe('avance', () => {
  const data = practiceData();
  const t = (iso: string): number => toSessionTime(Date.parse(iso), MID_ANCHOR, EPOCH);

  it('15m con count 1 suma 1 paso y 1 vela de 15m, sin velas de 1h', () => {
    const { session, delta } = advanceSession(open(data), data, config, { count: 1, timeframe: '15m' });
    expect(session.cursorTime).toBe(MID_START + M15);
    expect(session.step).toBe(1);
    expect(delta.step).toBe(1);
    expect(delta.appended['15m'].map((bar) => bar.t)).toEqual([t('2024-03-01T20:00:00Z')]);
    expect(delta.appended['1h']).toEqual([]);
    expect(delta.stop).toBeNull();
  });

  it('la vela entregada es la de los datos, con sus indicadores', () => {
    const { delta } = advanceSession(open(data), data, config, { count: 1, timeframe: '15m' });
    const real = data.candles15m.find((c) => c.openTime === MID_START);
    const bar = delta.appended['15m'][0];
    expect(bar).toMatchObject({ o: real?.open, h: real?.high, l: real?.low, c: real?.close });
    // las claves son las del contrato (más `m`): ningún `openTime` ni `hourly*`
    expect(Object.keys(bar ?? {}).sort()).toEqual(['c', 'h', 'indicators', 'l', 'm', 'o', 't']);
    expect(Object.keys(bar?.indicators ?? {}).sort()).toEqual(['atr', 'emaFast', 'emaSlow', 'rsi']);
  });

  it('1h con count 1 desde una hora en punto avanza 4 pasos y trae su vela de 1h', () => {
    const { session, delta } = advanceSession(open(data), data, config, { count: 1, timeframe: '1h' });
    expect(session.cursorTime).toBe(MID_START + HOUR);
    expect(session.step).toBe(4);
    expect(delta.appended['15m']).toHaveLength(4);
    expect(delta.appended['1h'].map((bar) => bar.t)).toEqual([t('2024-03-01T20:00:00Z')]);
  });

  it('1h con count 1 desde mitad de hora llega al cierre de esa hora (no a una hora entera más)', () => {
    const mid = advanceSession(open(data), data, config, { count: 2, timeframe: '15m' }).session; // 20:30
    const { session, delta } = advanceSession(mid, data, config, { count: 1, timeframe: '1h' });
    expect(session.cursorTime).toBe(MID_START + HOUR);
    expect(session.step).toBe(4);
    expect(delta.step).toBe(4);
    expect(delta.appended['15m'].map((bar) => bar.t)).toEqual([t('2024-03-01T20:30:00Z'), t('2024-03-01T20:45:00Z')]);
    expect(delta.appended['1h'].map((bar) => bar.t)).toEqual([t('2024-03-01T20:00:00Z')]);
  });

  it('1h con count 3 desde mitad de hora termina en el tercer cierre de hora', () => {
    const mid = advanceSession(open(data), data, config, { count: 1, timeframe: '15m' }).session; // 20:15
    const { session, delta } = advanceSession(mid, data, config, { count: 3, timeframe: '1h' });
    expect(session.cursorTime).toBe(MID_START + 3 * HOUR);
    expect(delta.appended['1h']).toHaveLength(3);
    expect(delta.appended['15m']).toHaveLength(11);
  });

  it('el paso se acumula entre avances y no muta la sesión anterior', () => {
    const start = open(data);
    const snapshot = { ...start };
    const a = advanceSession(start, data, config, { count: 5, timeframe: '15m' });
    const b = advanceSession(a.session, data, config, { count: 2, timeframe: '1h' });
    expect(a.session.step).toBe(5);
    expect(b.session.step).toBe(5 + 3 + 4); // de 21:15 a 22:00 son 3 pasos, y 4 más hasta las 23:00
    expect(start).toEqual(snapshot);
  });

  it('un avance y la vista siguiente cuentan lo mismo: vista anterior + avance = vista nueva', () => {
    const wide = practiceConfig({ stateCandleLimit: 100_000 });
    const start = open(data, 0.5, wide);
    const before = sessionView(start, data, wide);
    const { session, delta } = advanceSession(start, data, wide, { count: 37, timeframe: '15m' });
    const after = sessionView(session, data, wide);
    expect(after.candles['15m']).toEqual([...before.candles['15m'], ...delta.appended['15m']]);
    expect(after.candles['1h']).toEqual([...before.candles['1h'], ...delta.appended['1h']]);
  });

  it('al final de los datos recorta el cursor, avisa end_of_data y no pasa del último cierre', () => {
    const last = open(data, 0.9999999); // 2024-03-21 00:00
    const { session, delta } = advanceSession(last, data, config, { count: 100_000, timeframe: '15m' });
    const end = T0 + 90 * DAY;
    expect(session.cursorTime).toBe(end);
    expect(session.step).toBe((10 * DAY) / M15);
    expect(delta.appended['15m']).toHaveLength((10 * DAY) / M15);
    expect(delta.appended['1h']).toHaveLength((10 * DAY) / HOUR);
    expect(delta.stop).toEqual({ reason: 'end_of_data' });
    expect(sessionView(session, data, config).atEnd).toBe(true);
    // con 1h recorta igual
    expect(advanceSession(last, data, config, { count: 100_000, timeframe: '1h' }).session.cursorTime).toBe(end);
  });

  it('llegar justo al final también avisa end_of_data, y llegar un paso antes no', () => {
    const start = open(data, 0.9999999);
    const exact = advanceSession(start, data, config, { count: (10 * DAY) / M15, timeframe: '15m' });
    expect(exact.delta.stop).toEqual({ reason: 'end_of_data' });
    const short = advanceSession(start, data, config, { count: (10 * DAY) / M15 - 1, timeframe: '15m' });
    expect(short.delta.stop).toBeNull();
    expect(sessionView(short.session, data, config).atEnd).toBe(false);
  });

  it('estando ya al final no avanza, no trae velas y sigue avisando end_of_data', () => {
    const atEnd = advanceSession(open(data, 0.9999999), data, config, { count: 100_000, timeframe: '15m' }).session;
    const again = advanceSession(atEnd, data, config, { count: 1, timeframe: '15m' });
    expect(again.session.cursorTime).toBe(atEnd.cursorTime);
    expect(again.session.step).toBe(atEnd.step);
    expect(again.delta).toEqual({ step: atEnd.step, appended: { '15m': [], '1h': [] }, stop: { reason: 'end_of_data' } });
  });

  describe('cruce de un hueco', () => {
    const gap = { from: Date.UTC(2024, 2, 2, 10), to: Date.UTC(2024, 2, 2, 12) };
    const gapped = practiceData({ gaps: [gap] });

    it('un avance entero dentro del hueco mueve el cursor y el paso sin velas nuevas', () => {
      const inside = advanceSession(open(gapped), gapped, config, { count: 14 * 4 + 2, timeframe: '15m' }).session; // 2024-03-02 10:30
      expect(inside.cursorTime).toBe(Date.UTC(2024, 2, 2, 10, 30) + 0 * M15);
      const next = advanceSession(inside, gapped, config, { count: 4, timeframe: '15m' });
      expect(next.session.cursorTime).toBe(Date.UTC(2024, 2, 2, 11, 30));
      expect(next.session.step).toBe(inside.step + 4);
      expect(next.delta.appended).toEqual({ '15m': [], '1h': [] });
      expect(next.delta.stop).toBeNull();
    });

    it('un avance que sale del hueco trae las velas de después y los indicadores de después del hueco son null', () => {
      const wide = practiceConfig({ stateCandleLimit: 100_000 });
      const { session, delta } = advanceSession(open(gapped, 0.5, wide), gapped, wide, { count: 30, timeframe: '1h' });
      expect(session.cursorTime).toBe(MID_START + 30 * HOUR);
      expect(delta.appended['15m']).toHaveLength(120 - 8); // 8 velas de 15m del hueco
      expect(delta.appended['1h']).toHaveLength(30 - 2);
      // una ventana de 1000 velas de 1h que cruza el hueco no tiene lectura
      const afterGap = delta.appended['1h'].at(-1);
      expect(afterGap?.indicators).toEqual({ emaFast: null, emaSlow: null, adx: null });
    });
  });
});

describe('sessionView', () => {
  const data = practiceData();

  it('con 3 días de historia entrega 288 velas de 15m y 72 de 1h, sin truncar', () => {
    const view = sessionView(open(data), data, config);
    expect(view.candles['15m']).toHaveLength(288);
    expect(view.candles['1h']).toHaveLength(72);
    expect(view.truncated).toEqual({ '15m': false, '1h': false });
    expect(view.step).toBe(0);
    expect(view.status).toBe('open');
    expect(view.symbol).toBe('BTCUSDT');
    expect(view.id).toBe('sesion-1');
    expect(view.atEnd).toBe(false);
  });

  it('el historial visible es initialHistoryDays (20 días: 1920 velas de 15m y 480 de 1h)', () => {
    const cfg = practiceConfig({ initialHistoryDays: 20 });
    const view = sessionView(open(data, 0.5, cfg), data, cfg);
    expect(view.candles['15m']).toHaveLength(20 * 96);
    expect(view.candles['1h']).toHaveLength(20 * 24);
    expect(view.reveal).toBeNull();
  });

  it('con stateCandleLimit se queda con las más nuevas y marca truncated solo donde se cortó', () => {
    const cfg = practiceConfig({ stateCandleLimit: 100 });
    const full = sessionView(open(data), data, config);
    const view = sessionView(open(data, 0.5, cfg), data, cfg);
    expect(view.candles['15m']).toHaveLength(100);
    expect(view.candles['1h']).toHaveLength(72);
    expect(view.truncated).toEqual({ '15m': true, '1h': false });
    expect(view.candles['15m']).toEqual(full.candles['15m'].slice(-100));
  });

  it('con exactamente stateCandleLimit velas visibles no está truncado', () => {
    const cfg = practiceConfig({ stateCandleLimit: 288 });
    expect(sessionView(open(data, 0.5, cfg), data, cfg).truncated['15m']).toBe(false);
    const less = practiceConfig({ stateCandleLimit: 287 });
    expect(sessionView(open(data, 0.5, less), data, less).truncated['15m']).toBe(true);
  });

  it('las velas vienen de la más vieja a la más nueva y la última es la que cierra en el cursor', () => {
    const view = sessionView(open(data), data, config);
    const t15 = view.candles['15m'].map((bar) => bar.t);
    expect(t15).toEqual([...t15].sort((a, b) => a - b));
    expect(t15.at(-1)).toBe(toSessionTime(MID_START - M15, MID_ANCHOR, EPOCH));
    expect(view.candles['1h'].at(-1)?.t).toBe(toSessionTime(MID_START - HOUR, MID_ANCHOR, EPOCH));
  });

  it('lleva indicatorSettings con los períodos y niveles de la estrategia', () => {
    expect(sessionView(open(data), data, config).indicatorSettings).toEqual({
      emaFastPeriod: 50,
      emaSlowPeriod: 200,
      adxPeriod: 14,
      adxTrendMin: 25,
      adxRangeMax: 20,
      rsiPeriod: 14,
      rsiLongLevel: 40,
      rsiShortLevel: 60,
      atrPeriod: 14,
    });
  });

  it('las velas del primer cuadro ya tienen todos los indicadores (el sorteo lo garantiza)', () => {
    const view = sessionView(open(data), data, config);
    const first = view.candles['15m'].at(-1);
    expect(Object.values(first?.indicators ?? {}).every((value) => value !== null)).toBe(true);
    expect(Object.values(view.candles['1h'].at(-1)?.indicators ?? {}).every((value) => value !== null)).toBe(true);
  });

  it('mutar los indicadores de una vista no cambia la vista siguiente', () => {
    const own = practiceData(); // datos propios: la corrupción de la memoria no contamina los demás tests
    const first = sessionView(open(own), own, config);
    for (const bar of [...first.candles['15m'], ...first.candles['1h']]) {
      const indicators: Record<string, number | null> = bar.indicators;
      for (const key of Object.keys(indicators)) indicators[key] = -1;
    }
    const next = sessionView(open(own), own, config);
    const corrupted = [...next.candles['15m'], ...next.candles['1h']].filter((bar) => Object.values(bar.indicators).includes(-1)).length;
    expect(corrupted).toBe(0);
  });

  it('la vista de una sesión terminada tiene las mismas velas que la de abierta en el mismo cursor', () => {
    const session = advanceSession(open(data), data, config, { count: 6, timeframe: '15m' }).session;
    const openView = sessionView(session, data, config);
    const finishedView = sessionView(finishSession(session, 9), data, config);
    expect(finishedView.candles).toEqual(openView.candles);
    expect(finishedView.status).toBe('finished');
  });
});

describe('finishSession', () => {
  it('pasa a terminada con la hora real recibida y no toca el resto', () => {
    const data = practiceData();
    const session = advanceSession(open(data), data, config, { count: 3, timeframe: '15m' }).session;
    const finished = finishSession(session, 777);
    expect(finished).toEqual({ ...session, status: 'finished', finishedAt: 777 });
    expect(session.status).toBe('open');
    expect(session.finishedAt).toBeNull();
  });

  it('es idempotente: terminar otra vez devuelve lo mismo, con el finishedAt original', () => {
    const once = finishSession(open(), 100);
    const twice = finishSession(once, 999);
    expect(twice).toEqual(once);
    expect(twice.finishedAt).toBe(100);
  });
});

/** Datos sintéticos de `days` días que empiezan en `startAt` (múltiplo de 1 h) en vez de en `T0`: para cruzar fechas que `T0` no alcanza. */
function dataFrom(startAt: number, days: number): IntradayData {
  const raw = practiceRaw({ days });
  const delta = startAt - T0;
  const shift = (bar: Candle): Candle => ({ ...bar, openTime: bar.openTime + delta, closeTime: bar.closeTime + delta });
  return assembleIntradayData('BTCUSDT', { ...raw, candles15m: raw.candles15m.map(shift), candles1h: raw.candles1h.map(shift), to: raw.to + delta });
}

describe('m: minuto del día en Asunción de la apertura de la vela', () => {
  const zone = 'America/Asuncion';

  it('minuteOfDay da la hora real de Asunción en invierno (UTC−4), en verano (UTC−3) y con UTC−3 fija desde octubre de 2024', () => {
    expect(minuteOfDay(Date.UTC(2022, 6, 15, 12), zone)).toBe(480); // 2022-07-15 08:00
    expect(minuteOfDay(Date.UTC(2023, 0, 15, 12), zone)).toBe(540); // 2023-01-15 09:00
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 12), zone)).toBe(540); // 2025-07-15 09:00: falla si el runtime trae una base IANA vieja
  });

  it('la vela de las 23:45 locales es 1425 y la siguiente es 0', () => {
    // Asunción en UTC−3: 23:45 locales son las 02:45 UTC del día siguiente
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 2, 45), zone)).toBe(1425);
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 3, 0), zone)).toBe(0);
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 3, 15), zone)).toBe(15);
  });

  it('no depende de los segundos ni de los milisegundos, y vale 0 a 1439 en los extremos del día', () => {
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 12, 7, 59, 999), zone)).toBe(547);
    expect(minuteOfDay(Date.UTC(2025, 6, 15, 2, 59, 59, 999), zone)).toBe(1439);
  });

  it('con UTC como zona es la hora UTC', () => {
    expect(minuteOfDay(Date.UTC(2024, 4, 5, 17, 45), 'UTC')).toBe(17 * 60 + 45);
  });

  it('con memo y sin memo da lo mismo en cada cuarto de hora de más de dos años que cruzan varios cambios de horario', () => {
    const wall = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' });
    const reference = (instant: number): number => {
      const parts = wall.formatToParts(new Date(instant));
      const part = (type: 'hour' | 'minute'): number => Number(parts.find((p) => p.type === type)?.value);
      return part('hour') * 60 + part('minute');
    };
    let checked = 0;
    // hacia adelante, de 2022-06-01 a 2025-01-15 (cruza 2022-10, 2023-03, 2023-10, 2024-03 y el fin del horario de verano)
    for (let instant = Date.UTC(2022, 5, 1); instant < Date.UTC(2025, 0, 15); instant += M15) {
      const expected = reference(instant);
      expect(minuteOfDay(instant, zone), `desde frío ${new Date(instant).toISOString()}`).toBe(expected);
      checked++;
    }
    // hacia atrás, en otro orden y con el memo ya lleno
    for (let instant = Date.UTC(2023, 0, 1); instant > Date.UTC(2021, 11, 1); instant -= M15) {
      expect(minuteOfDay(instant, zone), `hacia atrás ${new Date(instant).toISOString()}`).toBe(reference(instant));
      checked++;
    }
    expect(checked).toBeGreaterThan(100_000);
  });

  it('las velas de la vista traen m: múltiplo de 15 en 15m, múltiplo de 60 en 1h, y en el día del ancla, sin cambio de horario, m × 60 = t mod 86400', () => {
    const data = practiceData();
    const view = sessionView(open(data), data, config);
    expect(view.candles['15m'].length).toBeGreaterThan(0);
    for (const bar of view.candles['15m']) {
      expect(bar.m % 15).toBe(0);
      expect(bar.m * 60).toBe(((bar.t % 86_400) + 86_400) % 86_400);
    }
    for (const bar of view.candles['1h']) {
      expect(bar.m % 60).toBe(0);
      expect(bar.m * 60).toBe(((bar.t % 86_400) + 86_400) % 86_400);
    }
    expect(view.candles['15m'].at(-1)?.m).toBe(16 * 60 + 45); // la última abrió a las 19:45 UTC = 16:45 locales
  });

  it('la vela que abre a las 23:45 locales trae m 1425 y la siguiente 0, mientras t sigue con 900 s de distancia', () => {
    const data = practiceData();
    const session = open(data);
    const { delta } = advanceSession(session, data, config, { count: 32, timeframe: '15m' }); // de las 20:00 UTC a las 04:00 UTC
    const last = delta.appended['15m'].find((bar) => bar.t === EPOCH + 86_400 - 900);
    const next = delta.appended['15m'].find((bar) => bar.t === EPOCH + 86_400);
    expect(last?.m).toBe(1425); // 2024-03-02 02:45 UTC
    expect(next?.m).toBe(0); // 2024-03-02 03:00 UTC, medianoche de Asunción
    expect(delta.appended['1h'].find((bar) => bar.t === EPOCH + 86_400)?.m).toBe(0);
  });

  describe('al cruzar un cambio de horario', () => {
    const at = (bars: readonly { t: number; m: number }[], session: Pick<PracticeSession, 'anchorTime'>, iso: string): number | undefined =>
      bars.find((bar) => bar.t === toSessionTime(Date.parse(iso), session.anchorTime, EPOCH))?.m;

    it('el 2023-10-01 entra el verano: m salta una hora hacia adelante y t sigue con distancias reales', () => {
      const data = dataFrom(Date.UTC(2023, 7, 1), 130);
      const cfg = practiceConfig({ rangeFrom: '2023-09-29', rangeTo: '2023-09-29' });
      const session = open(data, 0.5, cfg);
      expect(session.startTime).toBe(Date.UTC(2023, 8, 29));
      expect(session.anchorTime).toBe(Date.UTC(2023, 8, 28, 4)); // el inicio (00:00 UTC) es el 28 a las 20:00 locales: ancla = medianoche local del 28, en UTC−4
      const { delta } = advanceSession(session, data, cfg, { count: 288, timeframe: '15m' }); // tres días
      const bars = delta.appended['15m'];
      expect(at(bars, session, '2023-10-01T03:00:00Z')).toBe(1380); // 23:00 del 30 de septiembre, UTC−4
      expect(at(bars, session, '2023-10-01T03:45:00Z')).toBe(1425); // 23:45
      expect(at(bars, session, '2023-10-01T04:00:00Z')).toBe(60); // 01:00 del 1 de octubre, ya en UTC−3
      expect(at(bars, session, '2023-10-01T04:15:00Z')).toBe(75);
      const before = bars.find((bar) => bar.m === 1425 && bar.t === toSessionTime(Date.UTC(2023, 9, 1, 3, 45), session.anchorTime, EPOCH));
      const after = bars.find((bar) => bar.m === 60 && bar.t === toSessionTime(Date.UTC(2023, 9, 1, 4), session.anchorTime, EPOCH));
      expect((after?.t ?? 0) - (before?.t ?? 0)).toBe(900);
      expect(at(delta.appended['1h'], session, '2023-10-01T03:00:00Z')).toBe(1380);
      expect(at(delta.appended['1h'], session, '2023-10-01T04:00:00Z')).toBe(60);
    });

    it('el 2024-03-24 sale el verano: m retrocede una hora y t sigue con distancias reales', () => {
      const data = practiceData();
      const cfg = practiceConfig({ rangeFrom: '2024-03-21', rangeTo: '2024-03-21' });
      const session = open(data, 0.5, cfg);
      expect(session.startTime).toBe(Date.UTC(2024, 2, 21));
      expect(session.anchorTime).toBe(Date.UTC(2024, 2, 20, 3)); // medianoche local del 20 (el inicio es el 20 a las 21:00 locales), todavía UTC−3
      const { delta } = advanceSession(session, data, cfg, { count: 480, timeframe: '15m' }); // cinco días
      const bars = delta.appended['15m'];
      expect(at(bars, session, '2024-03-24T02:30:00Z')).toBe(1410); // 23:30 del sábado 23, UTC−3
      expect(at(bars, session, '2024-03-24T02:45:00Z')).toBe(1425); // 23:45
      expect(at(bars, session, '2024-03-24T03:00:00Z')).toBe(1380); // otra vez 23:00, ya en UTC−4
      expect(at(bars, session, '2024-03-24T03:15:00Z')).toBe(1395);
      expect(at(bars, session, '2024-03-24T04:00:00Z')).toBe(0); // medianoche local del domingo 24
      // cuatro días justos después del ancla (2024-03-20 03:00 UTC): t no sabe del cambio de horario y marca 00:00 mientras m marca 23:00
      expect(bars.find((bar) => bar.t === EPOCH + 4 * 86_400)?.m).toBe(1380);
      expect(at(delta.appended['1h'], session, '2024-03-24T02:00:00Z')).toBe(1380); // 23:00 en UTC−3 (la hora se repite: la de las 03:00 UTC también es 23:00)
      expect(at(delta.appended['1h'], session, '2024-03-24T03:00:00Z')).toBe(1380);
      expect(at(delta.appended['1h'], session, '2024-03-24T04:00:00Z')).toBe(0);
    });
  });
});

describe('startBarT', () => {
  const data = practiceData();
  const BAR0_T = EPOCH + 16 * 3600 + 45 * 60; // la vela 0 abre a las 19:45 UTC = 16:45 de Asunción

  it('es el t de la vela de 15m que cierra en el inicio, y la última vela del primer cuadro', () => {
    const view = sessionView(open(data), data, config);
    expect(view.startBarT).toBe(BAR0_T);
    expect(view.candles['15m'].at(-1)?.t).toBe(view.startBarT);
  });

  it('no cambia al avanzar, y (t − startBarT) ÷ 900 es 0 en la vela 0 y 37 después de 37 pasos de 15m', () => {
    const start = open(data);
    const first = sessionView(start, data, config);
    const { session } = advanceSession(start, data, config, { count: 37, timeframe: '15m' });
    const later = sessionView(session, data, config);
    expect(later.startBarT).toBe(first.startBarT);
    const last = later.candles['15m'].at(-1);
    expect(((last?.t ?? 0) - later.startBarT) / 900).toBe(37); // la vela 0 cierra en el inicio; con 37 pasos la última es la 37
    expect(((first.candles['15m'].at(-1)?.t ?? 0) - first.startBarT) / 900).toBe(0);
  });

  it('sigue igual cuando la vela 0 ya quedó fuera de las stateCandleLimit velas mandadas', () => {
    const cfg = practiceConfig({ stateCandleLimit: 10 });
    const start = open(data, 0.5, cfg);
    const first = sessionView(start, data, cfg);
    const { session } = advanceSession(start, data, cfg, { count: 40, timeframe: '15m' });
    const later = sessionView(session, data, cfg);
    expect(later.candles['15m']).toHaveLength(10);
    expect(later.truncated['15m']).toBe(true);
    expect(later.candles['15m'].every((bar) => bar.t > later.startBarT)).toBe(true); // la vela 0 no está entre las mandadas
    expect(later.startBarT).toBe(first.startBarT);
    expect(later.startBarT).toBe(BAR0_T);
  });

  it('con un hueco justo en la vela 0 no cambia el valor (sale del tiempo, no de las velas que existan)', () => {
    // el inicio sorteado es válido, así que el hueco va después: el valor se calcula igual
    const view = sessionView(open(data, 0.9999999), data, config);
    expect(view.startBarT).toBe(toSessionTime(T0 + 80 * DAY - M15, localMidnight(T0 + 80 * DAY, 'America/Asuncion'), EPOCH));
  });
});

describe('claves de la vista y del avance (contrato)', () => {
  const data = practiceData();

  it('las velas de 15m traen exactamente rsi, atr, emaFast y emaSlow, y las de 1h exactamente emaFast, emaSlow y adx', () => {
    const session = open(data);
    const view = sessionView(session, data, config);
    const { delta } = advanceSession(session, data, config, { count: 8, timeframe: '15m' });
    for (const bar of [...view.candles['15m'], ...delta.appended['15m']]) {
      expect(Object.keys(bar.indicators).sort()).toEqual(['atr', 'emaFast', 'emaSlow', 'rsi']);
      expect(Object.keys(bar).sort()).toEqual(['c', 'h', 'indicators', 'l', 'm', 'o', 't']);
    }
    for (const bar of [...view.candles['1h'], ...delta.appended['1h']]) {
      expect(Object.keys(bar.indicators).sort()).toEqual(['adx', 'emaFast', 'emaSlow']);
      expect(Object.keys(bar).sort()).toEqual(['c', 'h', 'indicators', 'l', 'm', 'o', 't']);
    }
    expect(view.candles['1h'].length).toBeGreaterThan(0);
    expect(delta.appended['1h'].length).toBeGreaterThan(0);
  });

  it('ninguna vela trae hourlyEmaFast, hourlyEmaSlow ni hourlyAdx', () => {
    const view = sessionView(open(data), data, config);
    const text = JSON.stringify(view);
    for (const name of ['hourlyEmaFast', 'hourlyEmaSlow', 'hourlyAdx']) expect(text).not.toContain(name);
  });

  it('la vista tiene exactamente las claves del contrato', () => {
    const view = sessionView(open(data), data, config);
    expect(Object.keys(view).sort()).toEqual(
      ['atEnd', 'candles', 'id', 'indicatorSettings', 'repeated', 'reveal', 'seq', 'startBarT', 'status', 'step', 'symbol', 'truncated'].sort(),
    );
    expect(view.seq).toBe(1);
    expect(view.repeated).toBe(false);
  });
});

describe('sorteo sin repetir tramos (seen)', () => {
  const data = practiceData();
  const LOWER = T0 + 1000 * HOUR; // primer cierre sorteable: hay 1000 velas de 1h detrás
  const UPPER = T0 + 80 * DAY; // último: 90 días de datos menos 10 de recorrido
  const draw = (random: number, seen?: readonly SeenSpan[], cfg = config) =>
    createSession(data, cfg, { random: () => random, newId: () => 'x', now: 1 }, seen);
  const startOf = (result: ReturnType<typeof draw>): number => (result.ok ? result.session.startTime : -1);
  /** `[T − 3 días, T + 10 días]` contra `[from, to]`: se cruzan si se tocan aunque sea en un borde. */
  const crosses = (start: number, span: SeenSpan): boolean => start - 3 * DAY <= span.to && start + 10 * DAY >= span.from;

  it('sin seen (o con una lista vacía) la sesión sale con repeated false y el mismo inicio de siempre', () => {
    for (const result of [draw(0.5), draw(0.5, [])]) {
      expect(result.ok && result.session.repeated).toBe(false);
      expect(startOf(result)).toBe(MID_START);
    }
  });

  describe('con casi todo el rango visto', () => {
    // visto: 55 a 65 días desde T0 → inicios prohibidos de 45 a 68 días. Libres: [LOWER, 45d − 15m] (320 cierres) y [68d + 15m, 80d] (1152 cierres).
    const seen: SeenSpan[] = [{ from: T0 + 55 * DAY, to: T0 + 65 * DAY }];

    it('con random 0 cae en el primer cierre libre y con 0,999… en el último', () => {
      const low = draw(0, seen);
      const high = draw(0.9999999, seen);
      expect([startOf(low), startOf(high)]).toEqual([LOWER, UPPER]);
      expect(low.ok && low.session.repeated).toBe(false);
      expect(high.ok && high.session.repeated).toBe(false);
    });

    it('el sorteo es uniforme entre los cierres libres: el último del primer tramo y el primero del segundo', () => {
      // 320 + 1152 = 1472 cierres libres; el índice 319 es el último del primer tramo y el 320 el primero del segundo
      expect(startOf(draw(319.5 / 1472, seen))).toBe(T0 + 45 * DAY - M15);
      expect(startOf(draw(320.5 / 1472, seen))).toBe(T0 + 68 * DAY + M15);
    });

    it('en 200 sorteos con semilla nunca cae en lo prohibido ni sale repeated', () => {
      for (let seed = 1; seed <= 200; seed++) {
        const result = createSession(data, config, { random: seededRandom(seed), newId: () => 'x', now: 1 }, seen);
        expect(result.ok).toBe(true);
        const start = startOf(result);
        expect(start < T0 + 45 * DAY || start > T0 + 68 * DAY, `semilla ${seed}`).toBe(true);
        expect(crosses(start, seen[0] as SeenSpan)).toBe(false);
        expect(result.ok && result.session.repeated).toBe(false);
      }
    });
  });

  it('varios tramos vistos, desordenados y superpuestos, se unen: el primer libre queda después del último', () => {
    // prohibidos: [50d − 10d, 62d + 3d] ∪ [60d − 10d, 66d + 3d] = [40d, 69d] (y desde el principio del rango)
    const seen: SeenSpan[] = [
      { from: T0 + 60 * DAY, to: T0 + 66 * DAY },
      { from: T0 + 50 * DAY, to: T0 + 62 * DAY },
    ];
    expect(startOf(draw(0, seen))).toBe(T0 + 69 * DAY + M15);
    for (let seed = 1; seed <= 100; seed++) {
      const start = startOf(createSession(data, config, { random: seededRandom(seed), newId: () => 'x', now: 1 }, seen));
      expect(start, `semilla ${seed}`).toBeGreaterThan(T0 + 69 * DAY);
    }
  });

  it('un tramo visto fuera de los datos no cambia nada', () => {
    const result = draw(0.5, [{ from: T0 - 100 * DAY, to: T0 - 50 * DAY }]);
    expect(startOf(result)).toBe(MID_START);
    expect(result.ok && result.session.repeated).toBe(false);
  });

  describe('un borde que apenas se toca cuenta como cruce', () => {
    // un solo cierre sorteable: 2024-02-20 00:00 UTC; su tramo inicial es [T − 3 días, T + 10 días]
    const cfg = practiceConfig({ rangeFrom: '2024-02-20', rangeTo: '2024-02-20' });
    const T = Date.UTC(2024, 1, 20);

    it('el cierre del tramo visto justo en T − 3 días: cruza, sale repetida', () => {
      const result = draw(0.5, [{ from: T - 5 * DAY, to: T - 3 * DAY }], cfg);
      expect(startOf(result)).toBe(T);
      expect(result.ok && result.session.repeated).toBe(true);
    });

    it('un cuarto de hora antes de ese borde ya no cruza: sale sin repetir', () => {
      const result = draw(0.5, [{ from: T - 5 * DAY, to: T - 3 * DAY - M15 }], cfg);
      expect(startOf(result)).toBe(T);
      expect(result.ok && result.session.repeated).toBe(false);
    });

    it('el comienzo del tramo visto justo en T + 10 días: cruza, sale repetida', () => {
      const result = draw(0.5, [{ from: T + 10 * DAY, to: T + 11 * DAY }], cfg);
      expect(startOf(result)).toBe(T);
      expect(result.ok && result.session.repeated).toBe(true);
    });

    it('un cuarto de hora después de ese borde ya no cruza: sale sin repetir', () => {
      const result = draw(0.5, [{ from: T + 10 * DAY + M15, to: T + 11 * DAY }], cfg);
      expect(startOf(result)).toBe(T);
      expect(result.ok && result.session.repeated).toBe(false);
    });
  });

  describe('sin nada libre', () => {
    const everything: SeenSpan[] = [{ from: T0, to: T0 + 90 * DAY }];

    it('sortea entre todos los cierres y marca la sesión como repeated: true', () => {
      const result = draw(0.5, everything);
      expect(startOf(result)).toBe(MID_START);
      expect(result.ok && result.session.repeated).toBe(true);
    });

    it('con random 0 y 0,999… cae en los extremos de todo el rango, no solo de lo libre', () => {
      expect([startOf(draw(0, everything)), startOf(draw(0.9999999, everything))]).toEqual([LOWER, UPPER]);
    });

    it('el resto de la sesión es igual a una no repetida', () => {
      expect(draw(0.5, everything)).toEqual({
        ok: true,
        session: {
          id: 'x',
          symbol: 'BTCUSDT',
          status: 'open',
          repeated: true,
          startTime: MID_START,
          cursorTime: MID_START,
          anchorTime: MID_ANCHOR,
          step: 0,
          createdAt: 1,
          finishedAt: null,
        },
      });
    });
  });

  it('sin ningún punto válido da NO_VALID_START, con o sin tramos vistos, y sortea a lo sumo maxStartAttempts por intento', () => {
    const gapped = practiceData({ gaps: [{ from: Date.UTC(2024, 1, 20), to: Date.UTC(2024, 1, 20, 1) }] });
    const cfg = practiceConfig({ rangeFrom: '2024-03-01', rangeTo: '2024-03-02', maxStartAttempts: 5 });
    for (const seen of [[], [{ from: T0, to: T0 + DAY }], [{ from: T0, to: T0 + 90 * DAY }]] as SeenSpan[][]) {
      let calls = 0;
      const result = createSession(gapped, cfg, { random: () => (calls++ % 7) / 7, newId: () => 'a', now: 1 }, seen);
      expect(result, JSON.stringify(seen)).toEqual({ ok: false, code: 'NO_VALID_START' });
      expect(calls).toBeGreaterThanOrEqual(5);
      expect(calls).toBeLessThanOrEqual(10); // 5 en lo libre y 5 más entre todos, ni uno más
    }
  });

  it('con datos que no alcanzan para sortear sigue dando NO_VALID_START aunque haya tramos vistos', () => {
    const short = practiceData({ days: 30 });
    const seen = [{ from: T0, to: T0 + DAY }];
    expect(createSession(short, config, { random: () => 0.5, newId: () => 'a', now: 1 }, seen)).toEqual({ ok: false, code: 'NO_VALID_START' });
    expect(createSession(practiceData({ days: 0 }), config, { random: () => 0.5, newId: () => 'a', now: 1 }, seen)).toEqual({
      ok: false,
      code: 'NO_VALID_START',
    });
  });

  it('en 40 corridas de varias sesiones seguidas, repeated es true justo cuando el inicio cruza algún tramo ya visto', () => {
    let repeatedCount = 0;
    let freshCount = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const random = seededRandom(seed);
      const seen: SeenSpan[] = [];
      for (let n = 0; n < 8; n++) {
        const result = createSession(data, config, { random, newId: () => `s${seed}-${n}`, now: n }, seen);
        if (!result.ok) throw new Error(`la corrida ${seed} no dio inicio`);
        const { startTime, repeated } = result.session;
        expect(repeated, `corrida ${seed}, sesión ${n}`).toBe(seen.some((span) => crosses(startTime, span)));
        if (repeated) repeatedCount++;
        else freshCount++;
        seen.push({ from: startTime - 3 * DAY, to: startTime }); // sin avanzar: el cursor queda en el inicio
      }
    }
    // el rango tiene unos 38 días de inicios y cada sesión tapa 13: las primeras salen libres y las últimas repetidas
    expect(freshCount).toBeGreaterThan(40);
    expect(repeatedCount).toBeGreaterThan(40);
  });
});

describe('discardSession', () => {
  it('pasa a descartada con la hora real recibida y no toca el resto ni muta la anterior', () => {
    const data = practiceData();
    const session = advanceSession(open(data), data, config, { count: 3, timeframe: '15m' }).session;
    const discarded = discardSession(session, 555);
    expect(discarded).toEqual({ ...session, status: 'discarded', finishedAt: 555 });
    expect(session.status).toBe('open');
    expect(session.finishedAt).toBeNull();
  });

  it('es idempotente: descartar otra vez devuelve lo mismo, con el finishedAt original', () => {
    const once = discardSession(open(), 100);
    const twice = discardSession(once, 999);
    expect(twice).toEqual(once);
    expect(twice.finishedAt).toBe(100);
  });

  it('la vista de una descartada trae status discarded, reveal null y las mismas velas que la abierta', () => {
    const data = practiceData();
    const session = advanceSession(open(data), data, config, { count: 6, timeframe: '15m' }).session;
    const view = sessionView(discardSession(session, 9), data, config);
    expect(view.status).toBe('discarded');
    expect(view.reveal).toBeNull();
    expect(view.candles).toEqual(sessionView(session, data, config).candles);
    expect(dateLeaks(view)).toEqual([]);
  });
});

// Para que `SessionDelta` y `SessionView` se usen como tipos del contrato (el compilador falla si cambia su forma).
export type _Contract = { delta: SessionDelta; view: SessionView };

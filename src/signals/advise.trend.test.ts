// Prueba la rama `strategy: 'trend'` de `advise` (TB-43, parte 5): tendencia de 1h con retroceso del RSI sobre velas de 15m.
// Cada salida (none, strategy_rejected, risk_rejected, signal), el riesgo propio (-3% diario, 3 pérdidas seguidas, una operación abierta),
// la hora inválida y que no mute la entrada. Las velas salen de una fórmula: serrucho de ±240 USDT, caída de 9 velas y un rebote final.
import { describe, expect, it } from 'vitest';
import { defaultTrendPullbackConfig, trendRiskConfig, type TrendPullbackConfig } from '../config/trend-pullback.js';
import type { SymbolFilters } from '../exchange/types.js';
import type { HourlyTrendReading } from '../regime/hourly.js';
import type { RiskState } from '../risk/rules.js';
import { advise, type TrendAdviseInput } from './advise.js';

const HOUR_MS = 3_600_000;
const BAR_MS = 900_000;
const START = Date.UTC(2024, 0, 10, 0, 0, 0);
const COUNT = 200;
/** Cierre de la vela 200 de 15m: 2024-01-12T02:00:00Z (hora alineada a la hora de 1h). */
const NOW = START + COUNT * BAR_MS;
const BASE = 50_000;
/** Escala del serrucho (±240), de la caída (320 por vela) y del rebote (960): el stop de 2 ATR queda cerca de 1,2% del precio. */
const SWING = 240;
const FALL = 320;
const LAST_CLOSE = BASE - 9 * FALL + 960;

const btcFilters: SymbolFilters = {
  symbol: 'BTCUSDT',
  tickSize: 0.1,
  tickDecimals: 1,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 5,
};

type Bar = TrendAdviseInput['candles15m'][number];

/** Cierres: serrucho 190 velas, caída de 320 por vela durante 9 y un rebote que lleva el RSI de ~30 a ~41 (cruza el 40 hacia arriba). */
function closesLong(): number[] {
  const closes: number[] = [];
  for (let i = 0; i < 190; i++) closes.push(BASE + (i % 2 === 0 ? SWING : -SWING));
  for (let i = 1; i <= 9; i++) closes.push(BASE - FALL * i);
  closes.push(LAST_CLOSE);
  return closes;
}

function toBars(closes: readonly number[]): Bar[] {
  let previous = closes[0] ?? BASE;
  return closes.map((close, i) => {
    const open = previous;
    previous = close;
    return {
      symbol: 'BTCUSDT',
      interval: '15m',
      openTime: START + i * BAR_MS,
      closeTime: START + (i + 1) * BAR_MS - 1,
      open,
      high: Math.max(open, close) + 5,
      low: Math.min(open, close) - 5,
      close,
      volume: 10,
      quoteVolume: 500_000,
      trades: 100,
    };
  });
}

/** Espejo de las velas respecto de BASE: el RSI se refleja (cruza el 60 hacia abajo). */
function closesShort(): number[] {
  return closesLong().map((c) => 2 * BASE - c);
}

function hourly(over: Partial<HourlyTrendReading> = {}): HourlyTrendReading {
  return { closedAt: NOW, close: BASE, adx: 30, emaFast: BASE + 100, emaSlow: BASE - 100, regime: 'tendencia', direction: 'alcista', ...over };
}

const okRisk: RiskState = { openBots: 0, closedResults: [], stageStartCapital: 100, currentCapital: 100, dayStartCapital: 100, paused: false, now: NOW };

function input(over: Partial<TrendAdviseInput> = {}): TrendAdviseInput {
  return {
    strategy: 'trend',
    candles15m: toBars(closesLong()),
    hourly: hourly(),
    fundingRate: 0.0001,
    filters: btcFilters,
    capital: 100,
    riskState: okRisk,
    configs: { trend: defaultTrendPullbackConfig, risk: trendRiskConfig },
    ...over,
  };
}

function withConfig(trend: Partial<TrendPullbackConfig>): TrendAdviseInput['configs'] {
  return { trend: { ...defaultTrendPullbackConfig, ...trend }, risk: trendRiskConfig };
}

/** Una pérdida cerrada hoy (día UTC de NOW) a las 00:`minute`. */
function loss(minute: number, netPnlUsdt: number): RiskState['closedResults'][number] {
  return { closedAt: Date.UTC(2024, 0, 12, 0, minute), outcome: 'loss', netPnlUsdt };
}

describe('advise con la tendencia de 1h: señal aprobada', () => {
  it('un largo alcista con cruce del RSI sale como señal con plan de tendencia y resumen de operación directa', () => {
    const result = advise(input());
    expect(result.kind).toBe('signal');
    if (result.kind !== 'signal') return;
    expect(result.plan.kind).toBe('trend');
    expect(result.plan.side).toBe('long');
    expect(result.plan.symbol).toBe('BTCUSDT');
    expect(result.plan.decidedAt).toBe(NOW);
    expect(result.summary.strategy).toBe('single');
    expect(result.summary.regime).toBe('tendencia_alcista');
    expect(result.summary.regime).not.toBe('dudoso');
    expect(result.summary.capital).toBe(100);
    expect(result.summary.fundingRate).toBe(0.0001);
    expect(result.summary.hasStop).toBe(true);
  });

  it('el plan largo tiene el stop debajo del cierre, el objetivo a 2R y la entrada a mercado con la referencia en el último cierre', () => {
    const result = advise(input());
    if (result.kind !== 'signal') throw new Error(`se esperaba signal y salió ${result.kind}`);
    const lastClose = LAST_CLOSE;
    expect(result.plan.entry).toEqual({ type: 'market', referencePrice: lastClose });
    expect(result.plan.stopPrice).toBeLessThan(lastClose);
    expect(result.plan.takeProfitPrice).toBeGreaterThan(lastClose);
    expect(result.plan.rewardRisk).toBeGreaterThanOrEqual(2);
    expect(result.plan.leverage).toBeLessThanOrEqual(5);
    expect(result.summary.maxLossUsdt).toBeLessThanOrEqual(100 * 0.05);
  });

  it('un corto bajista con el cruce del RSI hacia abajo sale como señal con régimen tendencia_bajista', () => {
    const result = advise(input({ candles15m: toBars(closesShort()), hourly: hourly({ direction: 'bajista', emaFast: BASE - 100, emaSlow: BASE + 100 }) }));
    if (result.kind !== 'signal') throw new Error(`se esperaba signal y salió ${result.kind}`);
    expect(result.plan.kind).toBe('trend');
    expect(result.plan.side).toBe('short');
    expect(result.plan.stopPrice).toBeGreaterThan(result.plan.entry.referencePrice);
    expect(result.plan.takeProfitPrice).toBeLessThan(result.plan.entry.referencePrice);
    expect(result.summary.regime).toBe('tendencia_bajista');
  });

  it('usa la hora de riskState.now como decidedAt y acepta la lectura de 1h hasta antes de que cierre la hora siguiente', () => {
    const result = advise(input({ hourly: hourly({ closedAt: NOW - HOUR_MS + BAR_MS }) }));
    expect(result.kind).toBe('signal');
  });

  it('acepta riskState.now como Date', () => {
    const result = advise(input({ riskState: { ...okRisk, now: new Date(NOW) } }));
    expect(result.kind).toBe('signal');
  });

  it('con la variante de stop por swing y un pivote del lado equivocado rechaza con trend:swing_wrong_side', () => {
    // Una mecha larga en la vela 150 (50 velas atrás) es el último mínimo de swing confirmado: queda muy por encima del cierre final.
    const bars = toBars(closesLong());
    const spike = bars[150];
    if (spike === undefined) throw new Error('sin vela 150');
    bars[150] = { ...spike, low: spike.low - 50 };
    const result = advise(input({ candles15m: bars, configs: withConfig({ stopMode: 'swing' }) }));
    expect(result.kind).toBe('strategy_rejected');
    if (result.kind !== 'strategy_rejected') return;
    expect(result.code).toBe('trend:swing_wrong_side');
    expect(result.reason.length).toBeGreaterThan(0);
  });

  it('no muta la entrada y es determinista', () => {
    const data = input();
    const before = JSON.stringify(data);
    const first = advise(data);
    const second = advise(data);
    expect(JSON.stringify(data)).toBe(before);
    expect(second).toEqual(first);
  });
});

describe('advise con la tendencia de 1h: none (no es una señal)', () => {
  it('con régimen de 1h de grid devuelve none regime_not_trending', () => {
    expect(advise(input({ hourly: hourly({ regime: 'grid' }) }))).toEqual({ kind: 'none', code: 'regime_not_trending' });
  });

  it('con régimen de 1h ninguno devuelve none regime_not_trending', () => {
    expect(advise(input({ hourly: hourly({ regime: 'ninguno' }) }))).toEqual({ kind: 'none', code: 'regime_not_trending' });
  });

  it('con tendencia sin dirección devuelve none trend_not_aligned', () => {
    expect(advise(input({ hourly: hourly({ direction: 'ninguna' }) }))).toEqual({ kind: 'none', code: 'trend_not_aligned' });
  });

  it('con dirección bajista y un cruce del RSI hacia arriba devuelve none no_rsi_cross', () => {
    expect(advise(input({ hourly: hourly({ direction: 'bajista' }) }))).toEqual({ kind: 'none', code: 'no_rsi_cross' });
  });

  it('con velas planas (RSI sin cruce) devuelve none no_rsi_cross', () => {
    const flat = Array.from({ length: COUNT }, (_, i) => BASE + (i % 2 === 0 ? SWING : -SWING));
    expect(advise(input({ candles15m: toBars(flat) }))).toEqual({ kind: 'none', code: 'no_rsi_cross' });
  });

  it('con menos velas de las que pide la ventana devuelve none insufficient_candles', () => {
    expect(advise(input({ candles15m: toBars(closesLong()).slice(-50) }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });

  it('sin ninguna vela devuelve none insufficient_candles, no un error', () => {
    expect(advise(input({ candles15m: [] }))).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });

  it('con más velas que la ventana usa solo las últimas y da lo mismo', () => {
    const longer = [...toBars(Array.from({ length: 40 }, () => BASE)).map((b, i) => ({ ...b, openTime: START - (40 - i) * BAR_MS })), ...toBars(closesLong())];
    const base = advise(input());
    const extended = advise(input({ candles15m: longer }));
    expect(extended).toEqual(base);
  });
});

describe('advise con la tendencia de 1h: strategy_rejected', () => {
  it('con un capital que no alcanza el notional mínimo rechaza con trend:min_notional', () => {
    const result = advise(input({ filters: { ...btcFilters, minNotional: 100_000 } }));
    expect(result.kind).toBe('strategy_rejected');
    if (result.kind !== 'strategy_rejected') return;
    expect(result.code).toBe('trend:min_notional');
    expect(result.reason.length).toBeGreaterThan(0);
  });

  it('con una lectura de 1h futura (posterior a T) rechaza con trend:stale_hourly', () => {
    const result = advise(input({ hourly: hourly({ closedAt: NOW + HOUR_MS }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'trend:stale_hourly' });
  });

  it('con una lectura de 1h vieja (una hora o más antes) rechaza con trend:stale_hourly', () => {
    const result = advise(input({ hourly: hourly({ closedAt: NOW - HOUR_MS }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'trend:stale_hourly' });
  });

  it('con velas que no cierran en T rechaza con trend:invalid_candles', () => {
    const result = advise(input({ riskState: { ...okRisk, now: NOW + BAR_MS } }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'trend:invalid_candles' });
  });

  it('con un hueco en las velas rechaza con trend:invalid_candles', () => {
    const bars = toBars(closesLong());
    bars.splice(100, 1);
    const result = advise(input({ candles15m: [...toBars(Array.from({ length: 1 }, () => BASE)).map((b) => ({ ...b, openTime: START - BAR_MS })), ...bars] }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'trend:invalid_candles' });
  });

  it('con rewardRiskTarget menor que el mínimo de riesgo rechaza con trend:invalid_config', () => {
    const result = advise(input({ configs: withConfig({ rewardRiskTarget: 1.5 }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'trend:invalid_config' });
  });
});

describe('advise con la tendencia de 1h: risk_rejected', () => {
  it('rechaza con risk:daily_losses cuando la pérdida neta del día llega al -3% del capital del inicio del día', () => {
    const riskState = { ...okRisk, closedResults: [loss(10, -3)] };
    const result = advise(input({ riskState }));
    expect(result.kind).toBe('risk_rejected');
    if (result.kind !== 'risk_rejected') return;
    expect(result.code).toBe('risk:daily_losses');
    expect(result).not.toHaveProperty('pause');
  });

  it('rechaza con risk:daily_losses cuando varias pérdidas suman más del 3%', () => {
    const riskState = { ...okRisk, closedResults: [loss(10, -2), { closedAt: Date.UTC(2024, 0, 12, 1, 0), outcome: 'win' as const, netPnlUsdt: 0.5 }, loss(30, -2)] };
    expect(advise(input({ riskState }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:daily_losses' });
  });

  it('con una pérdida neta del día de 2,9 USDT sobre 100 todavía emite la señal', () => {
    const riskState = { ...okRisk, closedResults: [loss(10, -2.9)] };
    expect(advise(input({ riskState })).kind).toBe('signal');
  });

  it('una pérdida de ayer (otro día UTC) no cuenta para el -3% de hoy', () => {
    const yesterday = { closedAt: Date.UTC(2024, 0, 11, 23, 59), outcome: 'loss' as const, netPnlUsdt: -50 };
    expect(advise(input({ riskState: { ...okRisk, closedResults: [yesterday] } })).kind).toBe('signal');
  });

  it('rechaza con risk:daily_losses con 3 pérdidas seguidas hoy aunque sean chicas', () => {
    const riskState = { ...okRisk, closedResults: [loss(5, -0.1), loss(20, -0.1), loss(40, -0.1)] };
    expect(advise(input({ riskState }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:daily_losses' });
  });

  it('con 2 pérdidas seguidas todavía emite la señal', () => {
    const riskState = { ...okRisk, closedResults: [loss(5, -0.1), loss(20, -0.1)] };
    expect(advise(input({ riskState })).kind).toBe('signal');
  });

  it('una ganancia en el medio corta la racha: pérdida, pérdida, ganancia, pérdida no bloquea', () => {
    const win = { closedAt: Date.UTC(2024, 0, 12, 0, 30), outcome: 'win' as const, netPnlUsdt: 0.2 };
    const riskState = { ...okRisk, closedResults: [loss(5, -0.1), loss(20, -0.1), win, loss(40, -0.1)] };
    expect(advise(input({ riskState })).kind).toBe('signal');
  });

  it('sin dayStartCapital falla cerrado con risk:invalid_input (la regla del -3% está activa)', () => {
    const withoutDayStart: RiskState = { ...okRisk };
    delete withoutDayStart.dayStartCapital;
    const result = advise(input({ riskState: withoutDayStart }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:invalid_input' });
  });

  it('una pérdida del día sin netPnlUsdt falla cerrado con risk:invalid_input', () => {
    const riskState = { ...okRisk, closedResults: [{ closedAt: Date.UTC(2024, 0, 12, 0, 10), outcome: 'loss' as const }] };
    expect(advise(input({ riskState }))).toMatchObject({ kind: 'risk_rejected', code: 'risk:invalid_input' });
  });

  it('rechaza con risk:max_open_bots si ya hay una operación abierta', () => {
    const result = advise(input({ riskState: { ...okRisk, openBots: 1 } }));
    expect(result.kind).toBe('risk_rejected');
    if (result.kind !== 'risk_rejected') return;
    expect(result.code).toBe('risk:max_open_bots');
  });

  it('con la cuenta pausada rechaza con risk:paused', () => {
    const result = advise(input({ riskState: { ...okRisk, paused: true } }));
    expect(result.kind).toBe('risk_rejected');
  });

  it('con riesgo por operación de 1% y un tope de pérdida del peor caso de 5% no rechaza por worst_case_loss', () => {
    const result = advise(input());
    expect(result).not.toMatchObject({ code: 'risk:worst_case_loss' });
  });
});

describe('advise con la tendencia de 1h: hora de la decisión inválida', () => {
  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['Date inválida', new Date('no es una fecha')],
  ])('riskState.now = %s devuelve risk:invalid_input sin llegar a la estrategia', (_name, now) => {
    const result = advise(input({ riskState: { ...okRisk, now } }));
    expect(result.kind).toBe('risk_rejected');
    if (result.kind !== 'risk_rejected') return;
    expect(result.code).toBe('risk:invalid_input');
    expect(result.reason).toContain('riskState.now');
  });
});

// Prueba la rama `strategy: 'grid1h'` de `advise` (TB-44, parte 7): grid de 1h sobre un rango de 24 velas de 1h.
// Cubre `none` por cada código de `no_setup`, `strategy_rejected` con el prefijo `grid1h:`, `risk_rejected` (cost_to_profit, max_open_bots, paused),
// la señal con `plan.kind === 'grid1h'` y su resumen para `risk/`, y que `riskState.now` inválido dé `risk:invalid_input`.
// Las velas salen de una fórmula: rango de 50.000 a 51.500 (3%), cierre en 50.750.
import { describe, expect, it } from 'vitest';
import { defaultGridHourlyConfig, type GridHourlyConfig } from '../config/grid-hourly.js';
import type { SymbolFilters } from '../exchange/types.js';
import type { HourlyTrendReading } from '../regime/hourly.js';
import type { RiskState } from '../risk/rules.js';
import { advise, type GridHourlyAdviseInput } from './advise.js';

const HOUR_MS = 3_600_000;
const START = Date.UTC(2024, 0, 10, 6, 0, 0);
const COUNT = 24;
/** Cierre de la vela 24 de 1h: 2024-01-11T06:00:00Z, la hora de la decisión (hay horas del mismo día UTC antes). */
const NOW = START + COUNT * HOUR_MS;

const btcFilters: SymbolFilters = {
  symbol: 'BTCUSDT',
  tickSize: 0.1,
  tickDecimals: 1,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 5,
};

type Bar = GridHourlyAdviseInput['candles1h'][number];

/**
 * 24 velas de 1h seguidas: todas entre 50.400 y 51.000 salvo la vela 5 (máximo `top`) y la vela 10 (mínimo 50.000).
 * Con `top` = 51.500: piso 50.000, techo 51.500 (ancho 3%). Las demás velas no pasan de `top`. La última cierra en 50.750.
 */
function bars(overrides: { count?: number; lastClose?: number; lastHigh?: number; top?: number } = {}): Bar[] {
  const count = overrides.count ?? COUNT;
  const top = overrides.top ?? 51_500;
  const firstOpenTime = NOW - count * HOUR_MS;
  return Array.from({ length: count }, (_, i): Bar => {
    const isLast = i === count - 1;
    let high = Math.min(51_000, top);
    let low = 50_400;
    if (i === 5) high = top;
    if (i === 10) low = 50_000;
    const close = isLast ? (overrides.lastClose ?? 50_750) : 50_500;
    if (isLast && overrides.lastHigh !== undefined) high = Math.max(high, overrides.lastHigh);
    return {
      symbol: 'BTCUSDT',
      interval: '1h',
      openTime: firstOpenTime + i * HOUR_MS,
      closeTime: firstOpenTime + (i + 1) * HOUR_MS - 1,
      open: 50_500,
      high: Math.max(high, close),
      low,
      close,
      volume: 10,
      quoteVolume: 500_000,
      trades: 100,
    };
  });
}

function hourly(over: Partial<HourlyTrendReading> = {}): HourlyTrendReading {
  return { closedAt: NOW, close: 50_750, adx: 15, emaFast: 50_700, emaSlow: 50_700, regime: 'grid', direction: 'ninguna', ...over };
}

const okRisk: RiskState = { openBots: 0, closedResults: [], stageStartCapital: 100, currentCapital: 100, dayStartCapital: 100, paused: false, now: NOW };

function input(over: Partial<GridHourlyAdviseInput> = {}): GridHourlyAdviseInput {
  return {
    strategy: 'grid1h',
    candles1h: bars(),
    hourly: hourly(),
    fundingRate: 0.0001,
    filters: btcFilters,
    capital: 100,
    riskState: okRisk,
    configs: { gridHourly: defaultGridHourlyConfig, risk: defaultGridHourlyConfig.risk },
    ...over,
  };
}

function withConfig(gridHourly: Partial<GridHourlyConfig>): GridHourlyAdviseInput['configs'] {
  const merged = { ...defaultGridHourlyConfig, ...gridHourly };
  return { gridHourly: merged, risk: merged.risk };
}

describe('advise con el grid de 1h: señal aprobada', () => {
  it('un rango de 3% con el cierre adentro y ADX bajo sale como señal con plan grid1h', () => {
    const result = advise(input());
    expect(result.kind).toBe('signal');
    if (result.kind !== 'signal') return;
    expect(result.plan.kind).toBe('grid1h');
    expect(result.plan.symbol).toBe('BTCUSDT');
    expect(result.plan.decidedAt).toBe(NOW);
    expect(result.plan.lowerPrice).toBe(50_000);
    expect(result.plan.upperPrice).toBe(51_500);
    expect(result.plan.rangeWindowHours).toBe(24);
    expect(result.plan.decisionClose).toBe(50_750);
    expect(result.plan.levels).toHaveLength(result.plan.grids + 1);
    expect(result.plan.levels[0]).toBe(50_000);
    expect(result.plan.levels.at(-1)).toBe(51_500);
  });

  it('el plan fija el 1R en 1,5% del capital, el stop en −1R y el take profit en 3% del capital del grid', () => {
    const result = advise(input());
    if (result.kind !== 'signal') throw new Error(`se esperaba signal y salió ${result.kind}`);
    // 100 USDT × 1,5% = 1,5; × 3% = 3.
    expect(result.plan.gridCapitalUsdt).toBe(100);
    expect(result.plan.riskUsdt).toBeCloseTo(1.5, 12);
    expect(result.plan.stopLossUsdt).toBeCloseTo(-1.5, 12);
    expect(result.plan.takeProfitUsdt).toBeCloseTo(3, 12);
    expect(result.plan.leverage).toBeGreaterThanOrEqual(1);
    expect(result.plan.leverage).toBeLessThanOrEqual(5);
  });

  it('el resumen para risk/ lleva la ganancia del take profit, un stop, el régimen lateral y el funding recibido', () => {
    const result = advise(input());
    if (result.kind !== 'signal') throw new Error(`se esperaba signal y salió ${result.kind}`);
    expect(result.summary.strategy).toBe('grid');
    expect(result.summary.regime).toBe('lateral');
    expect(result.summary.hasStop).toBe(true);
    expect(result.summary.capital).toBe(100);
    expect(result.summary.fundingRate).toBe(0.0001);
    expect(result.summary.expectedProfitUsdt).toBeCloseTo(3, 12);
    expect(result.summary.maxLossUsdt).toBe(result.plan.maxLossUsdt);
    // El peor caso nunca baja del stop de 1,5 USDT.
    expect(result.summary.maxLossUsdt).toBeGreaterThan(1.5);
    expect(result.summary.maxLossUsdt).toBeLessThanOrEqual(100 * 0.05);
  });

  it('acepta riskState.now como Date', () => {
    const result = advise(input({ riskState: { ...okRisk, now: new Date(NOW) } }));
    expect(result.kind).toBe('signal');
  });

  it('no muta la entrada', () => {
    const entry = input();
    const copy = structuredClone(entry);
    advise(entry);
    expect(entry).toEqual(copy);
  });

  it('con la misma entrada devuelve el mismo resultado (función pura)', () => {
    expect(advise(input())).toEqual(advise(input()));
  });
});

describe('advise con el grid de 1h: none por cada código de no_setup', () => {
  it('insufficient_candles: hay menos velas que las del rango', () => {
    const result = advise(input({ candles1h: bars({ count: 10 }) }));
    expect(result).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });

  it('insufficient_candles: el rango de 48 velas no se arma con solo 24', () => {
    const result = advise(input({ configs: withConfig({ rangeCandles: 48 }) }));
    expect(result).toEqual({ kind: 'none', code: 'insufficient_candles' });
  });

  it('regime_not_grid: el ADX de 1h no es de rango', () => {
    const result = advise(input({ hourly: hourly({ adx: 30, regime: 'tendencia', direction: 'alcista' }) }));
    expect(result).toEqual({ kind: 'none', code: 'regime_not_grid' });
  });

  it('regime_not_grid: el régimen intermedio (ninguno) tampoco es de grid', () => {
    const result = advise(input({ hourly: hourly({ adx: 22, regime: 'ninguno' }) }));
    expect(result).toEqual({ kind: 'none', code: 'regime_not_grid' });
  });

  it('range_width_out: el rango es más ancho que 6%', () => {
    // Máximo de 55.000 sobre un piso de 50.000: ancho 10%.
    const result = advise(input({ candles1h: bars({ top: 55_000 }) }));
    expect(result).toEqual({ kind: 'none', code: 'range_width_out' });
  });

  it('range_width_out: el rango es más angosto que 1,5%', () => {
    // Techo 50.700 sobre piso 50.000: ancho 1,4%.
    const result = advise(input({ candles1h: bars({ top: 50_700, lastClose: 50_600 }) }));
    expect(result).toEqual({ kind: 'none', code: 'range_width_out' });
  });

  it('close_outside_range: el cierre de la vela de la decisión está en el techo', () => {
    // La última vela cierra en 51.500, el techo del rango: la desigualdad es estricta.
    const result = advise(input({ candles1h: bars({ lastClose: 51_500, lastHigh: 51_500 }) }));
    expect(result).toEqual({ kind: 'none', code: 'close_outside_range' });
  });

  it('close_outside_range: el cierre de la vela de la decisión está en el piso', () => {
    const candles = bars().map((bar, i) => (i === COUNT - 1 ? { ...bar, low: 50_000, close: 50_000 } : bar));
    const result = advise(input({ candles1h: candles }));
    expect(result).toEqual({ kind: 'none', code: 'close_outside_range' });
  });

  it('un none no es una señal ni pasa por risk/ (ni siquiera con el máximo de bots abiertos)', () => {
    const result = advise(input({ hourly: hourly({ adx: 30, regime: 'tendencia' }), riskState: { ...okRisk, openBots: 3 } }));
    expect(result.kind).toBe('none');
  });
});

describe('advise con el grid de 1h: strategy_rejected con prefijo grid1h:', () => {
  it('grid1h:stale_hourly: la lectura de 1h no es la de la hora de la decisión', () => {
    const result = advise(input({ hourly: hourly({ closedAt: NOW - HOUR_MS }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:stale_hourly' });
  });

  it('grid1h:invalid_input: capital cero', () => {
    const result = advise(input({ capital: 0 }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:invalid_input' });
  });

  it('grid1h:invalid_candles: velas no seguidas', () => {
    const candles = bars().filter((_, i) => i !== 12);
    // Con el hueco quedan 23 velas: se completa con una anterior para que no sea "insuficiente" sino "no seguidas".
    const first = bars({ count: 25 })[0];
    if (!first) throw new Error('sin primera vela');
    const result = advise(input({ candles1h: [first, ...candles] }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:invalid_candles' });
  });

  it('grid1h:range_too_narrow: el rango de 1,55% no deja 4 grillas separadas 0,40%', () => {
    // Ancho 1,55% (50.000 a 50.775): pasa el chequeo de ancho (≥ 1,5%) pero entran 3 grillas.
    const result = advise(input({ candles1h: bars({ top: 50_775 }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:range_too_narrow' });
  });

  it('grid1h:low_profit: la comisión maker se come la ganancia por grilla', () => {
    // Maker 0,2%: la ganancia por grilla en el techo no supera 2 veces la comisión con ninguna cantidad de grillas.
    const result = advise(input({ configs: withConfig({ makerFeeRate: 0.002 }) }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:low_profit' });
  });

  it('grid1h:max_leverage: el capital es tan chico que haría falta más de 5x', () => {
    // 5 USDT de capital: el nocional de 4 grillas (≈ 200 USDT) pide ≈ 40x.
    const result = advise(input({ capital: 5 }));
    expect(result).toMatchObject({ kind: 'strategy_rejected', code: 'grid1h:max_leverage' });
  });

  it('el rechazo trae un motivo en español', () => {
    const result = advise(input({ capital: 5 }));
    if (result.kind !== 'strategy_rejected') throw new Error(`se esperaba strategy_rejected y salió ${result.kind}`);
    expect(result.reason.length).toBeGreaterThan(10);
    expect(result.reason).toContain('5');
  });
});

describe('advise con el grid de 1h: risk_rejected', () => {
  it('risk:cost_to_profit: un funding enorme hace que los costos superen el 20% del take profit', () => {
    const result = advise(input({ fundingRate: 0.01 }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:cost_to_profit' });
  });

  it('con funding normal el mismo grid no se rechaza por costos', () => {
    expect(advise(input({ fundingRate: 0.0001 })).kind).toBe('signal');
  });

  it('risk:max_open_bots: ya hay una operación abierta', () => {
    const result = advise(input({ riskState: { ...okRisk, openBots: 1 } }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:max_open_bots' });
  });

  it('risk:paused: la cuenta está pausada', () => {
    const result = advise(input({ riskState: { ...okRisk, paused: true } }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:paused' });
  });

  it('risk:daily_losses: tres pérdidas seguidas en el día UTC bloquean el resto del día', () => {
    const loss = (hour: number): RiskState['closedResults'][number] => ({ closedAt: Date.UTC(2024, 0, 11, hour), outcome: 'loss', netPnlUsdt: -0.5 });
    const result = advise(input({ riskState: { ...okRisk, closedResults: [loss(1), loss(2), loss(3)] } }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:daily_losses' });
  });

  it('una estrategia rechazada no llega a risk/: con capital inválido el código es de la estrategia aunque haya un bot abierto', () => {
    const result = advise(input({ capital: 0, riskState: { ...okRisk, openBots: 1 } }));
    expect(result.kind).toBe('strategy_rejected');
  });
});

describe('advise con el grid de 1h: hora de la decisión inválida', () => {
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

  it('la hora inválida gana aunque el mercado no tenga setup', () => {
    const result = advise(input({ hourly: hourly({ adx: 40, regime: 'tendencia' }), riskState: { ...okRisk, now: Number.NaN } }));
    expect(result).toMatchObject({ kind: 'risk_rejected', code: 'risk:invalid_input' });
  });

  it('una hora que no es la del cierre de la última vela rechaza como lectura vieja o velas incoherentes, no como señal', () => {
    const result = advise(input({ riskState: { ...okRisk, now: NOW + HOUR_MS } }));
    expect(result.kind).toBe('strategy_rejected');
    if (result.kind !== 'strategy_rejected') return;
    expect(result.code.startsWith('grid1h:')).toBe(true);
  });
});

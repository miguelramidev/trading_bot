// Prueba planBreakout (TB-33) por su interfaz pública: largo y corto, ruptura contra la tendencia diaria, cierre igual al canal,
// tendencia `ninguna`, pocas velas y velas inválidas, redondeo al tick con R:R >= 2, cantidad al stepSize, rechazos de `risk/`,
// vencimiento a 4h y a 1d, y la configuración cruzada con el riesgo.
import { describe, expect, it } from 'vitest';
import { defaultBreakoutConfig, parseBreakoutConfig } from '../../config/breakout.js';
import { defaultRiskConfig, parseRiskConfig } from '../../config/risk.js';
import { INTERVAL_MS, type SymbolFilters } from '../../exchange/types.js';
import { atr } from '../../indicators/atr.js';
import { planBreakout } from './plan.js';
import type { BreakoutBar, BreakoutInput, BreakoutPlan, BreakoutResult, BreakoutTimeframe } from './types.js';

const T0 = Date.UTC(2024, 0, 1);
/** Ventana por defecto: max(canal 20, calentamiento 100) + 1. */
const WINDOW = 101;

const filters: SymbolFilters = {
  symbol: 'SOLUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.01,
  stepDecimals: 2,
  minQty: 0.01,
  minNotional: 5,
};

/** Vela con open y close en 100 y mecha de 1 a cada lado: rango verdadero 2 (ATR 2), canal de 99 a 101. */
function quiet(i: number, ms: number): BreakoutBar {
  return { openTime: T0 + i * ms, open: 100, high: 101, low: 99, close: 100 };
}

/**
 * 101 velas (la ventana por defecto): 100 tranquilas y la de la señal al final (con rango verdadero 2: el ATR sigue en 2). `last` pisa sus valores.
 * Por defecto cierra en 101,5, arriba del máximo del canal (101).
 */
function series(
  last: Partial<BreakoutBar> = {},
  timeframe: BreakoutTimeframe = '4h',
  count = WINDOW,
): { candles: BreakoutBar[]; decidedAt: number } {
  const ms = INTERVAL_MS[timeframe];
  const candles = Array.from({ length: count - 1 }, (_, i) => quiet(i, ms));
  candles.push({ openTime: T0 + (count - 1) * ms, open: 101, high: 102, low: 100, close: 101.5, ...last });
  return { candles, decidedAt: T0 + count * ms };
}

/** Lo mismo hacia abajo: cierra en 98,5, debajo del mínimo del canal (99). */
function shortSeries(timeframe: BreakoutTimeframe = '4h') {
  return series({ open: 99, high: 100, low: 98, close: 98.5 }, timeframe);
}

function input(overrides: Partial<BreakoutInput> = {}): BreakoutInput {
  return { timeframe: '4h', ...series(), dailyTrend: 'alcista', capital: 50, filters, ...overrides };
}

function planOf(result: BreakoutResult): BreakoutPlan {
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${JSON.stringify(result)}`);
  return result.plan;
}

function isMultipleOf(value: number, step: number): boolean {
  return Math.abs(value / step - Math.round(value / step)) < 1e-9;
}

describe('planBreakout: largo y corto', () => {
  it('largo: cierra arriba del máximo del canal con tendencia alcista -> límite al cierre, stop a 2 ATR y TP a 2R', () => {
    const plan = planOf(planBreakout(input()));
    expect(plan).toMatchObject({
      symbol: 'SOLUSDT',
      timeframe: '4h',
      side: 'long',
      dailyTrend: 'alcista',
      stopPrice: 97.5,
      takeProfitPrice: 109.5,
      channelHigh: 101,
      channelLow: 99,
      leverage: 1,
    });
    expect(plan.entry).toMatchObject({ type: 'limit', price: 101.5 });
    expect(plan.atr).toBeCloseTo(2, 9);
    expect(plan.rewardRisk).toBeCloseTo(2, 9);
    expect(plan.stopPct).toBeCloseTo(4 / 101.5, 9);
    expect(plan.takeProfitPct).toBeCloseTo(8 / 101.5, 9);
  });

  it('corto: cierra debajo del mínimo del canal con tendencia bajista -> el espejo del largo', () => {
    const plan = planOf(planBreakout(input({ ...shortSeries(), dailyTrend: 'bajista' })));
    expect(plan).toMatchObject({ side: 'short', dailyTrend: 'bajista', stopPrice: 102.5, takeProfitPrice: 90.5 });
    expect(plan.entry.price).toBe(98.5);
    expect(plan.rewardRisk).toBeCloseTo(2, 9);
  });

  it('el canal no incluye la vela de la señal: su propio máximo no cuenta', () => {
    // La vela de la señal llega a 102 pero cierra en 101 = máximo del canal (sin la vela): no rompe.
    expect(planBreakout(input(series({ close: 101 })))).toEqual({ status: 'no_setup', code: 'no_breakout' });
  });
});

describe('planBreakout: sin setup', () => {
  it('ruptura contra la tendencia diaria (rompe arriba con tendencia bajista y al revés) -> no_breakout', () => {
    expect(planBreakout(input({ dailyTrend: 'bajista' }))).toEqual({ status: 'no_setup', code: 'no_breakout' });
    expect(planBreakout(input({ ...shortSeries(), dailyTrend: 'alcista' }))).toEqual({ status: 'no_setup', code: 'no_breakout' });
  });

  it('un cierre igual al borde del canal no rompe (arriba ni abajo)', () => {
    expect(planBreakout(input(series({ close: 101 })))).toEqual({ status: 'no_setup', code: 'no_breakout' });
    const down = series({ open: 99, high: 100, low: 98, close: 99 });
    expect(planBreakout(input({ ...down, dailyTrend: 'bajista' }))).toEqual({ status: 'no_setup', code: 'no_breakout' });
  });

  it('sin ruptura (cierre dentro del canal) -> no_breakout', () => {
    expect(planBreakout(input(series({ close: 100.5 })))).toEqual({ status: 'no_setup', code: 'no_breakout' });
  });

  it('tendencia diaria ninguna -> no_daily_trend', () => {
    expect(planBreakout(input({ dailyTrend: 'ninguna' }))).toEqual({ status: 'no_setup', code: 'no_daily_trend' });
  });

  it('menos de max(canal, ATR) + 1 velas -> insufficient_candles', () => {
    expect(planBreakout(input(series({}, '4h', WINDOW - 1)))).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
    expect(planBreakout(input({ candles: [], decidedAt: T0 }))).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
    expect(planBreakout(input(series({}, '4h', WINDOW))).status).toBe('plan');
  });

  it('con un calentamiento más largo que el canal, hacen falta atrWarmupCandles + 1 velas', () => {
    const config = parseBreakoutConfig({ channelCandles: 5, atrWarmupCandles: 30 });
    expect(planBreakout(input(series({}, '4h', 30)), config)).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
    expect(planBreakout(input(series({}, '4h', 31)), config).status).toBe('plan');
  });

  it('el resultado no cambia con velas de más (y volátiles) al principio: el ATR usa una ventana fija', () => {
    const base = series();
    const ms = INTERVAL_MS['4h'];
    const old: BreakoutBar[] = Array.from({ length: 10 }, (_, i) => ({
      openTime: T0 - (10 - i) * ms,
      open: 100,
      high: 130,
      low: 70,
      close: 100,
    }));
    const extended = input({ candles: [...old, ...base.candles], decidedAt: base.decidedAt });
    expect(planBreakout(extended)).toEqual(planBreakout(input()));
    expect(planBreakout(extended).status).toBe('plan');
  });
});

describe('planBreakout: velas inválidas', () => {
  function expectInvalid(overrides: Partial<BreakoutInput>): void {
    expect(planBreakout(input(overrides))).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  }

  it('valores no finitos, precios no positivos o una vela incoherente', () => {
    expectInvalid(series({ close: Number.NaN }));
    expectInvalid(series({ low: 0, open: 101, close: 101.5 }));
    expectInvalid(series({ high: 99, low: 100 }));
  });

  it('velas desordenadas, con un hueco o de otra temporalidad', () => {
    const base = series();
    const gap = base.candles.map((bar, i) => (i === 5 ? { ...bar, openTime: bar.openTime + INTERVAL_MS['4h'] } : bar));
    expectInvalid({ candles: gap });
    expectInvalid({ candles: [...base.candles].reverse() });
    expectInvalid(series({}, '1d'));
    expectInvalid({ ...series({}, '1d'), timeframe: '4h' });
  });

  it('velas no alineadas a la temporalidad (UTC) -> invalid_candles', () => {
    const base = series();
    const shift = 3_600_000;
    expectInvalid({
      candles: base.candles.map((bar) => ({ ...bar, openTime: bar.openTime + shift })),
      decidedAt: base.decidedAt + shift,
    });
  });

  it('a 1d las velas tienen que abrir a las 00:00 UTC: corridas 12 horas se rechazan', () => {
    const base = series({}, '1d');
    const shift = 12 * 3_600_000;
    expectInvalid({
      timeframe: '1d',
      candles: base.candles.map((bar) => ({ ...bar, openTime: bar.openTime + shift })),
      decidedAt: base.decidedAt + shift,
    });
    expect(planBreakout(input({ timeframe: '1d', ...base })).status).toBe('plan');
  });

  it('a 4h una vela corrida 2 horas se rechaza aunque la separación sea de 4 horas', () => {
    const base = series();
    const shift = 2 * 3_600_000;
    expectInvalid({
      candles: base.candles.map((bar) => ({ ...bar, openTime: bar.openTime + shift })),
      decidedAt: base.decidedAt + shift,
    });
  });

  it('la última vela no cierra en decidedAt (futura o vieja) -> no mira el futuro ni usa datos viejos', () => {
    const base = series();
    expectInvalid({ decidedAt: base.decidedAt - INTERVAL_MS['4h'] });
    expectInvalid({ decidedAt: base.decidedAt + INTERVAL_MS['4h'] });
  });
});

describe('planBreakout: redondeo al par', () => {
  /** Precios con decimales que no caen en el tick: ATR fraccionario y cierre entre dos ticks. */
  function messy(side: 'long' | 'short') {
    const ms = INTERVAL_MS['4h'];
    const candles: BreakoutBar[] = Array.from({ length: WINDOW - 1 }, (_, i) => ({
      openTime: T0 + i * ms,
      open: 100.3,
      high: 101.37,
      low: 99.11,
      close: 100.3,
    }));
    candles.push(
      side === 'long'
        ? { openTime: T0 + (WINDOW - 1) * ms, open: 101, high: 103.2, low: 100.9, close: 102.4337 }
        : { openTime: T0 + (WINDOW - 1) * ms, open: 99.2, high: 99.3, low: 96.8, close: 97.6119 },
    );
    return { candles, decidedAt: T0 + WINDOW * ms };
  }
  const coarse: SymbolFilters = { ...filters, tickSize: 0.05, tickDecimals: 2 };

  it('largo: entrada hacia abajo, stop hacia abajo y TP hacia arriba, todo en el tick, y R:R en precios >= 2', () => {
    const data = messy('long');
    const plan = planOf(planBreakout(input({ ...data, filters: coarse })));
    const rawAtr = atr(data.candles, 14).at(-1) ?? Number.NaN;
    expect(plan.entry.price).toBeLessThanOrEqual(102.4337);
    expect(102.4337 - plan.entry.price).toBeLessThan(0.05);
    expect(plan.stopPrice).toBeLessThanOrEqual(plan.entry.price - 2 * rawAtr + 1e-9);
    expect(plan.takeProfitPrice).toBeGreaterThanOrEqual(plan.entry.price + 2 * (plan.entry.price - plan.stopPrice) - 1e-9);
    for (const price of [plan.entry.price, plan.stopPrice, plan.takeProfitPrice]) expect(isMultipleOf(price, 0.05)).toBe(true);
    expect(plan.rewardRisk).toBeGreaterThanOrEqual(2 - 1e-9);
  });

  it('corto: entrada hacia arriba, stop hacia arriba y TP hacia abajo, todo en el tick, y R:R en precios >= 2', () => {
    const data = messy('short');
    const plan = planOf(planBreakout(input({ ...data, dailyTrend: 'bajista', filters: coarse })));
    const rawAtr = atr(data.candles, 14).at(-1) ?? Number.NaN;
    expect(plan.entry.price).toBeGreaterThanOrEqual(97.6119);
    expect(plan.entry.price - 97.6119).toBeLessThan(0.05);
    expect(plan.stopPrice).toBeGreaterThanOrEqual(plan.entry.price + 2 * rawAtr - 1e-9);
    expect(plan.takeProfitPrice).toBeLessThanOrEqual(plan.entry.price - 2 * (plan.stopPrice - plan.entry.price) + 1e-9);
    for (const price of [plan.entry.price, plan.stopPrice, plan.takeProfitPrice]) expect(isMultipleOf(price, 0.05)).toBe(true);
    expect(plan.rewardRisk).toBeGreaterThanOrEqual(2 - 1e-9);
  });
});

describe('planBreakout: R:R con coma flotante y take profit', () => {
  it('con tick 0,001 y precio ~0,025 el R:R en precios sale mayor o igual que 2 exacto', () => {
    const fine: SymbolFilters = { symbol: 'XUSDT', tickSize: 0.001, tickDecimals: 3, stepSize: 1, stepDecimals: 0, minQty: 1, minNotional: 5 };
    const ms = INTERVAL_MS['4h'];
    const candles: BreakoutBar[] = Array.from({ length: WINDOW - 1 }, (_, i) => ({
      openTime: T0 + i * ms,
      open: 0.025,
      high: 0.026,
      low: 0.024,
      close: 0.025,
    }));
    candles.push({ openTime: T0 + (WINDOW - 1) * ms, open: 0.026, high: 0.027, low: 0.025, close: 0.0265 });
    const plan = planOf(planBreakout(input({ candles, decidedAt: T0 + WINDOW * ms, filters: fine })));
    expect(plan.rewardRisk).toBeGreaterThanOrEqual(2);
  });

  /** Precios chicos con tick 0,001 donde restar precios (tp - entrada) / (entrada - stop) da 1,9999999999999982 y no 2. */
  function tinyPrices(side: 'long' | 'short') {
    const fine: SymbolFilters = { symbol: 'XUSDT', tickSize: 0.001, tickDecimals: 3, stepSize: 1, stepDecimals: 0, minQty: 1, minNotional: 1 };
    const ms = INTERVAL_MS['4h'];
    const quietBar = side === 'long'
      ? { open: 0.0135, high: 0.01375, low: 0.0133, close: 0.0135 }
      : { open: 0.015, high: 0.01575, low: 0.01425, close: 0.015 };
    const signal = side === 'long'
      ? { open: 0.0137, high: 0.0141, low: 0.0136, close: 0.014 }
      : { open: 0.0145, high: 0.0148, low: 0.0139, close: 0.014 };
    const candles: BreakoutBar[] = Array.from({ length: WINDOW - 1 }, (_, i) => ({ openTime: T0 + i * ms, ...quietBar }));
    candles.push({ openTime: T0 + (WINDOW - 1) * ms, ...signal });
    return { candles, decidedAt: T0 + WINDOW * ms, filters: fine, dailyTrend: side === 'long' ? ('alcista' as const) : ('bajista' as const) };
  }

  it('largo con precios chicos: el R:R es exactamente 2 (la resta de precios daría 1,9999999999999982)', () => {
    const plan = planOf(planBreakout(input(tinyPrices('long'))));
    expect([plan.entry.price, plan.stopPrice, plan.takeProfitPrice]).toEqual([0.014, 0.013, 0.016]);
    // Escenario adversario: con la cuenta en precios flotantes el cociente queda por debajo de 2.
    expect(Math.abs(0.016 - 0.014) / Math.abs(0.014 - 0.013)).toBeLessThan(2);
    expect(plan.rewardRisk).toBe(2);
  });

  it('corto con precios chicos: el R:R es exactamente 2 (la resta de precios daría 1,9999999999999993)', () => {
    const plan = planOf(planBreakout(input(tinyPrices('short'))));
    expect([plan.entry.price, plan.stopPrice, plan.takeProfitPrice]).toEqual([0.014, 0.017, 0.008]);
    expect(Math.abs(0.008 - 0.014) / Math.abs(0.017 - 0.014)).toBeLessThan(2);
    expect(plan.rewardRisk).toBe(2);
  });

  it('un corto cuyo take profit cae en cero o menos se rechaza con invalid_take_profit', () => {
    const config = parseBreakoutConfig({ stopAtrMultiple: 30 });
    expect(planBreakout(input({ ...shortSeries(), dailyTrend: 'bajista' }), config)).toMatchObject({
      status: 'rejected',
      code: 'invalid_take_profit',
    });
  });
});

describe('planBreakout: cantidad y riesgo', () => {
  it('cantidad al stepSize con el precio de la límite; el riesgo no pasa del 2% y maxLossUsdt suma el deslizamiento del stop', () => {
    const plan = planOf(planBreakout(input()));
    // 1 USDT de riesgo / (4 + 0,0005 × (101,5 + 97,5)) = 0,2439 -> 0,24
    expect(plan.quantity).toBe(0.24);
    expect(plan.notional).toBeCloseTo(24.36, 9);
    expect(plan.marginUsdt).toBeCloseTo(24.36, 9);
    expect(plan.riskUsdt).toBeLessThanOrEqual(1);
    expect(plan.riskUsdt).toBeCloseTo(0.24 * (4 + 0.0005 * 199), 9);
    expect(plan.maxLossUsdt).toBeCloseTo(plan.riskUsdt + 0.24 * 97.5 * defaultRiskConfig.slippageRate, 9);
    expect(plan.liquidationPrice).toBeGreaterThanOrEqual(0); // largo 1x: 0 (no se liquida)
    expect(plan.liquidationPrice).toBeLessThan(plan.entry.price);
  });

  it('un stepSize más grueso baja la cantidad a su múltiplo', () => {
    const plan = planOf(planBreakout(input({ filters: { ...filters, stepSize: 0.1, stepDecimals: 1 } })));
    expect(plan.quantity).toBe(0.2);
  });

  it('rechaza con el código de risk/ si el notional no llega al mínimo del par', () => {
    const result = planBreakout(input({ filters: { ...filters, minNotional: 100 } }));
    expect(result).toMatchObject({ status: 'rejected', code: 'min_notional' });
  });

  it('rechaza con el código de risk/ si hace falta más apalancamiento que el máximo', () => {
    // Stop a 0,2 ATR (0,4): cantidad 2,00, notional ~203 sobre 50 USDT = 5x, y el máximo es 3x.
    const config = parseBreakoutConfig({ stopAtrMultiple: 0.2 });
    const risk = parseRiskConfig({ maxLeverage: 3 });
    expect(planBreakout(input(), config, risk)).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('rechaza con el código de risk/ si la cantidad queda debajo del mínimo (capital inválido incluido)', () => {
    expect(planBreakout(input({ filters: { ...filters, minQty: 1 } }))).toMatchObject({ status: 'rejected', code: 'min_qty' });
    expect(planBreakout(input({ capital: 0 }))).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  });
});

describe('planBreakout: vencimiento de la orden', () => {
  it('a 4h vale 4 horas desde el cierre de la señal', () => {
    const data = input();
    expect(planOf(planBreakout(data)).entry.validUntil).toBe(data.decidedAt + 4 * 3_600_000);
  });

  it('a 1d vale 24 horas desde el cierre de la señal', () => {
    const data = input({ timeframe: '1d', ...series({}, '1d') });
    expect(planOf(planBreakout(data)).entry.validUntil).toBe(data.decidedAt + 24 * 3_600_000);
  });

  it('entryValidityCandles multiplica la duración', () => {
    const data = input();
    const plan = planOf(planBreakout(data, parseBreakoutConfig({ entryValidityCandles: 3 })));
    expect(plan.entry.validUntil).toBe(data.decidedAt + 3 * INTERVAL_MS['4h']);
  });
});

describe('planBreakout: configuración y pureza', () => {
  it('rechaza con invalid_config si rewardRiskTarget es menor que minRewardRisk', () => {
    const config = parseBreakoutConfig({ rewardRiskTarget: 1.5 });
    expect(planBreakout(input(), config)).toMatchObject({ status: 'rejected', code: 'invalid_config' });
  });

  it('un canal más corto mira solo esas velas', () => {
    // Con canal de 3 velas el máximo es 101 igual; se prueba con una vela vieja alta que solo entra al canal de 20.
    const data = series();
    // Índice 85: dentro de las últimas 20 velas previas a la señal, pero fuera de las últimas 5.
    data.candles[85] = { ...quiet(85, INTERVAL_MS['4h']), high: 103 };
    expect(planBreakout(input(data))).toEqual({ status: 'no_setup', code: 'no_breakout' });
    expect(planBreakout(input(data), parseBreakoutConfig({ channelCandles: 5 })).status).toBe('plan');
  });

  it('no modifica la entrada y da lo mismo con la configuración por defecto explícita', () => {
    const data = input();
    const copy = structuredClone(data);
    const result = planBreakout(data);
    expect(data).toEqual(copy);
    expect(planBreakout(data, defaultBreakoutConfig, defaultRiskConfig)).toEqual(result);
  });
});

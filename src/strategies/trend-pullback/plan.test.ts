// Prueba planTrendPullback (tendencia de 1h con retroceso, TB-43) por su interfaz pública: cruce del RSI (bordes 40 y 60),
// régimen y lectura de 1h vigente, validación de velas y configuración, stop A (ATR) y B (swing) con su redondeo, objetivo a 2R,
// tamaño (cantidad hacia abajo, apalancamiento con ceil, rechazos de risk/), orden de las reglas y que no use el futuro.
//
// Las velas se construyen para que el RSI y el ATR se puedan calcular a mano (RSI y ATR de 2 períodos, ventana de 20 velas):
//  - Las tres primeras velas fijan el promedio inicial de ganancias G0 y pérdidas L0 (cambios +a y −b, con G0 = a/2, L0 = b/2).
//  - Las 16 velas siguientes no cambian el cierre: cada una divide G y L por 2, así que el cociente no cambia y, con
//    G0 = g·2^16 y L0 = l·2^16, el estado en la vela 18 es exactamente (g, l).
//  - La última vela suma el cambio `last`: G = (g + max(last, 0)) / 2 y L = (l + max(−last, 0)) / 2.
// Largo de los planes: g = 1, l = 2,5 da RSI previo 28,57 y, con last = +1, G = 1 y L = 1,25, RS = 0,8, RSI = 44,44.
// Largo del borde del 40: g = 1, l = 3 da RSI previo 25 y, con last = +1, G = 1 y L = 1,5, RS = 2/3, RSI = 40 exacto.
// Corto: g = 3, l = 1 da RSI previo 75 y, con last = −1, G = 1,5 y L = 1, RS = 1,5, RSI = 60.
// El ATR sale de las mechas: cada vela plana tiene rango verdadero 2w; la de la señal, |last| + 2w; las tres primeras, a, b y 0.
// Con P = 270000 el ATR de la vela de la señal es ≈ 202,198 (largo, w = 100,1) y ≈ 201,749 (corto, w = 100), calculado a mano en cada caso.
import { describe, expect, it } from 'vitest';
import { parseRiskConfig, type RiskConfig } from '../../config/risk.js';
import { defaultTrendPullbackConfig, parseTrendPullbackConfig, trendRiskOverrides } from '../../config/trend-pullback.js';
import type { SymbolFilters } from '../../exchange/types.js';
import type { HourlyTrendReading } from '../../regime/hourly.js';
import { planTrendPullback } from './plan.js';
import type { TrendBar, TrendInput, TrendPlan, TrendResult } from './types.js';

const BAR_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
const DECIDED_AT = Date.UTC(2025, 5, 10, 12, 0);
const BASE_PRICE = 270_000;
const WICK = 100;

const filters: SymbolFilters = {
  symbol: 'BTCUSDT',
  tickSize: 1,
  tickDecimals: 0,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 100,
};

/** Config con RSI y ATR de 2 períodos y ventana de 20 velas (cumple 10 × período). */
function config(overrides: Record<string, unknown> = {}) {
  return parseTrendPullbackConfig({ rsiPeriod: 2, atrPeriod: 2, entryWindowCandles: 20, ...overrides });
}

/** Riesgo de la estrategia (1%, 5x) con cambios encima. */
function risk(overrides: Record<string, unknown> = {}): RiskConfig {
  return parseRiskConfig({ ...trendRiskOverrides, ...overrides });
}

interface SeriesOptions {
  g: number;
  l: number;
  /** Cambio del cierre de la última vela. */
  last: number;
  price?: number;
  wick?: number;
}

/** 20 velas de 15m seguidas cuya última cierra en DECIDED_AT; el RSI y el ATR salen como explica el comentario del archivo. */
function series({ g, l, last, price = BASE_PRICE, wick = WICK }: SeriesOptions): TrendBar[] {
  const a = g * 2 ** 17;
  const b = l * 2 ** 17;
  const c0 = price + b - a;
  const closes = [c0, c0 + a, price, ...Array.from({ length: 16 }, () => price), price + last];
  return closes.map((close, i) => {
    const openTime = DECIDED_AT - (closes.length - i) * BAR_MS;
    if (i === 0) return { openTime, open: close, high: close, low: close, close };
    const open = closes[i - 1] as number;
    if (i <= 2) return { openTime, open, high: Math.max(open, close), low: Math.min(open, close), close };
    return { openTime, open, high: Math.max(open, close) + wick, low: Math.min(open, close) - wick, close };
  });
}

/** Largo: RSI previo 28,57 y RSI de la señal 44,44 (cruza 40 hacia arriba con margen). Mechas de 100,1 para que el stop no caiga justo en un tick. */
const longSeries = (last = 1): TrendBar[] => series({ g: 1, l: 2.5, last, wick: 100.1 });
/** Largo con el RSI previo en 25 y el de la señal en 40 + (last − 1) × ~12 (con last = 1 es exactamente 40). */
const boundarySeries = (last: number): TrendBar[] => series({ g: 1, l: 3, last });
/** Corto: RSI previo 75, RSI de la señal exactamente 60 (cruza 60 hacia abajo). */
const shortSeries = (last = -1): TrendBar[] => series({ g: 3, l: 1, last });

function hourly(overrides: Partial<HourlyTrendReading> = {}): HourlyTrendReading {
  return {
    closedAt: DECIDED_AT,
    close: 270_000,
    adx: 30,
    emaFast: 269_000,
    emaSlow: 268_000,
    regime: 'tendencia',
    direction: 'alcista',
    ...overrides,
  };
}

function input(candles15m: readonly TrendBar[], overrides: Partial<TrendInput> = {}): TrendInput {
  return { candles15m, hourly: hourly(), decidedAt: DECIDED_AT, capital: 10_000, filters, ...overrides };
}

function planOf(result: TrendResult): TrendPlan {
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${JSON.stringify(result)}`);
  return result.plan;
}

/** Velas planas (precio fijo) para series de más de 20 velas o que no importan. */
function flatBars(count: number, endAt = DECIDED_AT, price = 100): TrendBar[] {
  return Array.from({ length: count }, (_, i) => ({
    openTime: endAt - (count - i) * BAR_MS,
    open: price,
    high: price,
    low: price,
    close: price,
  }));
}

describe('planTrendPullback: cruce del RSI', () => {
  it('el largo entra cuando el RSI sube de 28,57 a 44,44', () => {
    const plan = planOf(planTrendPullback(input(longSeries(1)), config(), risk()));
    expect(plan.side).toBe('long');
    expect(plan.rsiPrev).toBeCloseTo(28.5714, 3);
    expect(plan.rsi).toBeCloseTo(44.4444, 3);
  });

  it('el largo entra cuando el RSI sube de 25 a exactamente 40 (borde: RSI >= 40 cruza)', () => {
    // RS = (1/1,5) = 2/3 exacto: el RSI matemático es 40.
    expect(planTrendPullback(input(boundarySeries(1)), config(), risk()).status).toBe('plan');
  });

  it('el largo entra cuando el RSI pasa de menos de 40 a más de 40 (≈ 40,01)', () => {
    // last = 1,001: G = 1,0005, L = 1,5, RSI = 100 × 1,0005 / 2,5005 ≈ 40,012.
    const plan = planOf(planTrendPullback(input(boundarySeries(1.001)), config(), risk()));
    expect(plan.side).toBe('long');
    expect(plan.rsi).toBeCloseTo(40.012, 2);
  });

  it('el largo no entra si el RSI queda en 39,99 (último cambio 0,999)', () => {
    // G = 0,9995, L = 1,5, RSI = 100 × 0,9995 / 2,4995 ≈ 39,988.
    expect(planTrendPullback(input(boundarySeries(0.999)), config(), risk())).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });

  it('el largo no entra si el RSI ya estaba en 40 y sigue en 40 (40 → 40 no cruza)', () => {
    // g = 2, l = 3 (RS = 2/3 = RSI 40) y último cambio 0: previo y actual idénticos.
    const flatAtForty = series({ g: 2, l: 3, last: 0 });
    expect(planTrendPullback(input(flatAtForty), config(), risk())).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });

  it('el largo no entra si el RSI ya estaba por encima de 40 y sube más', () => {
    // g = 3, l = 1: RSI previo 75; último cambio +1: sigue arriba de 40.
    expect(planTrendPullback(input(series({ g: 3, l: 1, last: 1 })), config(), risk())).toEqual({
      status: 'no_setup',
      code: 'no_rsi_cross',
    });
  });

  it('con otro nivel configurado el cruce usa ese nivel', () => {
    // RSI 28,57 → 44,44: con rsiLongLevel = 30 el previo < 30 y el actual >= 30: cruza; con 20 el previo ya estaba arriba.
    expect(planTrendPullback(input(longSeries(1)), config({ rsiLongLevel: 30 }), risk()).status).toBe('plan');
    expect(planTrendPullback(input(longSeries(1)), config({ rsiLongLevel: 20 }), risk())).toEqual({
      status: 'no_setup',
      code: 'no_rsi_cross',
    });
  });

  it('el corto entra cuando el RSI baja de 75 a exactamente 60', () => {
    const plan = planOf(planTrendPullback(input(shortSeries(-1), { hourly: hourly({ direction: 'bajista' }) }), config(), risk()));
    expect(plan.side).toBe('short');
    expect(plan.rsiPrev).toBeCloseTo(75, 9);
    expect(plan.rsi).toBeCloseTo(60, 9);
  });

  it('el corto no entra si el RSI queda en 60,01 (último cambio −0,999)', () => {
    // G = 1,5, L = (1 + 0,999)/2 = 0,9995, RSI = 100 × 1,5 / 2,4995 ≈ 60,01.
    const result = planTrendPullback(input(shortSeries(-0.999), { hourly: hourly({ direction: 'bajista' }) }), config(), risk());
    expect(result).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });

  it('el corto entra con un RSI bajo 60 (≈ 59,99: último cambio −1,001)', () => {
    const plan = planOf(planTrendPullback(input(shortSeries(-1.001), { hourly: hourly({ direction: 'bajista' }) }), config(), risk()));
    expect(plan.side).toBe('short');
    expect(plan.rsi).toBeLessThan(60);
  });

  it('el corto no entra si el RSI ya estaba en 60 y sigue en 60 (60 → 60 no cruza)', () => {
    // g = 3, l = 2 (RS = 1,5 = RSI 60) y último cambio 0.
    const result = planTrendPullback(input(series({ g: 3, l: 2, last: 0 }), { hourly: hourly({ direction: 'bajista' }) }), config(), risk());
    expect(result).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });

  it('con dirección bajista un cruce hacia arriba de 40 da no_rsi_cross', () => {
    const result = planTrendPullback(input(longSeries(1), { hourly: hourly({ direction: 'bajista' }) }), config(), risk());
    expect(result).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });

  it('con dirección alcista un cruce hacia abajo de 60 da no_rsi_cross', () => {
    expect(planTrendPullback(input(shortSeries(-1)), config(), risk())).toEqual({ status: 'no_setup', code: 'no_rsi_cross' });
  });
});

describe('planTrendPullback: régimen y lectura de 1h', () => {
  it('rechaza como sin setup un régimen de 1h que no es tendencia (ADX 24,9 → ninguno)', () => {
    const reading = hourly({ adx: 24.9, regime: 'ninguno' });
    expect(planTrendPullback(input(longSeries(), { hourly: reading }), config(), risk())).toEqual({
      status: 'no_setup',
      code: 'regime_not_trending',
    });
  });

  it('un régimen de grid (ADX bajo) tampoco opera la tendencia', () => {
    const reading = hourly({ adx: 10, regime: 'grid' });
    expect(planTrendPullback(input(longSeries(), { hourly: reading }), config(), risk())).toEqual({
      status: 'no_setup',
      code: 'regime_not_trending',
    });
  });

  it('con régimen de tendencia pero sin dirección da trend_not_aligned', () => {
    const reading = hourly({ direction: 'ninguna' });
    expect(planTrendPullback(input(longSeries(), { hourly: reading }), config(), risk())).toEqual({
      status: 'no_setup',
      code: 'trend_not_aligned',
    });
  });

  it('rechaza una lectura de 1h que cierra después de la decisión (futura)', () => {
    const result = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT + 1 }) }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'stale_hourly' });
  });

  it('rechaza una lectura de 1h de una hora atrás o más (vieja)', () => {
    const exactlyOneHour = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT - HOUR_MS }) }), config(), risk());
    expect(exactlyOneHour).toMatchObject({ status: 'rejected', code: 'stale_hourly' });
    const older = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT - 3 * HOUR_MS }) }), config(), risk());
    expect(older).toMatchObject({ status: 'rejected', code: 'stale_hourly' });
  });

  it('acepta la lectura de 1h que cierra justo en la decisión', () => {
    expect(planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT }) }), config(), risk()).status).toBe('plan');
  });

  it('acepta la lectura de 1h que cerró 45 minutos antes y la de 1 ms antes de cumplir la hora', () => {
    const at45 = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT - 45 * 60_000 }) }), config(), risk());
    expect(at45.status).toBe('plan');
    const almostHour = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT - HOUR_MS + 1 }) }), config(), risk());
    expect(almostHour.status).toBe('plan');
  });

  it('la lectura de 1h vieja se rechaza aunque el régimen no sea tendencia (stale va antes)', () => {
    const reading = hourly({ closedAt: DECIDED_AT + HOUR_MS, regime: 'ninguno', direction: 'ninguna' });
    expect(planTrendPullback(input(longSeries(), { hourly: reading }), config(), risk())).toMatchObject({ code: 'stale_hourly' });
  });
});

describe('planTrendPullback: velas y configuración', () => {
  it('con 199 velas y la ventana por defecto (200) da insufficient_candles', () => {
    expect(planTrendPullback(input(flatBars(199)), defaultTrendPullbackConfig, risk())).toEqual({
      status: 'no_setup',
      code: 'insufficient_candles',
    });
  });

  it('con 200 velas ya no es insuficiente (una serie plana se rechaza por ATR cero)', () => {
    const result = planTrendPullback(input(flatBars(200)), defaultTrendPullbackConfig, risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('con una vela menos que la ventana configurada da insufficient_candles', () => {
    expect(planTrendPullback(input(longSeries().slice(1)), config(), risk())).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
  });

  it('con menos velas de las necesarias no hay plan ni siquiera en un largo válido', () => {
    expect(planTrendPullback(input([]), config(), risk())).toEqual({ status: 'no_setup', code: 'insufficient_candles' });
  });

  it('usa solo las últimas velas de la ventana: agregar velas viejas (aun rotas) no cambia el plan', () => {
    const base = planTrendPullback(input(longSeries()), config(), risk());
    const junk: TrendBar[] = Array.from({ length: 5 }, (_, i) => ({
      openTime: DECIDED_AT - (30 + i) * BAR_MS + 7,
      open: Number.NaN,
      high: -1,
      low: 50,
      close: 0,
    }));
    expect(planTrendPullback(input([...junk, ...longSeries()]), config(), risk())).toEqual(base);
  });

  it('rechaza velas con un hueco', () => {
    const withOlder = [...flatBars(1, DECIDED_AT - 20 * BAR_MS, 270_000), ...longSeries()];
    const gap = withOlder.filter((_, i) => i !== 10);
    expect(planTrendPullback(input(gap), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza velas desordenadas', () => {
    const bars = longSeries();
    const swapped = [...bars];
    swapped[8] = bars[9] as TrendBar;
    swapped[9] = bars[8] as TrendBar;
    expect(planTrendPullback(input(swapped), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza velas desalineadas a 15 minutos (UTC)', () => {
    const shifted = longSeries().map((bar) => ({ ...bar, openTime: bar.openTime + 1 }));
    const result = planTrendPullback(input(shifted, { decidedAt: DECIDED_AT + 1, hourly: hourly({ closedAt: DECIDED_AT + 1 }) }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza una vela incoherente (low por encima del high)', () => {
    const bars = longSeries();
    const broken = bars.map((bar, i) => (i === 7 ? { ...bar, low: bar.high + 5 } : bar));
    expect(planTrendPullback(input(broken), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza una vela con el cierre fuera del rango high-low', () => {
    const bars = longSeries();
    const broken = bars.map((bar, i) => (i === 12 ? { ...bar, close: bar.high + 1 } : bar));
    expect(planTrendPullback(input(broken), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza una vela con valores que no son números finitos', () => {
    const bars = longSeries();
    const broken = bars.map((bar, i) => (i === 4 ? { ...bar, close: Number.NaN } : bar));
    expect(planTrendPullback(input(broken), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza una vela con precio cero', () => {
    const bars = longSeries();
    const broken = bars.map((bar, i) => (i === 4 ? { ...bar, low: 0 } : bar));
    expect(planTrendPullback(input(broken), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza si la última vela todavía no cerró en el momento de la decisión', () => {
    const result = planTrendPullback(input(longSeries(), { decidedAt: DECIDED_AT - 1 }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza si la última vela es vieja (falta una vela entre ella y la decisión)', () => {
    const result = planTrendPullback(input(longSeries(), { decidedAt: DECIDED_AT + BAR_MS, hourly: hourly({ closedAt: DECIDED_AT + BAR_MS }) }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('rechaza un rewardRiskTarget menor que el mínimo de riesgo', () => {
    const result = planTrendPullback(input(longSeries()), config({ rewardRiskTarget: 1.5 }), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_config' });
  });

  it('rechaza un rewardRiskTarget menor que el minRewardRisk configurado en el riesgo', () => {
    const result = planTrendPullback(input(longSeries()), config({ rewardRiskTarget: 2 }), risk({ minRewardRisk: 3 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_config' });
  });

  it('acepta un rewardRiskTarget igual al mínimo', () => {
    expect(planTrendPullback(input(longSeries()), config({ rewardRiskTarget: 2 }), risk({ minRewardRisk: 2 })).status).toBe('plan');
  });

  it('invalid_config va antes que cualquier otra regla (aun sin velas ni lectura de 1h vigente)', () => {
    const result = planTrendPullback(input([], { hourly: hourly({ closedAt: 0 }) }), config({ rewardRiskTarget: 1.5 }), risk());
    expect(result).toMatchObject({ code: 'invalid_config' });
  });

  it('invalid_candles va antes que stale_hourly', () => {
    const result = planTrendPullback(input(longSeries(), { decidedAt: DECIDED_AT - 1, hourly: hourly({ closedAt: 0 }) }), config(), risk());
    expect(result).toMatchObject({ code: 'invalid_candles' });
  });

  it('rechaza con motivo en español', () => {
    const result = planTrendPullback(input(longSeries(), { hourly: hourly({ closedAt: DECIDED_AT + 1 }) }), config(), risk());
    expect(result.status === 'rejected' && result.reason.length > 10).toBe(true);
  });
});

describe('planTrendPullback: stop A (ATR) y objetivo a 2R', () => {
  // ATR de la vela de la señal (largo, a = 2¹⁷, b = 2,5 × 2¹⁷, mechas de 100,1): ATR₂ = ((0 + a)/2 + b)/2 = 196608;
  // ATR₁₈ = 200,2 + (196608 − 200,2)/2¹⁶ ≈ 203,197; ATR₁₉ = (203,197 + 201,2)/2 ≈ 202,198.
  // Cierre 270001: stop crudo = 270001 − 2 × 202,198 ≈ 269596,60 → hacia abajo 269596.
  it('largo: stop a 2 ATR redondeado hacia afuera (abajo) y objetivo a 2R redondeado hacia afuera (arriba)', () => {
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk()));
    expect(plan.stopMode).toBe('atr');
    expect(plan.atr).toBeCloseTo(202.198, 2);
    expect(plan.entry).toEqual({ type: 'market', referencePrice: 270_001 });
    expect(plan.stopPrice).toBe(269_596);
    // Distancia al stop 405 (con el stop ya redondeado): objetivo 270001 + 2 × 405.
    expect(plan.takeProfitPrice).toBe(270_811);
    expect(plan.rewardRisk).toBe(2);
    expect(plan.stopPct).toBeCloseTo(405 / 270_001, 12);
    expect(plan.takeProfitPct).toBeCloseTo(810 / 270_001, 12);
    expect(plan.swingIndexAgo).toBeNull();
    expect(plan.decidedAt).toBe(DECIDED_AT);
    expect(plan.symbol).toBe('BTCUSDT');
    expect(plan.direction).toBe('alcista');
    expect(plan.hourly).toEqual(hourly());
  });

  // Corto: ATR₂ = ((0 + a)/2 + b)/2 = 163840; ATR₁₈ = 200 + (163840 − 200)/2¹⁶ ≈ 202,4975; ATR₁₉ = (202,4975 + 201)/2 ≈ 201,749.
  // Cierre 269999: stop crudo = 269999 + 2 × 201,749 ≈ 270402,50 → hacia arriba 270403; objetivo 269999 − 2 × 404 = 269191.
  it('corto: stop a 2 ATR redondeado hacia arriba y objetivo a 2R redondeado hacia abajo', () => {
    const plan = planOf(planTrendPullback(input(shortSeries(), { hourly: hourly({ direction: 'bajista' }) }), config(), risk()));
    expect(plan.side).toBe('short');
    expect(plan.atr).toBeCloseTo(201.749, 2);
    expect(plan.entry.referencePrice).toBe(269_999);
    expect(plan.stopPrice).toBe(270_403);
    expect(plan.takeProfitPrice).toBe(269_191);
    expect(plan.rewardRisk).toBe(2);
    expect(plan.direction).toBe('bajista');
  });

  it('con un múltiplo de ATR distinto el stop se mueve en esa proporción', () => {
    // 3 ATR: 270001 − 3 × 202,198 = 269394,40 → abajo 269394; objetivo 270001 + 2 × 607 = 271215.
    const plan = planOf(planTrendPullback(input(longSeries()), config({ stopAtrMultiple: 3 }), risk()));
    expect(plan.stopPrice).toBe(269_394);
    expect(plan.takeProfitPrice).toBe(271_215);
  });

  it('con rewardRiskTarget 3 el objetivo está a 3 veces la distancia al stop', () => {
    const plan = planOf(planTrendPullback(input(longSeries()), config({ rewardRiskTarget: 3 }), risk()));
    expect(plan.takeProfitPrice).toBe(270_001 + 3 * 405);
    expect(plan.rewardRisk).toBe(3);
  });

  it('con un tick de 5 los precios son múltiplos de 5 y el R:R en ticks sigue siendo al menos 2', () => {
    // Stop crudo 269596,60 → abajo a 269595 (distancia 406); objetivo crudo 270001 + 812 = 270813 → arriba a 270815.
    const bigTick = { ...filters, tickSize: 5 };
    const plan = planOf(planTrendPullback(input(longSeries(), { filters: bigTick }), config(), risk()));
    expect(plan.stopPrice).toBe(269_595);
    expect(plan.takeProfitPrice).toBe(270_815);
    expect(plan.takeProfitPrice - 270_001).toBeGreaterThanOrEqual(2 * (270_001 - plan.stopPrice));
    // 814 / 5 = 162,8 → 163 ticks; 406 / 5 = 81,2 → 81 ticks; 163 / 81 ≈ 2,012.
    expect(plan.rewardRisk).toBeCloseTo(163 / 81, 9);
    expect(plan.rewardRisk).toBeGreaterThanOrEqual(2);
  });

  it('un corto con el objetivo en cero o negativo da invalid_take_profit', () => {
    // Escala 1/256 (para que el precio base de 1100 alcance); mechas de 140: ATR ≈ 280, stop a ≈ 560 por encima del cierre.
    // El objetivo cae a 1100 − 2 × 560 < 0.
    const unit = 1 / 256;
    const tiny = series({ g: 3 * unit, l: 1 * unit, last: -unit, price: 1100, wick: 140 });
    const result = planTrendPullback(input(tiny, { hourly: hourly({ direction: 'bajista' }) }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_take_profit' });
  });
});

describe('planTrendPullback: stop B (swing)', () => {
  /** Largo con un pivote de mínimo en la vela 15 (low 299 por debajo del resto de las velas vecinas, cuyo low es P − 100). */
  function withSwingLow(): TrendBar[] {
    return longSeries().map((bar, i) => (i === 15 ? { ...bar, low: BASE_PRICE - 300 } : bar));
  }

  it('largo: el stop es el low del último pivote confirmado, con swingIndexAgo', () => {
    const plan = planOf(planTrendPullback(input(withSwingLow()), config({ stopMode: 'swing' }), risk()));
    expect(plan.stopMode).toBe('swing');
    expect(plan.stopPrice).toBe(269_700);
    expect(plan.swingIndexAgo).toBe(4);
    // Distancia 270001 − 269700 = 301: objetivo 270001 + 602.
    expect(plan.takeProfitPrice).toBe(270_603);
    expect(plan.rewardRisk).toBe(2);
  });

  it('el stop del swing se redondea hacia afuera (abajo) al tickSize', () => {
    // Low 269699,4 → abajo 269699 (con tick 1); distancia 302; objetivo 270001 + 604.
    const bars = longSeries().map((bar, i) => (i === 15 ? { ...bar, low: 269_699.4 } : bar));
    const plan = planOf(planTrendPullback(input(bars), config({ stopMode: 'swing' }), risk()));
    expect(plan.stopPrice).toBe(269_699);
    expect(plan.takeProfitPrice).toBe(270_605);
  });

  it('el corto usa el máximo del pivote como stop (arriba)', () => {
    const bars = shortSeries().map((bar, i) => (i === 15 ? { ...bar, high: BASE_PRICE + 300 } : bar));
    const plan = planOf(planTrendPullback(input(bars, { hourly: hourly({ direction: 'bajista' }) }), config({ stopMode: 'swing' }), risk()));
    expect(plan.side).toBe('short');
    expect(plan.stopPrice).toBe(270_300);
    // Cierre 269999: distancia 301; objetivo 269999 − 602.
    expect(plan.takeProfitPrice).toBe(269_397);
    expect(plan.swingIndexAgo).toBe(4);
  });

  it('sin pivote confirmado en la ventana da no_swing', () => {
    // Las velas planas tienen el mismo low: los empates no son pivote.
    const result = planTrendPullback(input(longSeries()), config({ stopMode: 'swing' }), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'no_swing' });
  });

  it('un pivote demasiado reciente (sin las velas de la derecha cerradas) no cuenta', () => {
    // Pivote en la vela 18: solo hay una vela a su derecha, con k = 2 no está confirmado.
    const bars = longSeries().map((bar, i) => (i === 18 ? { ...bar, low: BASE_PRICE - 300 } : bar));
    expect(planTrendPullback(input(bars), config({ stopMode: 'swing' }), risk())).toMatchObject({ code: 'no_swing' });
  });

  it('con swingSideCandles = 1 un pivote en la penúltima vela sí cuenta', () => {
    const bars = longSeries().map((bar, i) => (i === 18 ? { ...bar, low: BASE_PRICE - 300 } : bar));
    const plan = planOf(planTrendPullback(input(bars), config({ stopMode: 'swing', swingSideCandles: 1 }), risk()));
    expect(plan.stopPrice).toBe(269_700);
    expect(plan.swingIndexAgo).toBe(1);
  });

  it('si el pivote queda por encima del cierre da swing_wrong_side', () => {
    // Cierres: 100, 101, 100, trece velas en 100, 99, 98, 90, 91. El mínimo de la vela 15 (low 97) está confirmado por
    // las velas 16 y 17 (low 99 y 98) y el cierre de la señal (91) quedó por debajo. RSI: previo ≈ 0,0002 y actual ≈ 18,6;
    // con rsiLongLevel = 10 cruza. Un stop en 97 para un largo en 91 está del lado equivocado.
    const closes = [100, 101, 100, ...Array.from({ length: 13 }, () => 100), 99, 98, 90, 91];
    const bars: TrendBar[] = closes.map((close, i) => {
      const open = i === 0 ? close : (closes[i - 1] as number);
      const low = i === 15 ? 97 : Math.min(open, close);
      return { openTime: DECIDED_AT - (closes.length - i) * BAR_MS, open, high: Math.max(open, close), low, close };
    });
    const result = planTrendPullback(input(bars), config({ stopMode: 'swing', rsiLongLevel: 10 }), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'swing_wrong_side' });
  });
});

describe('planTrendPullback: tamaño de la posición', () => {
  // Largo con stop A: cierre 270001, stop 269596, distancia 405. Pérdida por unidad = 405 + 0,0005 × (270001 + 269596) = 674,7985.
  it('la cantidad se redondea hacia abajo al stepSize y el 1R no supera el riesgo', () => {
    // Presupuesto 1% de 10000 = 100 USDT: 100 / 674,7985 = 0,14819 → 0,148 (no 0,15).
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk()));
    expect(plan.quantity).toBe(0.148);
    expect(plan.notional).toBeCloseTo(0.148 * 270_001, 6);
    expect(plan.riskUsdt).toBeCloseTo(0.148 * 674.7985, 4);
    expect(plan.riskUsdt).toBeLessThanOrEqual(100);
    // notional 39960,148 / 10000 = 3,996 → ceil = 4x.
    expect(plan.leverage).toBe(4);
    expect(plan.marginUsdt).toBeCloseTo(39_960.148 / 4, 4);
  });

  it('maxLossUsdt es el 1R más el deslizamiento de la entrada y del stop', () => {
    // 99,87018 + 0,148 × (270001 + 269596) × 0,0005 = 99,87018 + 39,93018 = 139,80036.
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk()));
    expect(plan.maxLossUsdt).toBeCloseTo(139.80036, 3);
  });

  it('maxLossUsdt usa el deslizamiento configurado', () => {
    // Con slippageRate 0: es solo el 1R (99,87018).
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk({ slippageRate: 0 })));
    expect(plan.maxLossUsdt).toBeCloseTo(99.87018, 4);
    expect(plan.maxLossUsdt).toBeCloseTo(plan.riskUsdt, 9);
  });

  it('la liquidación del largo queda debajo del stop y redondeada hacia la entrada', () => {
    // 270001 × (1 − 1/4) / (1 − 0,01) = 204546,21 → arriba (hacia la entrada) 204547.
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk()));
    expect(plan.liquidationPrice).toBe(204_547);
    expect(plan.liquidationPrice).toBeLessThan(plan.stopPrice);
  });

  it('corto: cantidad, apalancamiento y liquidación por encima del stop', () => {
    // Cierre 269999, stop 270403: pérdida por unidad = 404 + 0,0005 × 540402 = 674,201; 100 / 674,201 = 0,14832 → 0,148.
    // notional 39959,852 → 3,996 → 4x. Liquidación: 269999 × 1,25 / 1,01 = 334157,18 → abajo 334157.
    const plan = planOf(planTrendPullback(input(shortSeries(), { hourly: hourly({ direction: 'bajista' }) }), config(), risk()));
    expect(plan.quantity).toBe(0.148);
    expect(plan.leverage).toBe(4);
    expect(plan.liquidationPrice).toBe(334_157);
    expect(plan.liquidationPrice).toBeGreaterThan(plan.stopPrice);
    expect(plan.maxLossUsdt).toBeCloseTo(0.148 * 674.201 + 0.148 * (269_999 + 270_403) * 0.0005, 3);
  });

  it('un notional de 1,7 veces el capital da 2x (ceil, no round)', () => {
    // riskPerTrade 0,43%: presupuesto 43 USDT → 43 / 674,7985 = 0,0637 → 0,063; notional 17010,063 = 1,701 × capital.
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk({ riskPerTrade: 0.0043 })));
    expect(plan.quantity).toBe(0.063);
    expect(plan.leverage).toBe(2);
    expect(plan.marginUsdt).toBeCloseTo(17_010.063 / 2, 4);
  });

  it('un notional de 4,995 veces el capital da exactamente 5x y se acepta', () => {
    // riskPerTrade 1,25%: 125 / 674,7985 = 0,18524 → 0,185; notional 49950,185 = 4,995 × capital → 5x.
    const plan = planOf(planTrendPullback(input(longSeries()), config(), risk({ riskPerTrade: 0.0125 })));
    expect(plan.quantity).toBe(0.185);
    expect(plan.leverage).toBe(5);
  });

  it('un notional de 5,02 veces el capital pide 6x y se rechaza con max_leverage', () => {
    // riskPerTrade 1,26%: 126 / 674,7985 = 0,18672 → 0,186; notional 50220,186 = 5,022 × capital → 6x > 5x.
    const result = planTrendPullback(input(longSeries()), config(), risk({ riskPerTrade: 0.0126 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('un tope de apalancamiento más bajo rechaza lo que antes se aceptaba', () => {
    // Con el 1% el plan pide 4x: con maxLeverage 3 se rechaza.
    const result = planTrendPullback(input(longSeries()), config(), risk({ maxLeverage: 3 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('rechaza con min_qty si la cantidad al stepSize queda bajo el mínimo del par', () => {
    // Capital 100: presupuesto 1 USDT → 0,00148 → 0,001; con minQty 0,01 queda por debajo.
    const strict = { ...filters, minQty: 0.01 };
    const result = planTrendPullback(input(longSeries(), { capital: 100, filters: strict }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'min_qty' });
  });

  it('rechaza con min_notional si el valor de la posición queda bajo el mínimo del par', () => {
    // Capital 100: cantidad 0,001 (mínimo permitido) → notional 270,001 < 500.
    const strict = { ...filters, minNotional: 500 };
    const result = planTrendPullback(input(longSeries(), { capital: 100, filters: strict }), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'min_notional' });
  });

  it('con capital chico pero filtros que lo permiten, la cantidad mínima da un plan', () => {
    // Capital 100: 0,001 BTC, notional 270,001 → 3x (2,70 → ceil 3).
    const plan = planOf(planTrendPullback(input(longSeries(), { capital: 100 }), config(), risk()));
    expect(plan.quantity).toBe(0.001);
    expect(plan.leverage).toBe(3);
  });

  it('un capital inválido (cero o negativo) se rechaza con invalid_input', () => {
    expect(planTrendPullback(input(longSeries(), { capital: 0 }), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    expect(planTrendPullback(input(longSeries(), { capital: -5 }), config(), risk())).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  });
});

describe('planTrendPullback: sin mirar el futuro ni modificar la entrada', () => {
  it('una vela posterior a la decisión no se usa: se rechaza como velas inválidas en vez de cambiar el plan', () => {
    const future: TrendBar = { openTime: DECIDED_AT, open: 270_001, high: 280_000, low: 260_000, close: 270_500 };
    const result = planTrendPullback(input([...longSeries(), future]), config(), risk());
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_candles' });
  });

  it('el plan es el mismo si la entrada llega congelada (no se modifica) y al repetir la llamada', () => {
    const bars = longSeries().map((bar) => Object.freeze({ ...bar }));
    const frozen = input(Object.freeze(bars), { hourly: Object.freeze(hourly()) });
    const first = planTrendPullback(frozen, config(), risk());
    const second = planTrendPullback(frozen, config(), risk());
    expect(first.status).toBe('plan');
    expect(second).toEqual(first);
  });

  it('usa el cierre de la última vela como referencia de la entrada', () => {
    expect(planOf(planTrendPullback(input(longSeries()), config(), risk())).entry.referencePrice).toBe(270_001);
  });
});

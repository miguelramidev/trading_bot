// Prueba buildDcaPlan (asesor de Futures DCA, TB-7) por su interfaz pública: régimen y retroceso, datos insuficientes,
// capital inválido, stop, elección de la cantidad de órdenes DCA, invariantes de riesgo y redondeo, campos de Binance,
// lado corto espejo, que no use velas futuras ni modifique la entrada, y la configuración propia.
import { describe, expect, it } from 'vitest';
import { defaultDcaConfig, parseDcaConfig, type DcaConfig } from '../../config/dca.js';
import { defaultRiskConfig } from '../../config/risk.js';
import type { Regime } from '../../regime/detector.js';
import type { SymbolFilters } from '../../exchange/types.js';
import {
  END_1H,
  FOUR_HOURS_MS,
  HOUR_MS,
  flatFourHourSeries,
  fourHourSeries,
  hourlySeries,
  mirror,
  solFilters,
  withClose,
} from '../../../tests/fixtures/dca/candles.js';
import { buildDcaPlan as buildPlan } from './plan.js';
import type { DcaBar, DcaInput, DcaPlan, DcaResult } from './types.js';

/**
 * Los valores de antes de TB-32 (2 a 5 órdenes DCA, sin stop mínimo): las pruebas de abajo cubren esas reglas, que siguen
 * valiendo con esta configuración. Las de TB-32 (valores nuevos por defecto, tendencia diaria, stop mínimo) están al final y usan `buildPlan`.
 */
const LEGACY_CONFIG: DcaConfig = { ...defaultDcaConfig, minDcaOrders: 2, maxDcaOrders: 5, minStopDistancePct: 0 };

/** `LEGACY_CONFIG` con otros valores encima (validados). */
function legacyConfig(overrides: Record<string, unknown>): DcaConfig {
  return parseDcaConfig({ minDcaOrders: 2, maxDcaOrders: 5, minStopDistancePct: 0, ...overrides });
}

function buildDcaPlan(input: DcaInput, config: DcaConfig = LEGACY_CONFIG, risk: Parameters<typeof buildPlan>[2] = defaultRiskConfig): DcaResult {
  return buildPlan(input, config, risk);
}

/** Long: 1h con retroceso y confirmación (entrada 155,85, ATR ≈ 0,97) y 4h alcista (stop 144,70 = EMA50 de 4h). */
function longInput(overrides: Partial<DcaInput> = {}): DcaInput {
  return {
    regime: 'tendencia_alcista',
    dailyTrend: 'alcista',
    candles1h: hourlySeries({ pullbackBars: 6 }),
    candles4h: fourHourSeries(),
    capital: 200,
    filters: solFilters,
    ...overrides,
  };
}

/** Short: el espejo exacto del long (entrada 144,15). */
function shortInput(overrides: Partial<DcaInput> = {}): DcaInput {
  return {
    regime: 'tendencia_bajista',
    dailyTrend: 'bajista',
    candles1h: mirror(hourlySeries({ pullbackBars: 6 })),
    candles4h: mirror(fourHourSeries()),
    capital: 200,
    filters: solFilters,
    ...overrides,
  };
}

function expectPlan(result: DcaResult): DcaPlan {
  if (result.status !== 'plan') throw new Error(`se esperaba un plan y salió ${result.status}: ${JSON.stringify(result)}`);
  return result.plan;
}

/** ¿`value` es múltiplo de `step`? (con tolerancia de coma flotante) */
function isMultipleOf(value: number, step: number): boolean {
  const ratio = value / step;
  return Math.abs(ratio - Math.round(ratio)) < 1e-6;
}

/**
 * Pérdida si todo se llena y toca el stop, calculada acá con la fórmula del ticket: q·(|p − s| + fee·(p + s)),
 * con la cantidad sin truncar al step: margen × apalancamiento / precio (conservador, como la informa el plan).
 */
function lossAtStop(plan: DcaPlan, fee: number, slippage = defaultRiskConfig.slippageRate): number {
  // El stop se cierra a mercado con deslizamiento en contra; el precio de la base ya trae el suyo (`o.price`).
  const stopFill = plan.stopPrice * (1 + (plan.side === 'long' ? -slippage : slippage));
  return plan.orders.reduce((sum, o) => {
    const quantity = (o.margin * plan.leverage) / o.price;
    return sum + quantity * (Math.abs(o.price - stopFill) + fee * (o.price + stopFill));
  }, 0);
}

describe('buildDcaPlan: régimen', () => {
  it.each<Regime>(['lateral', 'dudoso'])('con régimen %s no hay entrada (regime_not_trending)', (regime) => {
    const result = buildDcaPlan(longInput({ regime }));
    expect(result.status).toBe('no_entry');
    if (result.status === 'no_entry') {
      expect(result.code).toBe('regime_not_trending');
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });

  it('el régimen se mira antes que el capital y las velas: lateral con capital 0 sigue siendo no_entry', () => {
    const result = buildDcaPlan(longInput({ regime: 'lateral', capital: 0, candles1h: [], candles4h: [] }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'regime_not_trending' });
  });

  it('alcista da long y bajista da short', () => {
    expect(expectPlan(buildDcaPlan(longInput())).side).toBe('long');
    expect(expectPlan(buildDcaPlan(shortInput())).side).toBe('short');
  });

  it('un régimen alcista con una serie bajista no da plan', () => {
    const result = buildDcaPlan(longInput({ candles1h: shortInput().candles1h }));
    expect(result.status).toBe('no_entry');
  });
});

describe('buildDcaPlan: retroceso', () => {
  it('sin retroceso (el precio sigue subiendo) no hay entrada: no_pullback', () => {
    const result = buildDcaPlan(longInput({ candles1h: hourlySeries({ pullbackBars: 0 }) }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'no_pullback' });
  });

  it('una última vela en contra no confirma: no_pullback', () => {
    const result = buildDcaPlan(longInput({ candles1h: hourlySeries({ pullbackBars: 6, lastMove: -0.3 }) }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'no_pullback' });
  });

  it('un retroceso que deja el RSI bajo 40 no da plan', () => {
    const result = buildDcaPlan(longInput({ candles1h: hourlySeries({ pullbackBars: 10, pullbackStep: 1 }) }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'no_pullback' });
  });

  it('short: sin rebote no hay entrada', () => {
    const result = buildDcaPlan(shortInput({ candles1h: mirror(hourlySeries({ pullbackBars: 0 })) }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'no_pullback' });
  });
});

describe('buildDcaPlan: datos insuficientes y entradas inválidas', () => {
  it('199 velas de 1h dan insufficient_candles y 200 alcanzan', () => {
    const bars = hourlySeries({ pullbackBars: 6 });
    expect(buildDcaPlan(longInput({ candles1h: bars.slice(-199) }))).toMatchObject({ status: 'rejected', code: 'insufficient_candles' });
    expect(buildDcaPlan(longInput({ candles1h: bars.slice(-200) })).status).toBe('plan');
  });

  it('59 velas de 4h dan insufficient_candles y 60 alcanzan', () => {
    const bars = fourHourSeries();
    expect(buildDcaPlan(longInput({ candles4h: bars.slice(-59) }))).toMatchObject({ status: 'rejected', code: 'insufficient_candles' });
    expect(buildDcaPlan(longInput({ candles4h: bars.slice(-60) })).status).toBe('plan');
  });

  it('sin velas no lanza: insufficient_candles', () => {
    expect(buildDcaPlan(longInput({ candles1h: [], candles4h: [] }))).toMatchObject({ status: 'rejected', code: 'insufficient_candles' });
  });

  it('un NaN en el cierre de la última vela de 1h no produce un plan', () => {
    const bars = hourlySeries({ pullbackBars: 6 });
    const result = buildDcaPlan(longInput({ candles1h: withClose(bars, bars.length - 1, Number.NaN) }));
    expect(result.status).not.toBe('plan');
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  });

  it('un NaN en las velas de 4h no produce un plan: invalid_input', () => {
    const bars = fourHourSeries();
    const result = buildDcaPlan(longInput({ candles4h: withClose(bars, bars.length - 1, Number.NaN) }));
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('capital %s da invalid_input', (capital) => {
    expect(buildDcaPlan(longInput({ capital }))).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  });

  it('un capital diminuto (0,0001) se rechaza por mínimos, no lanza', () => {
    const result = buildDcaPlan(longInput({ capital: 0.0001 }));
    expect(result.status).toBe('rejected');
  });
});

describe('buildDcaPlan: stop', () => {
  it('long: el stop es la EMA50 de 4h redondeada hacia abajo y stopSource lo dice', () => {
    const plan = expectPlan(buildDcaPlan(longInput()));
    expect(plan.stopPrice).toBe(144.7);
    expect(plan.context.stopSource).toBe('ema4h');
    expect(plan.stopPrice).toBeLessThan(plan.entryPrice);
  });

  it('long: si el mínimo de las últimas 10 velas de 4h queda más abajo, ese es el stop', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ candles4h: fourHourSeries({ swingDepth: 30 }) })));
    expect(plan.stopPrice).toBe(125.7);
    expect(plan.context.stopSource).toBe('swing');
    expect(plan.context.swingLevel).toBeCloseTo(125.7, 8);
  });

  it('short: el stop queda por encima de la entrada y se redondea hacia arriba', () => {
    const plan = expectPlan(buildDcaPlan(shortInput()));
    expect(plan.stopPrice).toBe(155.3);
    expect(plan.stopPrice).toBeGreaterThan(plan.entryPrice);
    expect(isMultipleOf(plan.stopPrice, 0.01)).toBe(true);
  });

  it('un stop redondeado hacia afuera con un tick grueso queda más lejos que el valor exacto', () => {
    const coarse: SymbolFilters = { ...solFilters, tickSize: 0.5, tickDecimals: 1 };
    const long = expectPlan(buildDcaPlan(longInput({ filters: coarse })));
    expect(long.stopPrice).toBeLessThanOrEqual(long.context.ema4h);
    expect(isMultipleOf(long.stopPrice, 0.5)).toBe(true);
    const short = expectPlan(buildDcaPlan(shortInput({ filters: coarse })));
    expect(short.stopPrice).toBeGreaterThanOrEqual(short.context.ema4h);
    expect(isMultipleOf(short.stopPrice, 0.5)).toBe(true);
  });

  it('un stop del lado equivocado de la entrada da invalid_stop (long y short)', () => {
    expect(buildDcaPlan(longInput({ candles4h: flatFourHourSeries(160) }))).toMatchObject({ status: 'rejected', code: 'invalid_stop' });
    expect(buildDcaPlan(shortInput({ candles4h: flatFourHourSeries(130) }))).toMatchObject({ status: 'rejected', code: 'invalid_stop' });
  });

  it('un stop pegado a la entrada: stop_too_close con el motivo del intento de 2 órdenes', () => {
    // Stop 154,00 con entrada 155,85 y ATR ≈ 0,97: queda a 1,9 ATR; con 2 órdenes hacen falta 2,5.
    const result = buildDcaPlan(longInput({ candles4h: flatFourHourSeries(154.5), capital: 1000 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'stop_too_close' });
    if (result.status === 'rejected') expect(result.reason).toContain('Con 2 órdenes');
  });

  it('short: stop_too_close también se detecta', () => {
    const result = buildDcaPlan(shortInput({ candles4h: flatFourHourSeries(145.5), capital: 1000 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'stop_too_close' });
  });

  it('un stop de 4h entre 3,5 y 4,5 ATR baja n a 3 y dcaOrderCountLimit explica stop_too_close', () => {
    // Stop 151,95: a ≈ 4,0 ATR de la entrada. n=3 pide 3,5 ATR; n=4 pide 4,5.
    const plan = expectPlan(buildDcaPlan(longInput({ candles4h: flatFourHourSeries(152.45), capital: 1000 })));
    expect(plan.dcaOrderCount).toBe(3);
    expect(plan.dcaOrderCountLimit?.code).toBe('stop_too_close');
    expect(plan.stopPrice).toBe(151.95);
  });

  it('en el borde de 2,5 ATR (con el stop ya redondeado a 4 decimales y al tick) 153,41 da plan con n=2 y 153,42 no', () => {
    // Riesgo de 2% para que el apalancamiento no tape el efecto del stop.
    const config = legacyConfig({ worstCaseRiskPct: 0.02 });
    const withStop = (stop: number) => buildDcaPlan(longInput({ candles4h: flatFourHourSeries(stop + 0.5), capital: 200 }), config);
    // Stop 153,41: Stop Loss % 0,0156 -> 153,4189 -> 153,41 (2,44 de distancia >= 2,5 ATR = 2,4277): justo afuera.
    const ok = expectPlan(withStop(153.41));
    expect(ok.dcaOrderCount).toBe(2);
    expect(ok.binance.stopLossPct).toBe(0.0156);
    expect(ok.stopPrice).toBe(153.41);
    // Stop 153,42: Stop Loss % 0,0155 -> 153,4343 -> 153,43 (2,42 < 2,4277): justo adentro, aunque el stop crudo (2,43) pasaría.
    expect(withStop(153.42)).toMatchObject({ status: 'rejected', code: 'stop_too_close' });
  });

  it('barrido del stop alrededor de 2,5 ATR: hay plan si y solo si el stop final queda a >= 2,5 ATR, y el Stop Loss % también', () => {
    const config = legacyConfig({ worstCaseRiskPct: 0.02 });
    const entry = 155.85;
    const atr = expectPlan(buildDcaPlan(longInput())).context.atr;
    let plans = 0;
    let tooClose = 0;
    for (let cents = 15330; cents <= 15350; cents++) {
      const raw = cents / 100;
      const result = buildDcaPlan(longInput({ candles4h: flatFourHourSeries(raw + 0.5), capital: 200 }), config);
      // El stop que arma la app: entrada x (1 - Stop Loss %), con el % hacia adentro a 4 decimales y el precio al tick hacia afuera.
      const pct = Math.floor(((entry - raw) / entry) * 1e4 + 1e-9) / 1e4;
      const finalStop = Math.floor(entry * (1 - pct) * 100 + 1e-9) / 100;
      const farEnough = entry - finalStop >= 2.5 * atr;
      if (farEnough) {
        const plan = expectPlan(result);
        plans++;
        expect(plan.stopPrice, `raw ${raw}`).toBeCloseTo(finalStop, 6);
        expect(plan.binance.stopLossPct, `raw ${raw}`).toBeGreaterThanOrEqual((plan.dcaOrderCount + 0.5) * (atr / entry) - 1e-9);
      } else {
        tooClose++;
        expect(result, `raw ${raw}`).toMatchObject({ status: 'rejected', code: 'stop_too_close' });
      }
    }
    expect(plans).toBeGreaterThan(5);
    expect(tooClose).toBeGreaterThan(5);
  });

  it('un stop que redondea a Stop Loss % 0 con pocos decimales da invalid_stop', () => {
    // Con 1 decimal (0,1 = 10%) el Stop Loss % de un stop a ~1% redondea hacia adentro a 0.
    const config = legacyConfig({ fieldPctDecimals: 1 });
    const result = buildDcaPlan(longInput({ candles4h: flatFourHourSeries(154.5), capital: 1000 }), config);
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_stop' });
  });
});

describe('buildDcaPlan: cantidad de órdenes DCA', () => {
  it('con capital de sobra usa el máximo (5) y dcaOrderCountLimit es null', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 1000 })));
    expect(plan.dcaOrderCount).toBe(5);
    expect(plan.orders).toHaveLength(6);
    expect(plan.dcaOrderCountLimit).toBeNull();
    expect(plan.binance.maxDcaOrders).toBe(5);
  });

  it('con capital justo baja a n=2 y dcaOrderCountLimit dice por qué no fue más (min_notional)', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 50 })));
    expect(plan.dcaOrderCount).toBe(2);
    expect(plan.orders).toHaveLength(3);
    expect(plan.dcaOrderCountLimit?.code).toBe('min_notional');
    expect(plan.dcaOrderCountLimit?.reason).toContain('Con 3 órdenes');
    expect(plan.binance.maxDcaOrders).toBe(2);
  });

  it('con capital intermedio da n=4 y el límite viene del intento con 5', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 100 })));
    expect(plan.dcaOrderCount).toBe(4);
    expect(plan.dcaOrderCountLimit?.reason).toContain('Con 5 órdenes');
  });

  it('con más capital, n nunca baja', () => {
    let previous = 0;
    for (let capital = 40; capital <= 400; capital += 5) {
      const result = buildDcaPlan(longInput({ capital }));
      const n = result.status === 'plan' ? result.plan.dcaOrderCount : 0;
      expect(n, `capital ${capital}`).toBeGreaterThanOrEqual(previous);
      previous = n;
    }
    expect(previous).toBe(5);
  });

  it('si no alcanza ni con 2 órdenes, rechaza con el motivo del intento n=2', () => {
    const result = buildDcaPlan(longInput({ capital: 20 }));
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') {
      expect(result.code).toBe('min_notional');
      expect(result.reason).toContain('Con 2 órdenes');
    }
  });

  it('un capital que da cantidad cero rechaza con min_qty', () => {
    expect(buildDcaPlan(longInput({ capital: 1 }))).toMatchObject({ status: 'rejected', code: 'min_qty' });
  });

  it('minDcaOrders = maxDcaOrders = 2 fuerza n=2 y no hay límite', () => {
    const config = legacyConfig({ minDcaOrders: 2, maxDcaOrders: 2 });
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 1000 }), config));
    expect(plan.dcaOrderCount).toBe(2);
    expect(plan.dcaOrderCountLimit).toBeNull();
  });

  it('minDcaOrders = maxDcaOrders = 5 no baja de 5: rechaza si 5 no cumple', () => {
    const config = legacyConfig({ minDcaOrders: 5, maxDcaOrders: 5 });
    expect(buildDcaPlan(longInput({ capital: 50 }), config).status).toBe('rejected');
    expect(expectPlan(buildDcaPlan(longInput({ capital: 1000 }), config)).dcaOrderCount).toBe(5);
  });

  it('el apalancamiento sube si el stop está cerca y el capital es chico (max_leverage si el tope es menor)', () => {
    // Stop a ≈ 3 ATR: con 20 USDT hace falta apalancar para llegar a los 5 USDT de la base.
    const near = longInput({ candles4h: flatFourHourSeries(153.45), capital: 20 });
    const plan = expectPlan(buildDcaPlan(near));
    expect(plan.leverage).toBeGreaterThan(1);
    expect(plan.leverage).toBeLessThanOrEqual(5);
    const capped = buildDcaPlan(near, LEGACY_CONFIG, { ...defaultRiskConfig, maxLeverage: 1 });
    expect(capped).toMatchObject({ status: 'rejected', code: 'max_leverage' });
  });

  it('un par con minNotional enorme rechaza con min_notional', () => {
    const result = buildDcaPlan(longInput({ filters: { ...solFilters, minNotional: 1_000_000 }, capital: 1000 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'min_notional' });
  });

  it('un par con minQty enorme rechaza con min_qty', () => {
    const result = buildDcaPlan(longInput({ filters: { ...solFilters, minQty: 1000 }, capital: 1000 }));
    expect(result).toMatchObject({ status: 'rejected', code: 'min_qty' });
  });
});

describe('buildDcaPlan: invariantes (long y short, varios capitales y pares)', () => {
  const btcLike: SymbolFilters = { symbol: 'BTCUSDT', tickSize: 0.1, tickDecimals: 1, stepSize: 0.001, stepDecimals: 3, minQty: 0.001, minNotional: 100 };
  const cases: { name: string; make: (capital: number, filters: SymbolFilters) => DcaInput }[] = [
    { name: 'long', make: (capital, filters) => longInput({ capital, filters }) },
    { name: 'short', make: (capital, filters) => shortInput({ capital, filters }) },
  ];
  const capitals = [45, 60, 100, 150, 200, 500, 1000, 5000];

  for (const { name, make } of cases) {
    for (const filters of [solFilters, btcLike]) {
      it(`${name} en ${filters.symbol}: pérdida máxima <= 5% del capital, múltiplos de step y tick, mínimos y escalera`, () => {
        let plans = 0;
        for (const capital of capitals) {
          const result = buildDcaPlan(make(capital, filters));
          if (result.status !== 'plan') continue;
          plans++;
          const plan = result.plan;
          const label = `capital ${capital}`;
          // Pérdida máxima: la que informa el plan y la que se recalcula desde las órdenes.
          expect(plan.maxLossUsdt, label).toBeLessThanOrEqual(0.05 * capital + 1e-9);
          expect(lossAtStop(plan, 0.0005), label).toBeLessThanOrEqual(0.05 * capital + 1e-6);
          expect(plan.maxLossUsdt, label).toBeCloseTo(lossAtStop(plan, 0.0005), 6);
          expect(plan.leverage, label).toBeGreaterThanOrEqual(1);
          expect(plan.leverage, label).toBeLessThanOrEqual(5);
          expect(Number.isInteger(plan.leverage), label).toBe(true);
          // Margen total dentro del capital.
          expect(plan.totalMargin, label).toBeLessThanOrEqual(capital + 1e-6);
          const base = plan.orders[0]!;
          expect(base.kind).toBe('base');
          // La base se llena a mercado con deslizamiento en contra: long más cara (tick arriba), short más barata (tick abajo).
          const slipped = plan.entryPrice * (1 + (plan.side === 'long' ? 1 : -1) * defaultRiskConfig.slippageRate);
          const tickUnits = slipped / filters.tickSize;
          const expectedBase = (plan.side === 'long' ? Math.ceil(tickUnits - 1e-9) : Math.floor(tickUnits + 1e-9)) * filters.tickSize;
          expect(base.price).toBeCloseTo(expectedBase, 8);
          plan.orders.forEach((order, k) => {
            expect(order.index, label).toBe(k);
            expect(isMultipleOf(order.quantity, filters.stepSize), `${label} qty ${order.quantity}`).toBe(true);
            expect(isMultipleOf(order.price, filters.tickSize), `${label} price ${order.price}`).toBe(true);
            expect(order.quantity, label).toBeGreaterThanOrEqual(filters.minQty);
            expect(order.notional, label).toBeGreaterThanOrEqual(filters.minNotional);
            expect(order.notional, label).toBeCloseTo(order.quantity * order.price, 6);
            // Escalera de márgenes: DCA k = DCA 1 × 1,5^(k−1), con la DCA 1 como la escribe el bloque de Binance.
            if (k > 0) expect(order.margin, label).toBeCloseTo(plan.binance.dcaOrderMargin * 1.5 ** (k - 1), 6);
          });
          // Precios: las DCA se alejan de la entrada en el sentido de la pérdida, sin pasar el stop.
          const sign = plan.side === 'long' ? -1 : 1;
          plan.orders.slice(1).forEach((order, i) => {
            const prev = plan.orders[i]!;
            expect(sign * (order.price - prev.price), label).toBeGreaterThan(0);
            expect(sign * (plan.stopPrice - order.price), label).toBeGreaterThan(0);
          });
          expect(plan.stopPrice, label).not.toBe(plan.entryPrice);
          expect(plan.dcaOrderCount, label).toBeGreaterThanOrEqual(2);
          expect(plan.dcaOrderCount, label).toBeLessThanOrEqual(5);
          expect(plan.orders, label).toHaveLength(plan.dcaOrderCount + 1);
          // Totales.
          expect(plan.totalQuantity, label).toBeCloseTo(plan.orders.reduce((s, o) => s + o.quantity, 0), 6);
          expect(plan.totalNotional, label).toBeCloseTo(plan.orders.reduce((s, o) => s + o.notional, 0), 6);
          expect(plan.worstCaseAveragePrice, label).toBeCloseTo(plan.totalNotional / plan.totalQuantity, 1);
        }
        expect(plans).toBeGreaterThanOrEqual(2);
      });
    }
  }

  it('long: la liquidación queda debajo del stop con margen; short: por encima', () => {
    const long = expectPlan(buildDcaPlan(longInput({ capital: 200 })));
    expect(long.liquidationPrice).toBeLessThan(long.stopPrice);
    const short = expectPlan(buildDcaPlan(shortInput({ capital: 200 })));
    expect(short.liquidationPrice).toBeGreaterThan(short.stopPrice);
  });
});

describe('buildDcaPlan: campos de Binance', () => {
  it('long: valores fijos, porcentajes como fracción y márgenes redondeados hacia abajo', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 200 })));
    const b = plan.binance;
    expect(b.priceDeviationMultiplier).toBe(1);
    expect(b.endAfterRound).toBe(true);
    expect(b.autoAddMargin).toBe(false);
    expect(b.startCondition).toBe('instant');
    expect(b.takeProfitTarget).toBe(0.015);
    expect(b.dcaOrderAmountMultiplier).toBe(1.5);
    expect(b.maxDcaOrders).toBe(plan.dcaOrderCount);
    expect(b.leverage).toBe(plan.leverage);
    // ATR 0,9711 / entrada 155,85 = 0,006231 -> 0,0062 al más cercano a 4 decimales.
    expect(b.priceDeviation).toBe(0.0062);
    // Stop crudo 144,70: 11,15 / 155,85 = 0,07154 -> 0,0715 hacia adentro; el stop final sale de entrada x (1 - 0,0715).
    expect(b.stopLossPct).toBe(0.0715);
    const distance = Math.abs(plan.entryPrice - plan.stopPrice) / plan.entryPrice;
    expect(b.stopLossPct).toBeLessThanOrEqual(distance + 1e-12);
    expect(distance - b.stopLossPct).toBeLessThan(1e-4 + 0.01 / plan.entryPrice);
    expect(b.stopLossPct).toBeGreaterThanOrEqual(((plan.dcaOrderCount + 0.5) * plan.context.atr) / plan.entryPrice);
    expect(b.baseOrderMargin).toBeLessThanOrEqual(plan.orders[0]!.margin + 1e-9);
    expect(plan.orders[0]!.margin - b.baseOrderMargin).toBeLessThan(0.01 + 1e-9);
    expect(b.dcaOrderMargin).toBeLessThanOrEqual(plan.orders[1]!.margin + 1e-9);
    expect(plan.orders[1]!.margin - b.dcaOrderMargin).toBeLessThan(0.01 + 1e-9);
  });

  it('las DCA quedan a k ATR de la entrada (multiplicador de desviación 1), con el error del redondeo de la desviación y del tick', () => {
    for (const plan of [expectPlan(buildDcaPlan(longInput({ capital: 200 }))), expectPlan(buildDcaPlan(shortInput({ capital: 200 })))]) {
      const sign = plan.side === 'long' ? -1 : 1;
      plan.orders.slice(1).forEach((order) => {
        const k = order.index;
        // Error de la desviación a 4 decimales (<= 0,5e-4 por orden, sobre la entrada) más el tick (0,01).
        const tolerance = k * 0.5e-4 * plan.entryPrice + 0.0101;
        expect(Math.abs(sign * (order.price - plan.entryPrice) - k * plan.context.atr)).toBeLessThanOrEqual(tolerance);
        // El tick va en contra: la orden nunca queda más cerca de la entrada que el precio exacto con la desviación del campo.
        const exact = plan.entryPrice * (1 + sign * k * plan.binance.priceDeviation);
        expect(-sign * (order.price - exact)).toBeGreaterThanOrEqual(-1e-9);
        expect(-sign * (order.price - exact)).toBeLessThan(0.01 + 1e-9);
      });
    }
  });

  it('el take profit es 1,5% sobre la entrada y sobre el promedio del peor caso, del lado correcto', () => {
    const long = expectPlan(buildDcaPlan(longInput({ capital: 200 })));
    expect(Math.abs(long.takeProfitPriceFromEntry - long.entryPrice * 1.015)).toBeLessThanOrEqual(0.0051);
    expect(Math.abs(long.takeProfitPriceWorstCase - long.worstCaseAveragePrice * 1.015)).toBeLessThanOrEqual(0.0051);
    expect(long.takeProfitPriceWorstCase).toBeLessThan(long.takeProfitPriceFromEntry);
    const short = expectPlan(buildDcaPlan(shortInput({ capital: 200 })));
    expect(Math.abs(short.takeProfitPriceFromEntry - short.entryPrice * 0.985)).toBeLessThanOrEqual(0.0051);
    expect(Math.abs(short.takeProfitPriceWorstCase - short.worstCaseAveragePrice * 0.985)).toBeLessThanOrEqual(0.0051);
    expect(short.takeProfitPriceWorstCase).toBeGreaterThan(short.takeProfitPriceFromEntry);
  });

  it('el plan trae el símbolo, la vela de señal y el contexto con valores finitos', () => {
    const input = longInput();
    const plan = expectPlan(buildDcaPlan(input));
    expect(plan.symbol).toBe('SOLUSDT');
    expect(plan.signalCandleOpenTime).toBe(input.candles1h[input.candles1h.length - 1]!.openTime);
    expect(plan.entryPrice).toBe(155.85);
    for (const value of Object.values(plan.context)) {
      if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
    }
    expect(plan.context.rsi).toBeGreaterThanOrEqual(40);
    expect(plan.context.rsi).toBeLessThanOrEqual(50);
    expect(plan.context.emaFast).toBeGreaterThan(plan.context.emaSlow);
  });
});

describe('buildDcaPlan: lado corto espejo', () => {
  it('con velas espejadas da el mismo n y el mismo apalancamiento que el long, con precios del otro lado', () => {
    const long = expectPlan(buildDcaPlan(longInput({ capital: 200 })));
    const short = expectPlan(buildDcaPlan(shortInput({ capital: 200 })));
    expect(short.dcaOrderCount).toBe(long.dcaOrderCount);
    expect(short.side).toBe('short');
    expect(short.entryPrice).toBeCloseTo(300 - long.entryPrice, 2);
    expect(short.stopPrice).toBeCloseTo(300 - long.stopPrice, 2);
    short.orders.slice(1).forEach((order) => expect(order.price).toBeGreaterThan(short.entryPrice));
    expect(short.context.rsi).toBeCloseTo(100 - long.context.rsi, 6);
    expect(short.context.atr).toBeCloseTo(long.context.atr, 6);
  });
});

describe('buildDcaPlan: sin mirar el futuro', () => {
  it('con velas de 1h futuras agregadas sin recortar la decisión cambia (la última vela manda), con recorte vuelve la original', () => {
    const original = longInput();
    const decided = buildDcaPlan(original);
    const last = original.candles1h[original.candles1h.length - 1]!;
    // Velas contiguas que se desploman: la última pasa a ser otra.
    const future1h: DcaBar[] = Array.from({ length: 5 }, (_, i) => ({
      openTime: last.openTime + (i + 1) * HOUR_MS,
      open: 90,
      high: 91,
      low: 89,
      close: 90.5,
    }));
    const withFuture = [...original.candles1h, ...future1h];
    expect(buildDcaPlan({ ...original, candles1h: withFuture }).status).not.toBe('plan');
    expect(buildDcaPlan({ ...original, candles1h: withFuture.slice(0, original.candles1h.length) })).toEqual(decided);
  });

  it('velas de 4h que terminan después de la última de 1h se rechazan en vez de usarse (invalid_input)', () => {
    const original = longInput();
    const decided = expectPlan(buildDcaPlan(original));
    const crash4h: DcaBar[] = Array.from({ length: 3 }, (_, i) => ({
      openTime: END_1H + i * FOUR_HOURS_MS,
      open: 50,
      high: 51,
      low: 10,
      close: 20,
    }));
    const result = buildDcaPlan({ ...original, candles4h: [...original.candles4h, ...crash4h] });
    expect(result).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    // Sin esas velas el plan es el de siempre.
    expect(buildDcaPlan(original)).toEqual({ status: 'plan', plan: decided });
  });

  it('es determinista y no modifica la entrada (velas congeladas)', () => {
    const input = longInput();
    const frozen: DcaInput = {
      ...input,
      candles1h: Object.freeze(input.candles1h.map((bar) => Object.freeze({ ...bar }))),
      candles4h: Object.freeze(input.candles4h.map((bar) => Object.freeze({ ...bar }))),
      filters: Object.freeze({ ...input.filters }),
    };
    const first = buildDcaPlan(frozen);
    const second = buildDcaPlan(frozen);
    expect(first).toEqual(second);
    expect(first).toEqual(buildDcaPlan(input));
  });

  it('con velas anteriores recortadas a 200 de 1h y 60 de 4h, la decisión es la misma que con toda la historia', () => {
    const input = longInput();
    const trimmed = buildDcaPlan({ ...input, candles1h: input.candles1h.slice(-250), candles4h: input.candles4h.slice(-80) });
    const plan = expectPlan(trimmed);
    expect(plan.side).toBe('long');
    expect(plan.signalCandleOpenTime).toBe(input.candles1h[input.candles1h.length - 1]!.openTime);
  });
});

describe('buildDcaPlan: configuración propia', () => {
  it('un takeProfitPct distinto cambia los campos de Binance y los precios del take profit', () => {
    const config: DcaConfig = legacyConfig({ takeProfitPct: 0.03 });
    const plan = expectPlan(buildDcaPlan(longInput(), config));
    expect(plan.binance.takeProfitTarget).toBe(0.03);
    expect(Math.abs(plan.takeProfitPriceFromEntry - plan.entryPrice * 1.03)).toBeLessThanOrEqual(0.0051);
  });

  it('un multiplicador de 1 deja todas las órdenes con el mismo margen', () => {
    const config = legacyConfig({ amountMultiplier: 1 });
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 1000 }), config));
    // Con multiplicador 1 el margen de todas las órdenes es el mismo (la cantidad no: cada una tiene su precio).
    const margins = plan.orders.map((o) => o.margin);
    expect(new Set(margins).size).toBe(1);
    expect(plan.binance.dcaOrderAmountMultiplier).toBe(1);
  });

  it('un worstCaseRiskPct menor achica la pérdida máxima', () => {
    const config = legacyConfig({ worstCaseRiskPct: 0.02 });
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 1000 }), config));
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(20 + 1e-9);
  });

  it('el riskPerTrade del RiskConfig no manda: el presupuesto del peor caso es worstCaseRiskPct', () => {
    const withDefaultRisk = buildDcaPlan(longInput({ capital: 1000 }));
    const withLowRisk = buildDcaPlan(longInput({ capital: 1000 }), LEGACY_CONFIG, { ...defaultRiskConfig, riskPerTrade: 0.01 });
    expect(withLowRisk).toEqual(withDefaultRisk);
  });
});

describe('buildDcaPlan: velas inválidas (invalid_input)', () => {
  const rejectedAsInvalid = (input: DcaInput) => expect(buildDcaPlan(input)).toMatchObject({ status: 'rejected', code: 'invalid_input' });
  const replaceAt = (bars: readonly DcaBar[], index: number, patch: Partial<DcaBar>): DcaBar[] =>
    bars.map((bar, i) => (i === index ? { ...bar, ...patch } : bar));

  it('un valor no finito en cualquier campo de una vela de 1h o de 4h se rechaza', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    for (const field of ['open', 'high', 'low', 'close', 'openTime'] as const) {
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 100, { [field]: bad }) }));
        rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 40, { [field]: bad }) }));
      }
    }
  });

  it('una vela con low mayor que open o que close se rechaza', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 50, { low: h[50]!.open + 1 }) }));
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 50, { low: h[50]!.close + 1, high: h[50]!.close + 5 }) }));
    rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 20, { low: f[20]!.open + 1 }) }));
  });

  it('una vela con high menor que open o que close se rechaza', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 50, { high: h[50]!.open - 1 }) }));
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 50, { high: h[50]!.close - 1, low: h[50]!.close - 5 }) }));
    rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 20, { high: f[20]!.close - 1 }) }));
  });

  it('velas que no avanzan en el tiempo (repetida o desordenada) se rechazan', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 60, { openTime: h[59]!.openTime }) }));
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 60, { openTime: h[59]!.openTime - HOUR_MS }) }));
    rejectedAsInvalid(longInput({ candles1h: [...h.slice(0, 10), h[11]!, h[10]!, ...h.slice(12)] }));
    rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 30, { openTime: f[29]!.openTime }) }));
    rejectedAsInvalid(longInput({ candles4h: [...f.slice(0, 10), f[11]!, f[10]!, ...f.slice(12)] }));
  });

  it('un hueco o una separación distinta del intervalo se rechaza', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    // Hueco de una hora entre dos velas de 1h (se saca una vela del medio).
    rejectedAsInvalid(longInput({ candles1h: [...h.slice(0, 100), ...h.slice(101)] }));
    // Separación de 30 minutos.
    rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 100, { openTime: h[100]!.openTime + HOUR_MS / 2 }) }));
    // Hueco de una vela de 4h.
    rejectedAsInvalid(longInput({ candles4h: [...f.slice(0, 50), ...f.slice(51)] }));
    // 4h separadas de a 1h en vez de a 4h.
    rejectedAsInvalid(longInput({ candles4h: f.map((bar, i) => ({ ...bar, openTime: END_1H - HOUR_MS * (f.length - i) })) }));
  });

  it('un hueco solo en las velas más viejas también se rechaza', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    rejectedAsInvalid(longInput({ candles1h: [h[0]!, ...h.slice(2)] }));
  });

  it('velas de 4h que terminan una hora o una vela de 4h después de la última de 1h se rechazan', () => {
    rejectedAsInvalid(longInput({ candles4h: fourHourSeries({ endTime: END_1H + HOUR_MS }) }));
    rejectedAsInvalid(longInput({ candles4h: fourHourSeries({ endTime: END_1H + FOUR_HOURS_MS }) }));
    rejectedAsInvalid(shortInput({ candles4h: mirror(fourHourSeries({ endTime: END_1H + FOUR_HOURS_MS })) }));
  });

  it('el motivo de cada rechazo no está vacío', () => {
    const result = buildDcaPlan(longInput({ candles4h: fourHourSeries({ endTime: END_1H + FOUR_HOURS_MS }) }));
    expect(result.status === 'rejected' && result.reason.length > 0).toBe(true);
  });

  it('una vela de 4h que termina exactamente al cierre de la última de 1h es válida', () => {
    const exact = fourHourSeries({ endTime: END_1H });
    const last = exact[exact.length - 1]!;
    expect(last.openTime + FOUR_HOURS_MS).toBe(END_1H);
    expect(buildDcaPlan(longInput({ candles4h: exact })).status).toBe('plan');
  });

  it('4h que terminan hasta 3 horas antes del cierre de la última de 1h son válidas (es la última 4h cerrada)', () => {
    // Última 1h termina 1 h después de la 4h (301 velas): la 4h más reciente cerrada terminó a END_1H.
    const bars1h = hourlySeries({ pullbackBars: 6, count: 301 });
    expect(buildDcaPlan(longInput({ candles1h: bars1h, candles4h: fourHourSeries({ endTime: END_1H }) })).status).toBe('plan');
  });

  it('una 4h vieja (terminó 4 h o más antes del cierre de la última de 1h) da invalid_input', () => {
    // Termina exactamente 4 h antes: ya había una 4h más nueva cerrada.
    expect(buildDcaPlan(longInput({ candles4h: fourHourSeries({ endTime: END_1H - FOUR_HOURS_MS }) }))).toMatchObject({ status: 'rejected', code: 'invalid_input' });
    // Con una 1h de más, la 4h que termina en END_1H es la vieja: termina 4 h antes del cierre de la 1h.
    const bars1h = hourlySeries({ pullbackBars: 6, count: 304 });
    expect(buildDcaPlan(longInput({ candles1h: bars1h, candles4h: fourHourSeries({ endTime: END_1H }) }))).toMatchObject({
      status: 'rejected',
      code: 'invalid_input',
    });
  });

  it('el motivo distingue 4h del futuro de 4h vieja', () => {
    const future = buildDcaPlan(longInput({ candles4h: fourHourSeries({ endTime: END_1H + FOUR_HOURS_MS }) }));
    const old = buildDcaPlan(longInput({ candles4h: fourHourSeries({ endTime: END_1H - FOUR_HOURS_MS }) }));
    if (future.status !== 'rejected' || old.status !== 'rejected') throw new Error('se esperaban dos rechazos');
    expect(future.reason).not.toBe(old.reason);
    expect(future.reason).toContain('futuro');
    expect(old.reason).toContain('vieja');
  });

  it('velas con openTime desalineado a su intervalo se rechazan aunque estén bien separadas', () => {
    const shift = (bars: readonly DcaBar[], ms: number): DcaBar[] => bars.map((b) => ({ ...b, openTime: b.openTime + ms }));
    // 1h corridas 30 minutos (la 4h sigue terminando dentro de la última hora).
    rejectedAsInvalid(longInput({ candles1h: shift(hourlySeries({ pullbackBars: 6 }), HOUR_MS / 2) }));
    // 1h corridas 1 ms.
    rejectedAsInvalid(longInput({ candles1h: shift(hourlySeries({ pullbackBars: 6 }), 1) }));
    // 4h corridas una hora, con una 1h más para que el fin de la 4h siga siendo "la última cerrada".
    rejectedAsInvalid(longInput({ candles1h: hourlySeries({ pullbackBars: 6, count: 301 }), candles4h: shift(fourHourSeries(), HOUR_MS) }));
  });

  it('precios menores o iguales a cero en una vela se rechazan (1h y 4h)', () => {
    const h = hourlySeries({ pullbackBars: 6 });
    const f = fourHourSeries();
    for (const bad of [0, -1]) {
      rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 100, { low: bad }) }));
      rejectedAsInvalid(longInput({ candles1h: replaceAt(h, 100, { open: bad, low: bad }) }));
      rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 40, { low: bad }) }));
      rejectedAsInvalid(longInput({ candles4h: replaceAt(f, 40, { close: bad, low: bad }) }));
    }
  });

  it('con 4h alineadas el flat también es válido, y sin velas no lanza', () => {
    expect(buildDcaPlan(longInput({ candles4h: flatFourHourSeries(144.7 + 0.5) })).status).toBe('plan');
    expect(() => buildDcaPlan(longInput({ candles1h: [], candles4h: [] }))).not.toThrow();
    expect(() => buildDcaPlan(shortInput({ candles1h: [], candles4h: [] }))).not.toThrow();
  });
});

describe('buildDcaPlan: modelo de márgenes de Binance (B1)', () => {
  const fee = defaultRiskConfig.takerFeeRate;
  const slippage = defaultRiskConfig.slippageRate;
  const floorStep = (value: number, step: number) => Math.floor(value / step + 1e-9) * step;
  const ceilTick = (value: number, tick: number) => Math.ceil(value / tick - 1e-9) * tick;
  const floorTick = (value: number, tick: number) => Math.floor(value / tick + 1e-9) * tick;

  /** El stop que arma la app desde el campo: entrada x (1 -/+ Stop Loss %), al tick hacia afuera. */
  function binanceStop(plan: DcaPlan, filters: SymbolFilters): number {
    return plan.side === 'long'
      ? floorTick(plan.entryPrice * (1 - plan.binance.stopLossPct), filters.tickSize)
      : ceilTick(plan.entryPrice * (1 + plan.binance.stopLossPct), filters.tickSize);
  }

  /** Lo que haría Binance con SOLO los campos del bloque `plan.binance` (y la entrada y el apalancamiento). */
  function binanceOrders(plan: DcaPlan, filters: SymbolFilters) {
    const { baseOrderMargin, dcaOrderMargin, maxDcaOrders, dcaOrderAmountMultiplier, priceDeviation, leverage } = plan.binance;
    const sign = plan.side === 'long' ? -1 : 1;
    return Array.from({ length: maxDcaOrders + 1 }, (_, k) => {
      const margin = k === 0 ? baseOrderMargin : dcaOrderMargin * dcaOrderAmountMultiplier ** (k - 1);
      // La base (k = 0) va a mercado con el deslizamiento en contra; las DCA, a k desviaciones.
      const exact = plan.entryPrice * (1 + (k === 0 ? -sign * slippage : sign * k * priceDeviation));
      // Tick en contra: el long redondea hacia arriba (más cerca de la entrada), el short hacia abajo.
      const price = plan.side === 'long' ? ceilTick(exact, filters.tickSize) : floorTick(exact, filters.tickSize);
      const quantity = floorStep((margin * leverage) / price, filters.stepSize);
      return { margin, price, quantity };
    });
  }

  const capitals = [45, 60, 80, 100, 131.5, 150, 200, 350, 607, 1000];
  for (const [name, make] of [
    ['long', longInput],
    ['short', shortInput],
  ] as const) {
    it(`${name}: pérdida recalculada con margen·apalancamiento/precio y comisiones, órdenes reconstruidas desde plan.binance y mínimos`, () => {
      const ns = new Set<number>();
      for (const capital of capitals) {
        const result = buildDcaPlan(make({ capital }));
        if (result.status !== 'plan') continue;
        const plan = result.plan;
        ns.add(plan.dcaOrderCount);
        const label = `${name} capital ${capital} n=${plan.dcaOrderCount}`;
        const budget = capital * 0.05;

        // Pérdida recalculada por fuera: margen × apalancamiento / precio, con comisión de entrada y de salida.
        const stopFill = plan.stopPrice * (1 + (plan.side === 'long' ? -slippage : slippage));
        const recomputed = plan.orders.reduce((sum, o) => {
          const quantity = (o.margin * plan.leverage) / o.price;
          return sum + quantity * (Math.abs(o.price - stopFill) + fee * (o.price + stopFill));
        }, 0);
        expect(plan.maxLossUsdt, label).toBeCloseTo(recomputed, 6);
        expect(plan.maxLossUsdt, label).toBeLessThanOrEqual(budget + 1e-9);
        expect(plan.totalMargin, label).toBeLessThanOrEqual(capital);

        // Márgenes: base y DCA 1 como el bloque; DCA k = DCA 1 × 1,5^(k−1).
        expect(plan.orders[0]!.margin, label).toBeCloseTo(plan.binance.baseOrderMargin, 9);
        plan.orders.slice(1).forEach((o) => {
          expect(o.margin, label).toBeCloseTo(plan.binance.dcaOrderMargin * 1.5 ** (o.index - 1), 6);
        });
        // Base y DCA 1 a 2 decimales.
        expect(isMultipleOf(plan.binance.baseOrderMargin, 0.01), label).toBe(true);
        expect(isMultipleOf(plan.binance.dcaOrderMargin, 0.01), label).toBe(true);

        // Cantidades = floor_step(margen·apalancamiento/precio).
        plan.orders.forEach((o) => {
          expect(o.quantity, `${label} k=${o.index}`).toBeCloseTo(floorStep((o.margin * plan.leverage) / o.price, solFilters.stepSize), 9);
        });

        // Reconstrucción desde plan.binance: mismas órdenes, pérdida <= 5% y cada orden cumple los mínimos.
        const rebuilt = binanceOrders(plan, solFilters);
        expect(rebuilt, label).toHaveLength(plan.orders.length);
        // El stop se reconstruye desde el campo Stop Loss %: tiene que ser el que informa el plan.
        const appStop = binanceStop(plan, solFilters);
        expect(appStop, label).toBeCloseTo(plan.stopPrice, 6);
        const rebuiltLoss = rebuilt.reduce((sum, o) => sum + o.quantity * (Math.abs(o.price - appStop) + fee * (o.price + appStop)), 0);
        expect(rebuiltLoss, label).toBeLessThanOrEqual(budget + 1e-9);
        rebuilt.forEach((o, k) => {
          expect(o.price, `${label} k=${k}`).toBeCloseTo(plan.orders[k]!.price, 6);
          expect(o.quantity, `${label} k=${k}`).toBeCloseTo(plan.orders[k]!.quantity, 6);
          expect(o.quantity, `${label} k=${k}`).toBeGreaterThanOrEqual(solFilters.minQty);
          expect(o.quantity * o.price, `${label} k=${k}`).toBeGreaterThanOrEqual(solFilters.minNotional);
        });
      }
      expect(ns.size, 'tiene que cubrir varios n').toBeGreaterThanOrEqual(3);
    });
  }

  it('repro de QA: capital 131,5 long en SOL da n=4 (no 5) y pérdida ≈ 6,55 <= 6,575', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 131.5 })));
    expect(plan.dcaOrderCount).toBe(4);
    expect(plan.maxLossUsdt).toBeCloseTo(6.55, 1);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(6.575);
    expect(plan.dcaOrderCountLimit?.reason).toContain('Con 5 órdenes');
  });

  it('short con capital 131,5: la pérdida máxima tampoco pasa del 5% (el espejo tiene otra geometría, n puede diferir)', () => {
    const plan = expectPlan(buildDcaPlan(shortInput({ capital: 131.5 })));
    expect(plan.dcaOrderCount).toBeGreaterThanOrEqual(2);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(6.575);
  });

  it('con comisiones en 0 la pérdida del plan es menor que con las comisiones por defecto', () => {
    const base = expectPlan(buildDcaPlan(longInput({ capital: 1000 })));
    const free = expectPlan(buildDcaPlan(longInput({ capital: 1000 }), LEGACY_CONFIG, { ...defaultRiskConfig, takerFeeRate: 0 }));
    expect(free.maxLossUsdt).toBeLessThan(base.maxLossUsdt);
  });
});

describe('buildDcaPlan: márgenes redondeados contra el mínimo del par (B2)', () => {
  // Par con step 0,0001: antes el margen se redondeaba hacia abajo y la orden base quedaba apenas bajo minNotional.
  const fineStep: SymbolFilters = { ...solFilters, stepSize: 0.0001, stepDecimals: 4, tickSize: 0.0001, tickDecimals: 4, minQty: 0.0001 };
  const floorStep = (value: number, step: number) => Math.floor(value / step + 1e-9) * step;

  it('ningún margen redondeado × apalancamiento queda bajo minNotional, en un barrido de capitales cerca de 30,71', () => {
    let plans = 0;
    for (let cents = 2000; cents <= 4500; cents += 7) {
      const capital = cents / 100;
      for (const stopLevel of [153.45, 150.5, 147.59]) {
        const result = buildDcaPlan(longInput({ capital, filters: fineStep, candles4h: flatFourHourSeries(stopLevel) }));
        if (result.status !== 'plan') continue;
        plans++;
        const plan = result.plan;
        const label = `capital ${capital} stop ${stopLevel} n=${plan.dcaOrderCount} x${plan.leverage}`;
        plan.orders.forEach((o) => {
          expect(o.margin * plan.leverage, `${label} k=${o.index}`).toBeGreaterThanOrEqual(fineStep.minNotional - 1e-9);
          const quantity = floorStep((o.margin * plan.leverage) / o.price, fineStep.stepSize);
          expect(quantity * o.price, `${label} k=${o.index}`).toBeGreaterThanOrEqual(fineStep.minNotional - 1e-9);
        });
        expect(plan.maxLossUsdt, label).toBeLessThanOrEqual(capital * 0.05 + 1e-9);
        expect(plan.totalMargin, label).toBeLessThanOrEqual(capital);
      }
    }
    expect(plans).toBeGreaterThan(50);
  });

  it('con capital 30,71 y step fino no hay una orden bajo el mínimo: o hay plan que cumple, o rechazo min_notional', () => {
    for (const stopLevel of [153.45, 150.5, 144.7 + 0.5]) {
      const result = buildDcaPlan(longInput({ capital: 30.71, filters: fineStep, candles4h: flatFourHourSeries(stopLevel) }));
      if (result.status === 'plan') {
        result.plan.orders.forEach((o) => expect(o.notional).toBeGreaterThanOrEqual(fineStep.minNotional));
      } else {
        expect(result).toMatchObject({ status: 'rejected', code: 'min_notional' });
      }
    }
  });
});

describe('buildDcaPlan: campos de porcentaje y presupuesto de riesgo', () => {
  it.each([2, 4, 6])('con fieldPctDecimals %i, la desviación y el Stop Loss % son múltiplos de 10^-%i (long y short)', (decimals) => {
    const config = legacyConfig({ fieldPctDecimals: decimals });
    const step = 10 ** -decimals;
    for (const input of [longInput({ capital: 1000 }), shortInput({ capital: 1000 })]) {
      const plan = expectPlan(buildDcaPlan(input, config));
      expect(isMultipleOf(plan.binance.priceDeviation, step), `desviación ${plan.binance.priceDeviation}`).toBe(true);
      expect(isMultipleOf(plan.binance.stopLossPct, step), `stop ${plan.binance.stopLossPct}`).toBe(true);
      expect(plan.binance.priceDeviation).toBeGreaterThan(0);
      // La desviación es el ATR / entrada al más cercano; el Stop Loss % nunca pasa de la distancia real.
      expect(Math.abs(plan.binance.priceDeviation - plan.context.atr / plan.entryPrice)).toBeLessThanOrEqual(step / 2 + 1e-12);
      expect(plan.binance.stopLossPct).toBeLessThanOrEqual(Math.abs(plan.entryPrice - plan.stopPrice) / plan.entryPrice + 1e-12);
    }
  });

  it('con 6 decimales los campos son más finos que con 4 (0,006231 y 0,071543 en el long)', () => {
    const plan = expectPlan(buildDcaPlan(longInput({ capital: 1000 }), legacyConfig({ fieldPctDecimals: 6 })));
    expect(plan.binance.priceDeviation).toBe(0.006231);
    expect(plan.binance.stopLossPct).toBe(0.071543);
  });

  it('el Stop Loss % es <= la distancia real y >= (n + 0,5) ATR / entrada, en varios capitales y lados', () => {
    let plans = 0;
    for (const make of [longInput, shortInput]) {
      for (let capital = 40; capital <= 1200; capital += 37) {
        const result = buildDcaPlan(make({ capital }));
        if (result.status !== 'plan') continue;
        plans++;
        const plan = result.plan;
        const label = `${plan.side} capital ${capital} n=${plan.dcaOrderCount}`;
        const distance = Math.abs(plan.entryPrice - plan.stopPrice) / plan.entryPrice;
        expect(plan.binance.stopLossPct, label).toBeLessThanOrEqual(distance + 1e-12);
        expect(plan.binance.stopLossPct, label).toBeGreaterThanOrEqual(((plan.dcaOrderCount + 0.5) * plan.context.atr) / plan.entryPrice - 1e-12);
      }
    }
    expect(plans).toBeGreaterThan(20);
  });

  it('la pérdida máxima no pasa del 5% en una malla de capitales y lados, reconstruyendo las órdenes desde plan.binance', () => {
    const fee = defaultRiskConfig.takerFeeRate;
    let plans = 0;
    for (const make of [longInput, shortInput]) {
      const capitals = [...Array.from({ length: 60 }, (_, i) => 30 + i * 19), 607, 131.5];
      for (const capital of capitals) {
        const result = buildDcaPlan(make({ capital }));
        if (result.status !== 'plan') continue;
        plans++;
        const plan = result.plan;
        const b = plan.binance;
        const sign = plan.side === 'long' ? -1 : 1;
        const label = `${plan.side} capital ${capital} n=${plan.dcaOrderCount}`;
        // Lo que arma la app con SOLO los campos del bloque: stop desde el %, precios al tick en contra, cantidad al step hacia abajo.
        const tick = solFilters.tickSize;
        const stop =
          plan.side === 'long'
            ? Math.floor(plan.entryPrice * (1 - b.stopLossPct) / tick + 1e-9) * tick
            : Math.ceil(plan.entryPrice * (1 + b.stopLossPct) / tick - 1e-9) * tick;
        let loss = 0;
        let margin = 0;
        for (let k = 0; k <= b.maxDcaOrders; k++) {
          const orderMargin = k === 0 ? b.baseOrderMargin : b.dcaOrderMargin * b.dcaOrderAmountMultiplier ** (k - 1);
          const exact = plan.entryPrice * (1 + sign * k * b.priceDeviation);
          const price = k === 0 ? plan.entryPrice : plan.side === 'long' ? Math.ceil(exact / tick - 1e-9) * tick : Math.floor(exact / tick + 1e-9) * tick;
          const quantity = Math.floor((orderMargin * b.leverage) / price / solFilters.stepSize + 1e-9) * solFilters.stepSize;
          loss += quantity * (Math.abs(price - stop) + fee * (price + stop));
          margin += orderMargin;
        }
        expect(loss, label).toBeLessThanOrEqual(0.05 * capital + 1e-9);
        expect(margin, label).toBeLessThanOrEqual(capital + 1e-9);
        expect(plan.maxLossUsdt, label).toBeLessThanOrEqual(0.05 * capital + 1e-9);
      }
    }
    expect(plans).toBeGreaterThan(80);
  });

  it('short en SOL con capital 607: pérdida máxima <= 5% (30,35) y margen total dentro del capital', () => {
    const plan = expectPlan(buildDcaPlan(shortInput({ capital: 607 })));
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(0.05 * 607 + 1e-9);
    expect(plan.totalMargin).toBeLessThanOrEqual(607);
    expect(plan.stopPrice).toBeGreaterThan(plan.entryPrice);
  });

  it('rechaza con risk_budget si subir los márgenes al mínimo del par rompe el presupuesto del peor caso', () => {
    // Capital 6,05 con minNotional 5 (con el deslizamiento de TB-12 el 5,76 de antes ya cae en min_notional; 6,05 es el único
    // capital de 0,01 en 0,01 entre 5 y 80 que da risk_budget con estas velas): la base y la DCA 1 hay que subirlas al techo
    // para llegar al mínimo y el peor caso pasa del 5%.
    const filters: SymbolFilters = { ...solFilters, stepSize: 0.001, stepDecimals: 3, minQty: 0.001 };
    const result = buildDcaPlan(longInput({ capital: 6.05, filters, candles4h: flatFourHourSeries(153.45) }));
    expect(result).toMatchObject({ status: 'rejected', code: 'risk_budget' });
    if (result.status === 'rejected') expect(result.reason).toContain('Con 2 órdenes');
  });
});

describe('buildDcaPlan: ejemplo de capital chico (entrada 151,59, stop 147,09)', () => {
  /** Mismas velas de 1h, desplazadas para entrar en 151,59 con ATR ≈ 0,64, y 4h planas con stop en 147,09. */
  function smallInput(capital: number): DcaInput {
    const candles1h = hourlySeries({ pullbackBars: 6, wick: 0.13 }).map((b) => ({
      openTime: b.openTime,
      open: b.open - 4.26,
      high: b.high - 4.26,
      low: b.low - 4.26,
      close: b.close - 4.26,
    }));
    return { regime: 'tendencia_alcista', dailyTrend: 'alcista', candles1h, candles4h: flatFourHourSeries(147.59), capital, filters: solFilters };
  }

  it('con 20 USDT da n=2, apalancamiento 2x y pérdida máxima cerca de 1 sin pasarla', () => {
    const plan = expectPlan(buildDcaPlan(smallInput(20)));
    expect(plan.entryPrice).toBe(151.59);
    // Stop crudo 147,09: 4,50 / 151,59 = 0,02968 -> 0,0296 hacia adentro -> 147,1027 -> 147,10 al tick.
    expect(plan.binance.stopLossPct).toBe(0.0296);
    expect(plan.stopPrice).toBe(147.1);
    expect(plan.context.atr).toBeCloseTo(0.636, 1);
    expect(plan.dcaOrderCount).toBe(2);
    expect(plan.leverage).toBe(2);
    expect(plan.maxLossUsdt).toBeCloseTo(0.99, 1);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(1);
    expect(plan.totalMargin).toBeLessThanOrEqual(20);
  });

  it('con 200 USDT da n=5', () => {
    const plan = expectPlan(buildDcaPlan(smallInput(200)));
    expect(plan.dcaOrderCount).toBe(5);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(10);
  });
});

describe('buildDcaPlan (TB-32): filtro de tendencia diaria', () => {
  it('long: con tendencia alcista hay plan', () => {
    expect(buildPlan(longInput({ dailyTrend: 'alcista' })).status).toBe('plan');
  });

  it('long: con tendencia bajista, no_entry daily_trend_against con motivo', () => {
    const result = buildPlan(longInput({ dailyTrend: 'bajista' }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'daily_trend_against' });
    expect('reason' in result && result.reason).toMatch(/bajista/);
  });

  it('long: sin tendencia, no_entry daily_trend_none con motivo', () => {
    const result = buildPlan(longInput({ dailyTrend: 'ninguna' }));
    expect(result).toMatchObject({ status: 'no_entry', code: 'daily_trend_none' });
    expect('reason' in result && result.reason).toMatch(/tendencia diaria/);
  });

  it('short: con tendencia bajista hay plan', () => {
    expect(buildPlan(shortInput({ dailyTrend: 'bajista' })).status).toBe('plan');
  });

  it('short: con tendencia alcista, no_entry daily_trend_against', () => {
    expect(buildPlan(shortInput({ dailyTrend: 'alcista' }))).toMatchObject({ status: 'no_entry', code: 'daily_trend_against' });
  });

  it('short: sin tendencia, no_entry daily_trend_none', () => {
    expect(buildPlan(shortInput({ dailyTrend: 'ninguna' }))).toMatchObject({ status: 'no_entry', code: 'daily_trend_none' });
  });

  it('sin lectura válida de la tendencia diaria (sin_datos): no_entry daily_trend_no_data, distinto de daily_trend_none', () => {
    expect(buildPlan(longInput({ dailyTrend: 'sin_datos' }))).toMatchObject({ status: 'no_entry', code: 'daily_trend_no_data' });
    expect(buildPlan(shortInput({ dailyTrend: 'sin_datos' }))).toMatchObject({ status: 'no_entry', code: 'daily_trend_no_data' });
  });

  it('el filtro se mira con el retroceso ya encontrado: sin retroceso sale no_pullback y sin velas insufficient_candles, no daily_trend_*', () => {
    const noPullback = buildPlan(longInput({ dailyTrend: 'ninguna', candles1h: hourlySeries({ pullbackBars: 0 }) }));
    expect(noPullback).toMatchObject({ status: 'no_entry', code: 'no_pullback' });
    expect(buildPlan(longInput({ dailyTrend: 'ninguna', candles1h: [], candles4h: [] }))).toMatchObject({ status: 'rejected', code: 'insufficient_candles' });
  });

  it.each(['bajista', 'ninguna', 'sin_datos'] as const)('con dailyTrendFilter apagado el long ignora la tendencia diaria (%s) y arma el mismo plan', (dailyTrend) => {
    const off = parseDcaConfig({ dailyTrendFilter: false });
    expect(buildPlan(longInput({ dailyTrend }), off)).toEqual(buildPlan(longInput({ dailyTrend: 'alcista' }), off));
    expect(buildPlan(longInput({ dailyTrend }), off).status).toBe('plan');
  });

  it('con dailyTrendFilter apagado el short tampoco mira la tendencia diaria', () => {
    expect(buildPlan(shortInput({ dailyTrend: 'alcista' }), parseDcaConfig({ dailyTrendFilter: false })).status).toBe('plan');
  });

  it('con régimen que no es de tendencia sigue saliendo regime_not_trending, aunque la tendencia diaria acompañe', () => {
    expect(buildPlan(longInput({ regime: 'lateral', dailyTrend: 'alcista' }))).toMatchObject({ status: 'no_entry', code: 'regime_not_trending' });
  });
});

describe('buildDcaPlan (TB-32): cantidad de órdenes DCA de 1 a 2', () => {
  const exactly = (n: number): DcaConfig => parseDcaConfig({ minDcaOrders: n, maxDcaOrders: n });

  it('los valores por defecto son 2 órdenes fijas: mínimo 2 y máximo 2 (TB-32)', () => {
    expect(defaultDcaConfig).toMatchObject({ minDcaOrders: 2, maxDcaOrders: 2 });
  });

  it('con capital de sobra y la configuración por defecto elige 2 y dcaOrderCountLimit es null (es el máximo)', () => {
    const plan = expectPlan(buildPlan(longInput({ capital: 200 })));
    expect(plan.dcaOrderCount).toBe(2);
    expect(plan.dcaOrderCountLimit).toBeNull();
  });

  it('con la configuración por defecto nunca pasa de 2, ni con mucho capital', () => {
    expect(expectPlan(buildPlan(longInput({ capital: 5000 }))).dcaOrderCount).toBe(2);
  });

  it.each([1, 2])('con exactamente %i órdenes DCA el plan tiene la base y esas órdenes', (n) => {
    const plan = expectPlan(buildPlan(longInput({ capital: 200 }), exactly(n)));
    expect(plan.dcaOrderCount).toBe(n);
    expect(plan.orders).toHaveLength(n + 1);
    expect(plan.orders.map((o) => o.kind)).toEqual(['base', ...Array.from({ length: n }, () => 'dca')]);
    expect(plan.binance.maxDcaOrders).toBe(n);
    expect(plan.maxLossUsdt).toBeLessThanOrEqual(200 * defaultDcaConfig.worstCaseRiskPct + 1e-9);
  });

  it('elige la mayor cantidad que cumple: con capital justo para 1 pero no para 2 devuelve 1 y explica por qué no 2', () => {
    const plan = expectPlan(buildPlan(tightStopInput(10, 147.59), parseDcaConfig({ minDcaOrders: 1, maxDcaOrders: 2 })));
    expect(plan.dcaOrderCount).toBe(1);
    expect(plan.dcaOrderCountLimit).toMatchObject({ code: 'min_notional' });
  });

  it.each(['long', 'short'] as const)('barrido de capital en %s con 1 y 2 órdenes exactas: la cantidad es la pedida, el peor caso no pasa de 5% y el stop está a 3% o más', (side) => {
    for (const n of [1, 2]) {
      for (const capital of [10, 25, 50, 100, 200, 500, 1000, 5000]) {
        const input = side === 'long' ? longInput({ capital }) : shortInput({ capital });
        const result = buildPlan(input, exactly(n));
        const label = `${side} n=${n} capital=${capital}`;
        if (result.status !== 'plan') {
          // Si no hay plan, tiene que ser un rechazo con motivo, nunca un plan a medias.
          expect(result.status, label).toBe('rejected');
          continue;
        }
        const plan = result.plan;
        expect(plan.dcaOrderCount, label).toBe(n);
        expect(plan.orders, label).toHaveLength(n + 1);
        expect(plan.maxLossUsdt, label).toBeLessThanOrEqual(0.05 * capital + 1e-9);
        expect(Math.abs(plan.stopPrice - plan.entryPrice) / plan.entryPrice, label).toBeGreaterThanOrEqual(0.03 - 1e-9);
      }
    }
  });

  it('rechaza una configuración con el mínimo mayor que el máximo', () => {
    expect(() => parseDcaConfig({ minDcaOrders: 2, maxDcaOrders: 1 })).toThrow(/minDcaOrders/);
  });
});

/** 1h con retroceso y confirmación (entrada 151,59, ATR ≈ 0,64) y 4h planas con la EMA50 en `ema4h` (por defecto 149,5: la regla da un stop a ~1,4% de la entrada). */
function tightStopInput(capital: number, ema4h = 149.5): DcaInput {
  const candles1h = hourlySeries({ pullbackBars: 6, wick: 0.13 }).map((b) => ({
    openTime: b.openTime,
    open: b.open - 4.26,
    high: b.high - 4.26,
    low: b.low - 4.26,
    close: b.close - 4.26,
  }));
  return { regime: 'tendencia_alcista', dailyTrend: 'alcista', candles1h, candles4h: flatFourHourSeries(ema4h), capital, filters: solFilters };
}

describe('buildDcaPlan (TB-32): stop a 3% o más de la entrada', () => {
  const noMinimum = parseDcaConfig({ minDcaOrders: 1, maxDcaOrders: 1, minStopDistancePct: 0 });
  const withMinimum = parseDcaConfig({ minDcaOrders: 1, maxDcaOrders: 1 });

  it('por defecto el mínimo es 3%', () => {
    expect(defaultDcaConfig.minStopDistancePct).toBe(0.03);
  });

  it('un stop de la regla a ~1% se aleja hasta 3%: Stop Loss % 0.03 y el precio del stop 3% bajo la entrada (long)', () => {
    const plan = expectPlan(buildPlan(tightStopInput(20), withMinimum));
    expect(plan.entryPrice).toBe(151.59);
    expect(plan.binance.stopLossPct).toBe(0.03);
    expect(plan.stopPrice).toBe(147.04); // 151,59 × 0,97 = 147,0423 -> 147,04 (hacia afuera)
    expect((plan.entryPrice - plan.stopPrice) / plan.entryPrice).toBeGreaterThanOrEqual(0.03);
  });

  it('sin el mínimo, el mismo caso deja el stop de la regla (~1,7%)', () => {
    const plan = expectPlan(buildPlan(tightStopInput(20), noMinimum));
    expect(plan.binance.stopLossPct).toBeLessThan(0.02);
    expect(plan.stopPrice).toBeGreaterThan(148.5);
  });

  it('el riesgo sigue en 2%: la posición sale más chica con el stop alejado', () => {
    const near = expectPlan(buildPlan(tightStopInput(20), noMinimum));
    const far = expectPlan(buildPlan(tightStopInput(20), withMinimum));
    expect(far.totalNotional).toBeLessThan(near.totalNotional * 0.6);
    expect(far.maxLossUsdt).toBeLessThanOrEqual(20 * defaultDcaConfig.worstCaseRiskPct + 1e-9);
  });

  it('short: el stop se aleja hasta 3% por encima de la entrada', () => {
    const long = tightStopInput(20);
    const short: DcaInput = {
      ...long,
      regime: 'tendencia_bajista',
      dailyTrend: 'bajista',
      candles1h: mirror(long.candles1h),
      candles4h: mirror(long.candles4h),
    };
    const plan = expectPlan(buildPlan(short, withMinimum));
    expect(plan.binance.stopLossPct).toBe(0.03);
    expect((plan.stopPrice - plan.entryPrice) / plan.entryPrice).toBeGreaterThanOrEqual(0.03);
  });

  it('un stop de la regla que ya está a más de 3% no se acerca', () => {
    const wide = expectPlan(buildPlan(longInput({ capital: 200 }), withMinimum));
    const legacy = expectPlan(buildPlan(longInput({ capital: 200 }), noMinimum));
    expect(wide.binance.stopLossPct).toBeGreaterThan(0.03);
    expect(wide.binance.stopLossPct).toBe(legacy.binance.stopLossPct);
    expect(wide.stopPrice).toBe(legacy.stopPrice);
  });

  it('si con el stop alejado la posición no llega a los mínimos del par, se rechaza (min_notional) aunque con el stop cercano hubiera plan', () => {
    expect(buildPlan(tightStopInput(5), noMinimum).status).toBe('plan');
    expect(buildPlan(tightStopInput(5), withMinimum)).toMatchObject({ status: 'rejected', code: 'min_notional' });
  });

  it('el mínimo se redondea hacia afuera al paso del campo (con 2 decimales de porcentaje, 3,3% da 0,034)', () => {
    const config = parseDcaConfig({ minDcaOrders: 1, maxDcaOrders: 1, minStopDistancePct: 0.0331, fieldPctDecimals: 3 });
    expect(expectPlan(buildPlan(tightStopInput(20), config)).binance.stopLossPct).toBe(0.034);
  });

  it('rechaza un mínimo negativo o mayor a 20%', () => {
    expect(() => parseDcaConfig({ minStopDistancePct: -0.01 })).toThrow();
    expect(() => parseDcaConfig({ minStopDistancePct: 0.21 })).toThrow();
  });
});

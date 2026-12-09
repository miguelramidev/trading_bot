// Prueba calculatePositionSize (tamaño de posición y apalancamiento según el stop, TB-11): ejemplos resueltos a mano,
// redondeo al step sin errores de coma flotante, cada rechazo con su código y que nunca lance excepciones.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig, parseRiskConfig, type RiskConfig } from '../config/risk.js';
import type { SymbolFilters } from '../exchange/types.js';
import { calculatePositionSize, type PositionSizeInput, type PositionSizeSuccess } from './position-size.js';

const filters: SymbolFilters = {
  symbol: 'TESTUSDT',
  tickSize: 0.01,
  tickDecimals: 2,
  stepSize: 0.001,
  stepDecimals: 3,
  minQty: 0.001,
  minNotional: 5,
};

function input(overrides: Partial<PositionSizeInput> = {}): PositionSizeInput {
  return {
    capital: 20,
    entry: 100,
    stop: 99,
    side: 'long',
    filters,
    config: defaultRiskConfig,
    ...overrides,
  };
}

function withConfig(overrides: Partial<RiskConfig>): RiskConfig {
  return { ...defaultRiskConfig, ...overrides };
}

function expectOk(result: ReturnType<typeof calculatePositionSize>): PositionSizeSuccess {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`rechazo inesperado: ${result.code} ${result.reason}`);
  return result;
}

describe('calculatePositionSize: ejemplos resueltos', () => {
  it('largo del ticket: capital 20, 2%, entrada 100, stop 99', () => {
    const r = expectOk(calculatePositionSize(input()));
    expect(r.quantity).toBe(0.363);
    expect(r.notional).toBeCloseTo(36.3, 8);
    expect(r.leverage).toBe(2);
    expect(r.margin).toBeCloseTo(18.15, 8);
    expect(r.riskUsdt).toBeCloseTo(0.3991185, 8);
    expect(r.riskUsdt).toBeLessThanOrEqual(0.4);
    expect(r.liquidationPrice).toBe(50.51);
  });

  it('corto con stop 101', () => {
    const r = expectOk(calculatePositionSize(input({ side: 'short', stop: 101 })));
    expect(r.quantity).toBe(0.363);
    expect(r.leverage).toBe(2);
    expect(r.liquidationPrice).toBe(148.51);
  });

  it('largo con stop 99.5 pide 4x y liquida en 75.76', () => {
    const r = expectOk(calculatePositionSize(input({ stop: 99.5 })));
    expect(r.quantity).toBe(0.666);
    expect(r.leverage).toBe(4);
    expect(r.liquidationPrice).toBe(75.76);
  });
});

describe('calculatePositionSize: redondeo', () => {
  it('no pierde un múltiplo exacto del step (0.29 con step 0.001)', () => {
    const r = expectOk(
      calculatePositionSize(input({ capital: 29, config: withConfig({ riskPerTrade: 0.01, takerFeeRate: 0 }) })),
    );
    expect(r.quantity).toBe(0.29);
  });

  it('no pierde un múltiplo exacto del step (0.3 con step 0.001)', () => {
    const r = expectOk(
      calculatePositionSize(input({ capital: 30, config: withConfig({ riskPerTrade: 0.01, takerFeeRate: 0 }) })),
    );
    expect(r.quantity).toBe(0.3);
  });

  it('step 1 redondea a enteros', () => {
    const r = expectOk(
      calculatePositionSize(
        input({
          capital: 100,
          entry: 10,
          stop: 9.5,
          filters: { ...filters, stepSize: 1, stepDecimals: 0, minQty: 1 },
          config: withConfig({ takerFeeRate: 0 }),
        }),
      ),
    );
    expect(r.quantity).toBe(4);
  });

  it('step 0.1 redondea hacia abajo y el riesgo no supera el pedido', () => {
    const r = expectOk(
      calculatePositionSize(
        input({
          capital: 100,
          entry: 10,
          stop: 9.3,
          filters: { ...filters, stepSize: 0.1, stepDecimals: 1, minQty: 0.1 },
          config: withConfig({ takerFeeRate: 0 }),
        }),
      ),
    );
    expect(r.quantity).toBe(2.8);
    expect(r.riskUsdt).toBeCloseTo(1.96, 8);
  });

  it('precio tipo XRP (0.8063) con tick 0.0001 y step 0.1', () => {
    const r = expectOk(
      calculatePositionSize(
        input({
          entry: 0.8063,
          stop: 0.79,
          filters: { ...filters, tickSize: 0.0001, tickDecimals: 4, stepSize: 0.1, stepDecimals: 1, minQty: 0.1 },
        }),
      ),
    );
    expect(r.quantity).toBe(23.3);
    expect(r.notional).toBeCloseTo(18.78679, 6);
    expect(r.leverage).toBe(1);
    expect(r.liquidationPrice).toBe(0);
    expect(r.riskUsdt).toBeLessThanOrEqual(0.4);
  });

  it('el riesgo real nunca supera el pedido en varias combinaciones', () => {
    for (const stop of [99.9, 99.7, 99.5, 99, 98.3, 97, 95.123]) {
      const result = calculatePositionSize(input({ stop, config: withConfig({ maxLeverage: 100, minLiqToStopRatio: 0.1 }) }));
      const r = expectOk(result);
      expect(r.riskUsdt).toBeLessThanOrEqual(0.4);
      expect(r.riskUsdt).toBeGreaterThan(0);
    }
  });

  it('la liquidación de un corto 5x se redondea hacia la entrada (hacia abajo)', () => {
    // 100·1.2/1.01 = 118.811881..., hacia abajo al tick: 118.81
    const r = expectOk(
      calculatePositionSize(input({ side: 'short', stop: 100.3, config: withConfig({ minLiqToStopRatio: 2 }) })),
    );
    expect(r.leverage).toBe(5);
    expect(r.liquidationPrice).toBe(118.81);
  });

  it('la liquidación de un largo se redondea hacia la entrada (hacia arriba)', () => {
    const r = expectOk(
      calculatePositionSize(input({ capital: 20, stop: 99.7, config: withConfig({ minLiqToStopRatio: 1 }), entry: 100 })),
    );
    // stop 99.7: q=1.000, notional 100, 5x; liquidación 100·0.8/0.99 = 80.808..., hacia arriba al tick: 80.81
    expect(r.leverage).toBe(5);
    expect(r.liquidationPrice).toBe(80.81);
  });
});

describe('calculatePositionSize: rechazos', () => {
  it('rechaza si no llega al notional mínimo (min_notional)', () => {
    const r = calculatePositionSize(input({ filters: { ...filters, minNotional: 50 } }));
    expect(r).toMatchObject({ ok: false, code: 'min_notional' });
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(0);
  });

  it('acepta justo en el notional mínimo', () => {
    expectOk(calculatePositionSize(input({ filters: { ...filters, minNotional: 36.3 } })));
  });

  it('rechaza si la cantidad queda debajo del mínimo (min_qty)', () => {
    const r = calculatePositionSize(input({ filters: { ...filters, minQty: 1 } }));
    expect(r).toMatchObject({ ok: false, code: 'min_qty' });
  });

  it('rechaza una cantidad que redondea a cero (min_qty)', () => {
    const r = calculatePositionSize(input({ capital: 0.01 }));
    expect(r).toMatchObject({ ok: false, code: 'min_qty' });
  });

  it('acepta exactamente 5x', () => {
    const r = expectOk(calculatePositionSize(input({ stop: 99.7 })));
    expect(r.quantity).toBe(1);
    expect(r.notional).toBeCloseTo(100, 8);
    expect(r.leverage).toBe(5);
  });

  it('rechaza por encima de 5x (max_leverage)', () => {
    const r = calculatePositionSize(input({ stop: 99.71 }));
    expect(r).toMatchObject({ ok: false, code: 'max_leverage' });
  });

  it('rechaza un stop muy pegado que pide 10x (max_leverage)', () => {
    const r = calculatePositionSize(input({ stop: 99.9 }));
    expect(r).toMatchObject({ ok: false, code: 'max_leverage' });
  });

  it('acepta cuando la distancia a la liquidación es justo la mínima', () => {
    // liquidación 50.51: distancia 49.49, stop a 1 → razón 49.49
    expectOk(calculatePositionSize(input({ config: withConfig({ minLiqToStopRatio: 49.49 }) })));
    expectOk(calculatePositionSize(input({ config: withConfig({ minLiqToStopRatio: 49 }) })));
  });

  it('rechaza cuando la liquidación queda más cerca que la razón mínima (liquidation_too_close)', () => {
    const r = calculatePositionSize(input({ config: withConfig({ minLiqToStopRatio: 49.5 }) }));
    expect(r).toMatchObject({ ok: false, code: 'liquidation_too_close' });
  });

  it('rechaza si el margen de mantenimiento deja la liquidación en la entrada o más allá (mmr ≥ 1/apal)', () => {
    // 2x con mmr 0.5: liquidación = 100 → no está del lado correcto
    const largo = calculatePositionSize(input({ config: withConfig({ maintenanceMarginRate: 0.5 }) }));
    expect(largo).toMatchObject({ ok: false, code: 'liquidation_too_close' });
    const corto = calculatePositionSize(
      input({ side: 'short', stop: 101, config: withConfig({ maintenanceMarginRate: 0.5 }) }),
    );
    expect(corto).toMatchObject({ ok: false, code: 'liquidation_too_close' });
  });

  it('rechaza un stop del lado equivocado en largo (invalid_stop)', () => {
    expect(calculatePositionSize(input({ stop: 101 }))).toMatchObject({ ok: false, code: 'invalid_stop' });
  });

  it('rechaza un stop del lado equivocado en corto (invalid_stop)', () => {
    expect(calculatePositionSize(input({ side: 'short', stop: 99 }))).toMatchObject({
      ok: false,
      code: 'invalid_stop',
    });
  });

  it('rechaza stop igual a la entrada en largo y en corto (invalid_stop)', () => {
    expect(calculatePositionSize(input({ stop: 100 }))).toMatchObject({ ok: false, code: 'invalid_stop' });
    expect(calculatePositionSize(input({ side: 'short', stop: 100 }))).toMatchObject({
      ok: false,
      code: 'invalid_stop',
    });
  });
});

describe('calculatePositionSize: entrada inválida', () => {
  const casos: Array<[string, Partial<PositionSizeInput>]> = [
    ['capital 0', { capital: 0 }],
    ['capital negativo', { capital: -5 }],
    ['capital NaN', { capital: Number.NaN }],
    ['capital Infinity', { capital: Number.POSITIVE_INFINITY }],
    ['entrada 0', { entry: 0 }],
    ['entrada negativa', { entry: -100 }],
    ['entrada NaN', { entry: Number.NaN }],
    ['entrada Infinity', { entry: Number.POSITIVE_INFINITY }],
    ['stop 0', { stop: 0 }],
    ['stop negativo', { stop: -1 }],
    ['stop NaN', { stop: Number.NaN }],
    ['stop Infinity', { stop: Number.POSITIVE_INFINITY }],
    ['lado "flat"', { side: 'flat' as unknown as 'long' }],
    ['lado "LONG" en mayúsculas', { side: 'LONG' as unknown as 'long' }],
    ['lado undefined', { side: undefined }],
    ['stepSize 0', { filters: { ...filters, stepSize: 0 } }],
    ['stepSize NaN', { filters: { ...filters, stepSize: Number.NaN } }],
    ['riskPerTrade NaN sin pasar por Zod', { config: { ...defaultRiskConfig, riskPerTrade: Number.NaN } }],
  ];

  it.each(casos)('rechaza con invalid_input: %s', (_nombre, overrides) => {
    const r = calculatePositionSize(input(overrides));
    expect(r).toMatchObject({ ok: false, code: 'invalid_input' });
    if (!r.ok) expect(r.reason).toMatch(/[a-zñáéíóú]/i);
  });

  it('rechaza invalid_input también en corto', () => {
    expect(calculatePositionSize(input({ side: 'short', stop: -1 }))).toMatchObject({
      ok: false,
      code: 'invalid_input',
    });
  });

  it('nunca lanza excepción con valores extremos', () => {
    const extremos = [Number.MAX_VALUE, Number.MIN_VALUE, 1e-12, 1e15, 1e300];
    for (const capital of extremos) {
      for (const entry of extremos) {
        for (const side of ['long', 'short'] as const) {
          for (const stop of [entry * 0.99, entry * 1.01, entry]) {
            expect(() => calculatePositionSize(input({ capital, entry, stop, side }))).not.toThrow();
          }
        }
      }
    }
  });

  it('un lado desconocido no devuelve una posición válida', () => {
    const r = calculatePositionSize(input({ side: 'flat' as unknown as 'long' }));
    expect(r.ok).toBe(false);
  });

  it('la configuración en el borde del tope (riesgo 5%, apalancamiento 1x) no rompe el cálculo', () => {
    const config = parseRiskConfig({ riskPerTrade: 0.05, maxLeverage: 1 });
    const r = calculatePositionSize(input({ config, stop: 90 }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.leverage).toBe(1);
      expect(r.riskUsdt).toBeLessThanOrEqual(1);
    }
  });
});

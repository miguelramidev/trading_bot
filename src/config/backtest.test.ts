// Prueba la configuración del backtest (TB-16): valores por defecto, metas de la escalera crecientes y por encima del capital fijo,
// rechazo de claves desconocidas y de valores fuera de rango, y mensajes que nombran el parámetro inválido.
import { describe, expect, it } from 'vitest';
import { backtestConfigSchema, defaultBacktestConfig, parseBacktestConfig } from './backtest.js';

describe('defaultBacktestConfig', () => {
  it('trae los valores del diseño: $50, escalera 75/100 sin depósitos y corte 70/30', () => {
    expect(defaultBacktestConfig).toEqual({
      optimizationFraction: 0.7,
      dcaTakeProfitCandidates: [0.01, 0.015, 0.02, 0.03],
      gridRangeCandidates: [30, 40, 50],
      fixedCapital: 50,
      ladderStages: [{ target: 75 }, { target: 100 }],
      stressCostMultiplier: 2,
      minTradesForSignificance: 30,
      minTradesForApproval: 100,
      maxDrawdownForApproval: 0.3,
      outputDir: 'data/backtest',
    });
  });

  it('parseBacktestConfig() sin argumentos devuelve los mismos valores', () => {
    expect(parseBacktestConfig()).toEqual(defaultBacktestConfig);
  });
});

describe('parseBacktestConfig', () => {
  it('completa con los valores por defecto lo que no se pasa', () => {
    const config = parseBacktestConfig({ fixedCapital: 30, ladderStages: [{ target: 40 }] });
    expect(config.fixedCapital).toBe(30);
    expect(config.ladderStages).toEqual([{ target: 40 }]);
    expect(config.stressCostMultiplier).toBe(2);
  });

  it('rechaza metas de la escalera que no son crecientes', () => {
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 50 }, { deposit: 15, target: 40 }] })).toThrow(/crecientes/);
  });

  it('rechaza dos metas iguales', () => {
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 25 }, { target: 25 }] })).toThrow(/crecientes/);
  });

  it('rechaza una primera meta que no supera el capital fijo', () => {
    expect(() => parseBacktestConfig({ fixedCapital: 20, ladderStages: [{ target: 20 }] })).toThrow(/fixedCapital/);
    expect(() => parseBacktestConfig({ fixedCapital: 30, ladderStages: [{ target: 25 }, { target: 50 }] })).toThrow(/fixedCapital/);
  });

  it('acepta una primera meta apenas por encima del capital fijo', () => {
    expect(parseBacktestConfig({ fixedCapital: 20, ladderStages: [{ target: 20.01 }] }).ladderStages).toEqual([{ target: 20.01 }]);
  });

  it('con el capital fijo por defecto ($50), una escalera cuya primera meta no supera $50 se rechaza', () => {
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 50 }] })).toThrow(/fixedCapital/);
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 40 }, { target: 100 }] })).toThrow(/fixedCapital/);
    expect(parseBacktestConfig({ ladderStages: [{ target: 50.01 }] }).ladderStages).toEqual([{ target: 50.01 }]);
  });

  it('rechaza una escalera vacía', () => {
    expect(() => parseBacktestConfig({ ladderStages: [] })).toThrow(/ladderStages/);
  });

  it('rechaza una clave desconocida (strictObject), también dentro de una etapa', () => {
    expect(() => parseBacktestConfig({ capitalFijo: 20 })).toThrow(/capitalFijo/);
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 25, bonus: 1 }] })).toThrow(/bonus/);
  });

  it.each([
    ['optimizationFraction', 0],
    ['optimizationFraction', 1],
    ['fixedCapital', 0],
    ['fixedCapital', -5],
    ['stressCostMultiplier', 1],
    ['minTradesForSignificance', 0],
    ['minTradesForApproval', 1.5],
    ['maxDrawdownForApproval', 0],
    ['maxDrawdownForApproval', 1.2],
    ['outputDir', ''],
  ])('rechaza %s = %s y el mensaje nombra el parámetro', (key, value) => {
    expect(() => parseBacktestConfig({ [key]: value })).toThrow(new RegExp(key));
  });

  it('rechaza candidatos de TP vacíos, de otro tipo o fuera de rango', () => {
    expect(() => parseBacktestConfig({ dcaTakeProfitCandidates: [] })).toThrow(/dcaTakeProfitCandidates/);
    expect(() => parseBacktestConfig({ dcaTakeProfitCandidates: [0.01, '0.02'] })).toThrow(/dcaTakeProfitCandidates/);
    expect(() => parseBacktestConfig({ dcaTakeProfitCandidates: [1.5] })).toThrow(/dcaTakeProfitCandidates/);
  });

  it('rechaza rangos del Grid fuera de 30 a 50 velas o no enteros', () => {
    expect(() => parseBacktestConfig({ gridRangeCandidates: [29] })).toThrow(/gridRangeCandidates/);
    expect(() => parseBacktestConfig({ gridRangeCandidates: [51] })).toThrow(/gridRangeCandidates/);
    expect(() => parseBacktestConfig({ gridRangeCandidates: [35.5] })).toThrow(/gridRangeCandidates/);
  });

  it('rechaza un depósito negativo', () => {
    expect(() => parseBacktestConfig({ ladderStages: [{ target: 25 }, { deposit: -1, target: 50 }] })).toThrow(/deposit/);
  });

  it('el mensaje lista todos los parámetros inválidos', () => {
    expect(() => parseBacktestConfig({ fixedCapital: -1, stressCostMultiplier: 0.5 })).toThrow(/fixedCapital[\s\S]*stressCostMultiplier/);
  });

  it('el esquema no deja pasar un valor de otro tipo', () => {
    expect(backtestConfigSchema.safeParse({ fixedCapital: '20' }).success).toBe(false);
  });
});

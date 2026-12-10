// Prueba la configuración del breakout de tendencia: defaults, valores parciales y rechazo de valores inválidos.
import { describe, expect, it } from 'vitest';
import { defaultBreakoutConfig, parseBreakoutConfig } from './breakout.js';

const DEFAULTS = {
  enabled: false,
  timeframe: '1d',
  channelCandles: 20,
  atrPeriod: 14,
  atrWarmupCandles: 100,
  stopAtrMultiple: 2,
  rewardRiskTarget: 2,
  entryValidityCandles: 1,
};

describe('parseBreakoutConfig', () => {
  it('con {} devuelve los valores por defecto documentados', () => {
    expect(parseBreakoutConfig({})).toEqual(DEFAULTS);
    expect(defaultBreakoutConfig).toEqual(DEFAULTS);
  });

  it('acepta un valor parcial y completa el resto', () => {
    expect(parseBreakoutConfig({ timeframe: '4h', entryValidityCandles: 2 })).toEqual({
      ...DEFAULTS,
      timeframe: '4h',
      entryValidityCandles: 2,
    });
  });

  it('rechaza una temporalidad que no sea 4h ni 1d', () => {
    expect(() => parseBreakoutConfig({ timeframe: '1h' })).toThrow(/timeframe/);
    expect(() => parseBreakoutConfig({ timeframe: '15m' })).toThrow(/Configuración de breakout inválida/);
  });

  it('atrWarmupCandles tiene que ser mayor o igual que atrPeriod', () => {
    expect(() => parseBreakoutConfig({ atrPeriod: 14, atrWarmupCandles: 13 })).toThrow(/atrWarmupCandles/);
    expect(() => parseBreakoutConfig({ atrPeriod: 14, atrWarmupCandles: 14 })).not.toThrow();
  });

  it('rechaza una clave desconocida, períodos no enteros o no positivos y múltiplos no positivos', () => {
    expect(() => parseBreakoutConfig({ canal: 20 })).toThrow(/Configuración de breakout inválida/);
    expect(() => parseBreakoutConfig({ channelCandles: 0 })).toThrow(/channelCandles/);
    expect(() => parseBreakoutConfig({ atrPeriod: 1.5 })).toThrow(/atrPeriod/);
    expect(() => parseBreakoutConfig({ atrWarmupCandles: 0 })).toThrow(/atrWarmupCandles/);
    expect(() => parseBreakoutConfig({ entryValidityCandles: 0 })).toThrow(/entryValidityCandles/);
    expect(() => parseBreakoutConfig({ stopAtrMultiple: 0 })).toThrow(/stopAtrMultiple/);
    expect(() => parseBreakoutConfig({ rewardRiskTarget: -1 })).toThrow(/rewardRiskTarget/);
  });
});

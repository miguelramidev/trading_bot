// Prueba la configuración de la tendencia de 1h con retroceso (TB-43): valores por defecto, refinamientos, claves desconocidas,
// topes duros del riesgo, riesgo parcial y `trendRiskConfig` frente a `defaultRiskConfig`.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from './risk.js';
import {
  defaultTrendPullbackConfig,
  parseTrendPullbackConfig,
  trendPullbackConfigSchema,
  trendRiskConfig,
  trendRiskOverrides,
} from './trend-pullback.js';

describe('configuración de la tendencia de 1h: valores por defecto', () => {
  it('trae los valores acordados en el diseño', () => {
    const c = defaultTrendPullbackConfig;
    expect(c.stopMode).toBe('atr');
    expect(c.rsiPeriod).toBe(14);
    expect(c.rsiLongLevel).toBe(40);
    expect(c.rsiShortLevel).toBe(60);
    expect(c.atrPeriod).toBe(14);
    expect(c.stopAtrMultiple).toBe(2);
    expect(c.swingSideCandles).toBe(2);
    expect(c.rewardRiskTarget).toBe(2);
    expect(c.entryWindowCandles).toBe(200);
    expect(c.initialCapital).toBe(100);
    expect(c.minProfitFactor).toBe(1.3);
    expect(c.atrPercentileDays).toBe(30);
    expect(c.schedule).toEqual({ timeZone: 'America/Asuncion', fromHour: 9, toHour: 23 });
  });

  it('el riesgo por defecto trae los 4 valores propios y el resto de defaultRiskConfig', () => {
    const risk = defaultTrendPullbackConfig.risk;
    expect(risk.riskPerTrade).toBe(0.01);
    expect(risk.maxConsecutiveLossesPerDay).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
    expect(risk.maxLeverage).toBe(5);
    expect(risk.takerFeeRate).toBe(0.0005);
    expect(risk.slippageRate).toBe(0.0005);
    expect(risk.minRewardRisk).toBe(2);
    expect(risk.maxCostToProfitRatio).toBe(0.2);
  });

  it('parseTrendPullbackConfig() sin argumentos da los mismos valores', () => {
    expect(parseTrendPullbackConfig()).toEqual(defaultTrendPullbackConfig);
  });

  it('acepta stopMode swing', () => {
    expect(parseTrendPullbackConfig({ stopMode: 'swing' }).stopMode).toBe('swing');
  });

  it('rechaza un stopMode desconocido', () => {
    expect(() => parseTrendPullbackConfig({ stopMode: 'fijo' })).toThrow(/stopMode/);
  });
});

describe('configuración de la tendencia de 1h: refinamientos', () => {
  it('entryWindowCandles tiene que ser al menos 10 × max(rsiPeriod, atrPeriod)', () => {
    expect(() => parseTrendPullbackConfig({ entryWindowCandles: 139 })).toThrow(/entryWindowCandles/);
    expect(parseTrendPullbackConfig({ entryWindowCandles: 140 }).entryWindowCandles).toBe(140);
  });

  it('el borde de entryWindowCandles sigue al período mayor entre RSI y ATR', () => {
    // con rsiPeriod 20 el borde es 200: la ventana por defecto (200) alcanza; con 21 hacen falta 210
    expect(parseTrendPullbackConfig({ rsiPeriod: 20 }).rsiPeriod).toBe(20);
    expect(() => parseTrendPullbackConfig({ rsiPeriod: 21 })).toThrow(/entryWindowCandles/);
  });

  it('rechaza atrPeriod 25 con la ventana por defecto (250 > 200) y lo acepta con ventana 250', () => {
    expect(() => parseTrendPullbackConfig({ atrPeriod: 25 })).toThrow(/entryWindowCandles/);
    expect(parseTrendPullbackConfig({ atrPeriod: 25, entryWindowCandles: 250 }).atrPeriod).toBe(25);
  });

  it('la franja exige fromHour < toHour', () => {
    const schedule = (fromHour: number, toHour: number) => ({ schedule: { fromHour, toHour } });
    expect(() => parseTrendPullbackConfig(schedule(23, 23))).toThrow(/fromHour/);
    expect(() => parseTrendPullbackConfig(schedule(10, 9))).toThrow(/fromHour/);
    expect(parseTrendPullbackConfig(schedule(9, 10)).schedule.toHour).toBe(10);
    expect(parseTrendPullbackConfig(schedule(0, 24)).schedule).toEqual({ timeZone: 'America/Asuncion', fromHour: 0, toHour: 24 });
  });

  it.each([
    ['fromHour', 24],
    ['fromHour', -1],
    ['fromHour', 1.5],
    ['toHour', 0],
    ['toHour', 25],
    ['timeZone', ''],
    ['timeZone', 5],
  ])('rechaza schedule.%s = %s', (key, value) => {
    expect(trendPullbackConfigSchema.safeParse({ schedule: { [key]: value } }).success).toBe(false);
  });
});

describe('configuración de la tendencia de 1h: claves desconocidas y tipos inválidos', () => {
  it('rechaza claves desconocidas en la raíz, en el riesgo y en la franja', () => {
    expect(trendPullbackConfigSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(trendPullbackConfigSchema.safeParse({ risk: { extra: 1 } }).success).toBe(false);
    expect(trendPullbackConfigSchema.safeParse({ schedule: { extra: 1 } }).success).toBe(false);
  });

  it.each([
    ['rsiPeriod', 0],
    ['rsiPeriod', 14.5],
    ['rsiLongLevel', -1],
    ['rsiLongLevel', 101],
    ['rsiShortLevel', 101],
    ['atrPeriod', 0],
    ['stopAtrMultiple', 0],
    ['stopAtrMultiple', -2],
    ['swingSideCandles', 0],
    ['rewardRiskTarget', 0],
    ['entryWindowCandles', '200'],
    ['initialCapital', 0],
    ['initialCapital', -100],
    ['initialCapital', Number.NaN],
    ['minProfitFactor', 0],
    ['atrPercentileDays', 0],
    ['atrPercentileDays', null],
  ])('rechaza %s = %s', (key, value) => {
    expect(trendPullbackConfigSchema.safeParse({ [key]: value }).success).toBe(false);
  });
});

describe('configuración de la tendencia de 1h: riesgo', () => {
  it('rechaza risk.maxLeverage 6 (tope duro de 5x)', () => {
    expect(() => parseTrendPullbackConfig({ risk: { maxLeverage: 6 } })).toThrow(/maxLeverage/);
  });

  it('rechaza risk.riskPerTrade 0.06 (tope duro de 5%)', () => {
    expect(() => parseTrendPullbackConfig({ risk: { riskPerTrade: 0.06 } })).toThrow(/riskPerTrade/);
  });

  it('rechaza risk.maxDailyLossPct 0.06 (tope duro de 5%) y acepta 0.05', () => {
    expect(() => parseTrendPullbackConfig({ risk: { maxDailyLossPct: 0.06 } })).toThrow(/maxDailyLossPct/);
    expect(parseTrendPullbackConfig({ risk: { maxDailyLossPct: 0.05 } }).risk.maxDailyLossPct).toBe(0.05);
  });

  it('rechaza risk.maxOpenPositions 2 y risk.minRewardRisk 0.5', () => {
    expect(() => parseTrendPullbackConfig({ risk: { maxOpenPositions: 2 } })).toThrow(/maxOpenPositions/);
    expect(() => parseTrendPullbackConfig({ risk: { minRewardRisk: 0.5 } })).toThrow(/minRewardRisk/);
  });

  it('un riesgo parcial conserva los valores propios que no se pasaron', () => {
    const risk = parseTrendPullbackConfig({ risk: { takerFeeRate: 0.0004 } }).risk;
    expect(risk.takerFeeRate).toBe(0.0004);
    expect(risk.riskPerTrade).toBe(0.01);
    expect(risk.maxConsecutiveLossesPerDay).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
    expect(risk.maxLeverage).toBe(5);
  });

  it('un valor de riesgo pasado manda sobre el propio', () => {
    const risk = parseTrendPullbackConfig({ risk: { riskPerTrade: 0.02, maxLeverage: 3 } }).risk;
    expect(risk.riskPerTrade).toBe(0.02);
    expect(risk.maxLeverage).toBe(3);
    expect(risk.maxDailyLossPct).toBe(0.03);
  });

  it('un riesgo con un tipo equivocado se rechaza en vez de reemplazarse por los valores propios', () => {
    expect(trendPullbackConfigSchema.safeParse({ risk: 'abc' }).success).toBe(false);
    expect(trendPullbackConfigSchema.safeParse({ risk: 5 }).success).toBe(false);
    expect(trendPullbackConfigSchema.safeParse({ risk: null }).success).toBe(false);
  });

  it('un valor de riesgo con tipo equivocado se rechaza', () => {
    expect(trendPullbackConfigSchema.safeParse({ risk: { riskPerTrade: '0.01' } }).success).toBe(false);
  });
});

describe('riesgo propio de la tendencia frente al riesgo por defecto', () => {
  it('defaultRiskConfig no cambió: sin maxDailyLossPct y con 2% / 2 pérdidas / 5x', () => {
    expect(defaultRiskConfig.riskPerTrade).toBe(0.02);
    expect(defaultRiskConfig.maxConsecutiveLossesPerDay).toBe(2);
    expect(defaultRiskConfig.maxLeverage).toBe(5);
    expect(defaultRiskConfig.maxDailyLossPct).toBeUndefined();
    expect('maxDailyLossPct' in defaultRiskConfig).toBe(false);
  });

  it('trendRiskConfig trae los 4 valores propios', () => {
    expect(trendRiskConfig.riskPerTrade).toBe(0.01);
    expect(trendRiskConfig.maxConsecutiveLossesPerDay).toBe(3);
    expect(trendRiskConfig.maxDailyLossPct).toBe(0.03);
    expect(trendRiskConfig.maxLeverage).toBe(5);
  });

  it('trendRiskConfig solo difiere de defaultRiskConfig en esos valores', () => {
    expect(trendRiskConfig).toEqual({
      ...defaultRiskConfig,
      riskPerTrade: 0.01,
      maxConsecutiveLossesPerDay: 3,
      maxDailyLossPct: 0.03,
      maxLeverage: 5,
    });
  });

  it('trendRiskOverrides lista exactamente los 4 valores propios', () => {
    expect(trendRiskOverrides).toEqual({
      riskPerTrade: 0.01,
      maxConsecutiveLossesPerDay: 3,
      maxDailyLossPct: 0.03,
      maxLeverage: 5,
    });
  });
});

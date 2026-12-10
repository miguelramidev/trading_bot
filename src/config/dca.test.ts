// Prueba la configuración del Futures DCA (TB-7): valores por defecto, topes duros (multiplicador 1,5, riesgo 5%,
// 5 órdenes DCA), relaciones entre parámetros y que claves desconocidas o tipos errados se rechacen nombrando el parámetro.
import { describe, expect, it } from 'vitest';
import { dcaConfigSchema, defaultDcaConfig, parseDcaConfig } from './dca.js';

describe('parseDcaConfig: valores por defecto', () => {
  it('sin argumentos devuelve los valores documentados', () => {
    expect(parseDcaConfig()).toEqual({
      atrPeriod: 14,
      emaFastPeriod: 20,
      emaSlowPeriod: 50,
      rsiPeriod: 14,
      rsiLongMin: 40,
      rsiLongMax: 50,
      rsiShortMin: 50,
      rsiShortMax: 60,
      touchLookbackCandles: 3,
      minDcaOrders: 1,
      maxDcaOrders: 2,
      amountMultiplier: 1.5,
      takeProfitPct: 0.015,
      stopEmaPeriod: 50,
      swingCandles: 10,
      dailyTrendFilter: true,
      minStopDistancePct: 0.03,
      minStopBeyondLastDcaAtr: 0.5,
      worstCaseRiskPct: 0.05,
      adxPeriod: 14,
      closeAdxBelow: 20,
      minCandles1h: 200,
      minCandles4h: 60,
      fieldPctDecimals: 4,
    });
    expect(defaultDcaConfig).toEqual(parseDcaConfig({}));
  });

  it('fieldPctDecimals acepta enteros de 1 a 8 y rechaza 0, 9, decimales y texto', () => {
    expect(parseDcaConfig({ fieldPctDecimals: 1 }).fieldPctDecimals).toBe(1);
    expect(parseDcaConfig({ fieldPctDecimals: 8 }).fieldPctDecimals).toBe(8);
    expect(() => parseDcaConfig({ fieldPctDecimals: 0 })).toThrow(/fieldPctDecimals/);
    expect(() => parseDcaConfig({ fieldPctDecimals: 9 })).toThrow(/fieldPctDecimals/);
    expect(() => parseDcaConfig({ fieldPctDecimals: 2.5 })).toThrow(/fieldPctDecimals/);
    expect(() => parseDcaConfig({ fieldPctDecimals: '4' })).toThrow(/fieldPctDecimals/);
  });

  it('completa lo que falta y respeta lo que se pasa', () => {
    const config = parseDcaConfig({ maxDcaOrders: 3, takeProfitPct: 0.02 });
    expect(config.maxDcaOrders).toBe(3);
    expect(config.takeProfitPct).toBe(0.02);
    expect(config.amountMultiplier).toBe(1.5);
  });
});

describe('parseDcaConfig: topes duros', () => {
  it('amountMultiplier acepta 1 y 1,5 y rechaza 2 (martingala), 1,51 y 0,99', () => {
    expect(parseDcaConfig({ amountMultiplier: 1 }).amountMultiplier).toBe(1);
    expect(parseDcaConfig({ amountMultiplier: 1.5 }).amountMultiplier).toBe(1.5);
    expect(() => parseDcaConfig({ amountMultiplier: 2 })).toThrow(/amountMultiplier/);
    expect(() => parseDcaConfig({ amountMultiplier: 1.51 })).toThrow(/amountMultiplier/);
    expect(() => parseDcaConfig({ amountMultiplier: 0.99 })).toThrow(/amountMultiplier/);
  });

  it('worstCaseRiskPct acepta 0,05 y rechaza 0,06, 0 y negativos', () => {
    expect(parseDcaConfig({ worstCaseRiskPct: 0.05 }).worstCaseRiskPct).toBe(0.05);
    expect(parseDcaConfig({ worstCaseRiskPct: 0.01 }).worstCaseRiskPct).toBe(0.01);
    expect(() => parseDcaConfig({ worstCaseRiskPct: 0.06 })).toThrow(/worstCaseRiskPct/);
    expect(() => parseDcaConfig({ worstCaseRiskPct: 0 })).toThrow(/worstCaseRiskPct/);
    expect(() => parseDcaConfig({ worstCaseRiskPct: -0.01 })).toThrow(/worstCaseRiskPct/);
  });

  it('maxDcaOrders acepta de 1 a 5 y rechaza 0 (Binance exige al menos una orden DCA), 6 y decimales', () => {
    expect(parseDcaConfig({ maxDcaOrders: 5 }).maxDcaOrders).toBe(5);
    expect(parseDcaConfig({ minDcaOrders: 1, maxDcaOrders: 1 }).maxDcaOrders).toBe(1);
    expect(() => parseDcaConfig({ maxDcaOrders: 0 })).toThrow(/maxDcaOrders/);
    expect(() => parseDcaConfig({ maxDcaOrders: 6 })).toThrow(/maxDcaOrders/);
    expect(() => parseDcaConfig({ maxDcaOrders: 3.5 })).toThrow(/maxDcaOrders/);
  });

  it('minDcaOrders acepta de 1 a 5 y rechaza 0 (mínimo de Binance), -1, 6 y decimales', () => {
    expect(parseDcaConfig({ minDcaOrders: 1 }).minDcaOrders).toBe(1);
    expect(() => parseDcaConfig({ minDcaOrders: 0 })).toThrow(/minDcaOrders/);
    expect(() => parseDcaConfig({ minDcaOrders: -1 })).toThrow(/minDcaOrders/);
    expect(() => parseDcaConfig({ minDcaOrders: 6 })).toThrow(/minDcaOrders/);
    expect(() => parseDcaConfig({ minDcaOrders: 1.5 })).toThrow(/minDcaOrders/);
  });

  it('minStopDistancePct acepta de 0 a 0,2 y rechaza negativos y más de 0,2', () => {
    expect(parseDcaConfig({ minStopDistancePct: 0 }).minStopDistancePct).toBe(0);
    expect(parseDcaConfig({ minStopDistancePct: 0.2 }).minStopDistancePct).toBe(0.2);
    expect(() => parseDcaConfig({ minStopDistancePct: -0.01 })).toThrow(/minStopDistancePct/);
    expect(() => parseDcaConfig({ minStopDistancePct: 0.21 })).toThrow(/minStopDistancePct/);
  });

  it('takeProfitPct rechaza 0, negativos y más de 0,2', () => {
    expect(() => parseDcaConfig({ takeProfitPct: 0 })).toThrow(/takeProfitPct/);
    expect(() => parseDcaConfig({ takeProfitPct: -0.01 })).toThrow(/takeProfitPct/);
    expect(() => parseDcaConfig({ takeProfitPct: 0.21 })).toThrow(/takeProfitPct/);
    expect(parseDcaConfig({ takeProfitPct: 0.2 }).takeProfitPct).toBe(0.2);
  });

  it('closeAdxBelow rechaza 0 y más de 100', () => {
    expect(() => parseDcaConfig({ closeAdxBelow: 0 })).toThrow(/closeAdxBelow/);
    expect(() => parseDcaConfig({ closeAdxBelow: 101 })).toThrow(/closeAdxBelow/);
  });

  it('minStopBeyondLastDcaAtr rechaza negativos y acepta 0', () => {
    expect(parseDcaConfig({ minStopBeyondLastDcaAtr: 0 }).minStopBeyondLastDcaAtr).toBe(0);
    expect(() => parseDcaConfig({ minStopBeyondLastDcaAtr: -0.1 })).toThrow(/minStopBeyondLastDcaAtr/);
  });
});

describe('parseDcaConfig: relaciones entre parámetros', () => {
  it('rechaza minDcaOrders mayor que maxDcaOrders', () => {
    expect(() => parseDcaConfig({ minDcaOrders: 4, maxDcaOrders: 3 })).toThrow(/minDcaOrders/);
  });

  it('acepta minDcaOrders igual a maxDcaOrders', () => {
    const config = parseDcaConfig({ minDcaOrders: 3, maxDcaOrders: 3 });
    expect(config.minDcaOrders).toBe(3);
    expect(config.maxDcaOrders).toBe(3);
  });

  it('rechaza la EMA rápida igual o mayor que la lenta', () => {
    expect(() => parseDcaConfig({ emaFastPeriod: 50 })).toThrow(/emaFastPeriod/);
    expect(() => parseDcaConfig({ emaFastPeriod: 60 })).toThrow(/emaFastPeriod/);
  });

  it('rechaza rangos de RSI invertidos', () => {
    expect(() => parseDcaConfig({ rsiLongMin: 55 })).toThrow(/rsiLongMin/);
    expect(() => parseDcaConfig({ rsiShortMin: 65 })).toThrow(/rsiShortMin/);
  });

  it('rechaza RSI fuera de 0 a 100', () => {
    expect(() => parseDcaConfig({ rsiLongMin: -1 })).toThrow(/rsiLongMin/);
    expect(() => parseDcaConfig({ rsiShortMax: 101 })).toThrow(/rsiShortMax/);
  });
});

describe('parseDcaConfig: entrada caótica', () => {
  it('rechaza una clave desconocida nombrándola', () => {
    expect(() => parseDcaConfig({ maxDcaOrder: 4 })).toThrow(/maxDcaOrder/);
  });

  it('rechaza valores de otro tipo nombrando el parámetro', () => {
    expect(() => parseDcaConfig({ atrPeriod: '14' })).toThrow(/atrPeriod/);
    expect(() => parseDcaConfig({ amountMultiplier: null })).toThrow(/amountMultiplier/);
    expect(() => parseDcaConfig({ takeProfitPct: true })).toThrow(/takeProfitPct/);
  });

  it('rechaza NaN e Infinity', () => {
    expect(() => parseDcaConfig({ amountMultiplier: Number.NaN })).toThrow(/amountMultiplier/);
    expect(() => parseDcaConfig({ worstCaseRiskPct: Number.NaN })).toThrow(/worstCaseRiskPct/);
    expect(() => parseDcaConfig({ minCandles1h: Number.POSITIVE_INFINITY })).toThrow(/minCandles1h/);
  });

  it('rechaza períodos no enteros, cero y negativos', () => {
    expect(() => parseDcaConfig({ atrPeriod: 14.5 })).toThrow(/atrPeriod/);
    expect(() => parseDcaConfig({ rsiPeriod: 0 })).toThrow(/rsiPeriod/);
    expect(() => parseDcaConfig({ swingCandles: -10 })).toThrow(/swingCandles/);
    expect(() => parseDcaConfig({ touchLookbackCandles: 0 })).toThrow(/touchLookbackCandles/);
  });

  it('lista cada parámetro inválido en el mismo mensaje', () => {
    expect(() => parseDcaConfig({ amountMultiplier: 2, worstCaseRiskPct: 0.06 })).toThrow(/amountMultiplier[\s\S]*worstCaseRiskPct/);
  });

  it('el mensaje es en español y no deja pasar un objeto parcial', () => {
    expect(() => parseDcaConfig({ amountMultiplier: 2 })).toThrow(/Configuración de DCA inválida/);
  });

  it('el esquema rechaza un valor que no es objeto', () => {
    expect(dcaConfigSchema.safeParse(null).success).toBe(false);
    expect(dcaConfigSchema.safeParse('dca').success).toBe(false);
    expect(dcaConfigSchema.safeParse([]).success).toBe(false);
  });
});

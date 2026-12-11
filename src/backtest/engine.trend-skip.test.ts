// Prueba que el motor del backtest de Grid, DCA y breakout (`runBacktest`) ignora `trend` en `spec.strategies` (TB-43, parte 5):
// la tendencia de 1h la corre su propio motor intradía, así que acá no genera señales, operaciones ni cuentas de "sin setup",
// y no altera lo que dan las otras estrategias de la misma corrida.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { parseBreakoutConfig } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { HOUR_MS, T0, symbolDataFrom1h, type Bar } from '../../tests/helpers/backtest-scenarios.js';
import { runBacktest, type RunResult, type RunSpec } from './engine.js';

const SYMBOL = 'SOLUSDT';
const COSTS = { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 };
const H = (hours: number): number => T0 + hours * HOUR_MS;
const CONFIG_4H = parseBreakoutConfig({ timeframe: '4h', channelCandles: 10, atrWarmupCandles: 20 });

function bar(hour: number, open: number, high: number, low: number, close: number): Bar {
  return { openTime: H(hour), open, high, low, close };
}

/** Horas 0 a 87 planas en 100 y el bloque de 4h de las horas 88 a 91 que cierra en 103 por encima del canal: el breakout señala en H(92). */
const BARS: Bar[] = [
  ...Array.from({ length: 88 }, (_, i) => bar(i, 100, 100.5, 99.5, 100)),
  bar(88, 100, 101, 99.9, 101),
  bar(89, 101, 102, 100.9, 102),
  bar(90, 102, 103, 101.9, 103),
  bar(91, 103, 103.2, 102.9, 103),
  bar(92, 103.5, 103.8, 102.9, 103.2),
  bar(93, 103.2, 104, 103, 103.5),
];

function run(strategies: RunSpec['strategies']): RunResult {
  const spec: RunSpec = {
    period: { from: H(0), to: H(94) },
    strategies,
    symbols: [SYMBOL],
    configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig, breakout: CONFIG_4H },
    costs: COSTS,
    capitalMode: 'fixed',
    account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
  };
  return runBacktest({ [SYMBOL]: symbolDataFrom1h(SYMBOL, BARS) }, spec);
}

describe('runBacktest con trend en las estrategias', () => {
  it('solo con trend no genera señales ni operaciones y no falla', () => {
    const result = run(['trend']);
    expect(result.signals).toEqual([]);
    expect(result.trades).toEqual([]);
    expect(result.noSetups).toEqual({});
  });

  it('el escenario del breakout sí genera una señal, así que la prueba de arriba distingue "ignorado" de "nada que hacer"', () => {
    const result = run(['breakout']);
    expect(result.signals).toEqual([{ t: H(92), strategy: 'breakout', symbol: SYMBOL, outcome: 'taken' }]);
    expect(result.trades).toHaveLength(1);
  });

  it('con trend antes del breakout, la corrida da lo mismo que sin trend', () => {
    const withTrend = run(['trend', 'breakout']);
    const without = run(['breakout']);
    expect(withTrend.signals).toEqual(without.signals);
    expect(withTrend.trades).toEqual(without.trades);
  });

  it('con trend después del breakout, la corrida da lo mismo que sin trend', () => {
    expect(run(['breakout', 'trend']).signals).toEqual(run(['breakout']).signals);
  });

  it('con trend en el medio de grid, dca y breakout no cambia lo que dan las otras', () => {
    const mixed = run(['dca', 'trend', 'breakout']);
    const plain = run(['dca', 'breakout']);
    expect(mixed.signals).toEqual(plain.signals);
    expect(mixed.trades).toEqual(plain.trades);
  });
});

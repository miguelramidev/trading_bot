// Prueba que el motor del backtest simula el Grid aunque esté pausado en la config (TB-28): la pausa elige qué estrategia emite
// señales en vivo y con `--strategy all`; si el backtest corre el Grid es porque se pidió explícitamente.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { T0, symbolDataFrom1h, waveAfter, type Bar } from '../../tests/helpers/backtest-scenarios.js';
import { runBacktest } from './engine.js';

const SYMBOL = 'SOLUSDT';
const HOUR_MS = 3_600_000;

describe('motor con el Grid pausado en la config', () => {
  it('simula el Grid igual: toma la señal y abre una operación', () => {
    expect(defaultGridConfig.enabled).toBe(false);
    const seed: Bar[] = [{ openTime: T0, open: 100, high: 100.2, low: 99.8, close: 100 }];
    const bars = waveAfter(seed, 600, 2, 20);
    const last = bars[bars.length - 1];
    if (last === undefined) throw new Error('sin velas');
    const result = runBacktest(
      { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) },
      {
        period: { from: T0, to: last.openTime + HOUR_MS },
        strategies: ['grid'],
        symbols: [SYMBOL],
        configs: { grid: defaultGridConfig, dca: defaultDcaConfig, risk: defaultRiskConfig },
        costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
        capitalMode: 'fixed',
        account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
      },
    );
    expect(result.signals.some((s) => s.outcome === 'taken')).toBe(true);
    expect(result.trades.some((t) => t.strategy === 'grid')).toBe(true);
  });

  const runWith = (strategies: ('grid' | 'dca')[], gridEnabled: boolean) => {
    const seed: Bar[] = [{ openTime: T0, open: 100, high: 100.2, low: 99.8, close: 100 }];
    const bars = waveAfter(seed, 600, 2, 20);
    const last = bars[bars.length - 1];
    if (last === undefined) throw new Error('sin velas');
    return runBacktest(
      { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) },
      {
        period: { from: T0, to: last.openTime + HOUR_MS },
        strategies,
        symbols: [SYMBOL],
        configs: { grid: { ...defaultGridConfig, enabled: gridEnabled }, dca: defaultDcaConfig, risk: defaultRiskConfig },
        costs: { makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 },
        capitalMode: 'fixed',
        account: { fixedCapital: 20, ladderStages: defaultBacktestConfig.ladderStages },
      },
    );
  };

  it('con solo DCA pedido, el Grid pausado no aparece en señales ni operaciones', () => {
    const result = runWith(['dca'], false);
    expect(result.signals.some((s) => s.strategy === 'grid')).toBe(false);
    expect(result.trades.some((t) => t.strategy === 'grid')).toBe(false);
  });

  it('el resultado del Grid es el mismo con enabled true o false en la config', () => {
    const paused = runWith(['grid'], false);
    const enabled = runWith(['grid'], true);
    expect(paused.trades.length).toBeGreaterThan(0);
    expect(paused.trades).toEqual(enabled.trades);
  });
});

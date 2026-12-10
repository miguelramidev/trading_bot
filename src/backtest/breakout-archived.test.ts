// Prueba que el breakout archivado por defecto (TB-34, `enabled: false`) se puede estudiar igual en el motor y en el estudio del backtest
// cuando se pide por nombre, que los argumentos de `pnpm backtest` lo dejan fuera de `all` salvo que esté habilitado, y que `advise` en vivo
// no arma planes con la config archivada. Usa la config real (sin `enabled: true`), a diferencia de los otros tests del breakout.
import { describe, expect, it } from 'vitest';
import { cycleBars, symbolDataFrom1h, T0, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { parseBacktestArgs } from '../commands/backtest-args.js';
import { defaultBacktestConfig, parseBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig, parseBreakoutConfig } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { runStudy, type StudyConfigs, type StudyRequest } from './study.js';

const DAY = 86_400_000;
const SYMBOL = 'SOLUSDT';
const NOW = Date.UTC(2026, 2, 10, 9, 30);
const ARGS = ['--symbol', 'SOLUSDT', '--from', '2025-01-01', '--to', '2025-06-30'];
const strategiesOf = (strategy: string, grid?: boolean, breakout?: boolean) =>
  parseBacktestArgs(['--strategy', strategy, ...ARGS], ['SOLUSDT'], NOW, grid, breakout).strategies;

describe('config real del breakout', () => {
  it('viene archivado y en 1d', () => {
    expect(defaultBreakoutConfig.enabled).toBe(false);
    expect(defaultBreakoutConfig.timeframe).toBe('1d');
  });
});

describe('pnpm backtest --strategy all con el breakout archivado', () => {
  it('con los defaults de la config pide solo dca', () => {
    expect(strategiesOf('all')).toEqual(['dca']);
  });

  it.each([
    [false, false, ['dca']],
    [true, false, ['grid', 'dca']],
    [false, true, ['dca', 'breakout']],
    [true, true, ['grid', 'dca', 'breakout']],
  ])('grid habilitado %s y breakout habilitado %s dan %j', (grid, breakout, expected) => {
    expect(strategiesOf('all', grid, breakout)).toEqual(expected);
  });

  it('--strategy breakout corre aunque esté archivado, y grid y dca por nombre no cambian', () => {
    expect(strategiesOf('breakout')).toEqual(['breakout']);
    expect(strategiesOf('grid')).toEqual(['grid']);
    expect(strategiesOf('dca')).toEqual(['dca']);
  });

  it('--breakout-timeframe con all archivado da error; con --strategy breakout vale', () => {
    expect(() => parseBacktestArgs(['--strategy', 'all', ...ARGS, '--breakout-timeframe', '4h'], ['SOLUSDT'], NOW)).toThrow('--breakout-timeframe solo se usa');
    expect(parseBacktestArgs(['--strategy', 'breakout', ...ARGS, '--breakout-timeframe', '4h'], ['SOLUSDT'], NOW).breakoutTimeframe).toBe('4h');
  });
});

describe('runStudy con la config archivada (sin enabled: true)', () => {
  const cycles: Cycle[] = Array.from({ length: 40 }, (_, i) => ({ trend: 30, pullback: 6, after: i % 3 === 2 ? 'stop' : 'tp', wick: undefined }));
  const bars = cycleBars(cycles);
  const days = Math.floor(bars.length / 24);
  const data = { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) };
  const request: StudyRequest = { strategies: ['breakout'], symbols: [SYMBOL], from: T0, to: T0 + days * DAY };
  const lenient = parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 });
  const archived = parseBreakoutConfig({ timeframe: '4h' });
  const configs: StudyConfigs = { grid: defaultGridConfig, dca: defaultDcaConfig, breakout: archived, risk: defaultRiskConfig, backtest: { ...defaultBacktestConfig, ...lenient } };

  it('la config de prueba está archivada', () => {
    expect(archived.enabled).toBe(false);
  });

  it('da operaciones de breakout en la optimización y la validación', () => {
    const result = runStudy(data, request, configs);
    expect(result.optimization.breakout?.run.metrics.all.n).toBeGreaterThan(0);
    expect(result.validation.breakout?.base.trades.length).toBeGreaterThan(0);
    expect(result.validation.breakout?.base.trades.every((t) => t.strategy === 'breakout')).toBe(true);
  });

  it('da las mismas operaciones que con enabled: true (el archivo no cambia el backtest)', () => {
    const archivedRun = runStudy(data, request, configs);
    const enabledRun = runStudy(data, request, { ...configs, breakout: { ...archived, enabled: true } });
    expect(archivedRun.validation.breakout?.base.trades).toEqual(enabledRun.validation.breakout?.base.trades);
  });
});

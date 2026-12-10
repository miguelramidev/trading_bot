// Qué estrategias están habilitadas: una sola fuente para `pnpm backtest --strategy all` y para el modo papel (TB-35).

import { defaultBreakoutConfig } from './breakout.js';
import { defaultGridConfig } from './grid.js';

/** Nombre de una estrategia. */
export type StrategyName = 'grid' | 'dca' | 'breakout';

/**
 * Estrategias habilitadas, en orden de evaluación (grid, dca, breakout). El DCA siempre; el Grid (pausado, TB-28) y el breakout
 * (archivado, TB-34) solo si su `enabled` es true.
 */
export function enabledStrategies(
  gridEnabled: boolean = defaultGridConfig.enabled,
  breakoutEnabled: boolean = defaultBreakoutConfig.enabled,
): StrategyName[] {
  const enabled: StrategyName[] = ['dca'];
  if (gridEnabled) enabled.unshift('grid');
  if (breakoutEnabled) enabled.push('breakout');
  return enabled;
}

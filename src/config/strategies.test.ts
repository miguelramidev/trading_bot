// Tests de `enabledStrategies`: el DCA siempre, el Grid y el breakout solo si están habilitados, y por defecto solo el DCA.
import { describe, expect, it } from 'vitest';
import { enabledStrategies } from './strategies.js';

describe('enabledStrategies', () => {
  it('con la config por defecto (Grid pausado, breakout archivado) es solo el DCA', () => {
    expect(enabledStrategies()).toEqual(['dca']);
  });

  it.each([
    [true, false, ['grid', 'dca']],
    [false, true, ['dca', 'breakout']],
    [true, true, ['grid', 'dca', 'breakout']],
  ] as const)('con grid=%s y breakout=%s da %j', (grid, breakout, expected) => {
    expect(enabledStrategies(grid, breakout)).toEqual(expected);
  });
});

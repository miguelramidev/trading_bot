// Prueba que los comandos de la sección "Tendencia de 1h" de docs/backtest.md pasan por los lectores reales de argumentos
// (`backtest`, `candles:sync` y `funding:sync`), con el `<AAAA-MM-DD>` de la doc reemplazado por una fecha.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBacktestCommand } from './backtest-args.js';
import { parseCandlesSyncArgs } from './candles-sync-args.js';

const NOW = Date.parse('2026-03-10T12:07:00Z');
const doc = readFileSync(resolve(import.meta.dirname, '../../docs/backtest.md'), 'utf8');
const section = doc.slice(doc.indexOf('## Tendencia de 1h'), doc.indexOf('## 6. Limitaciones conocidas'));
const commands = [...section.matchAll(/^pnpm (backtest|candles:sync|funding:sync) (.+)$/gm)].map((m) => ({
  name: m[1] ?? '',
  argv: (m[2] ?? '').replace('<AAAA-MM-DD>', '2021-12-31').split(/\s+/),
}));

describe('comandos de la doc de la tendencia de 1h', () => {
  it('la sección trae los dos backtest, tres candles:sync y un funding:sync', () => {
    expect(commands.filter((c) => c.name === 'backtest')).toHaveLength(2);
    expect(commands.filter((c) => c.name === 'candles:sync')).toHaveLength(3);
    expect(commands.filter((c) => c.name === 'funding:sync')).toHaveLength(1);
  });

  it('los backtest de la doc son válidos y cada variante da su stop', () => {
    const stops = commands.filter((c) => c.name === 'backtest').map((c) => parseBacktestCommand(c.argv, ['BTCUSDT'], NOW));
    expect(stops.map((c) => c.kind)).toEqual(['trend', 'trend']);
    expect(stops.map((c) => (c.kind === 'trend' ? c.request.stop : null))).toEqual(['atr', 'swing']);
  });

  it('candles:sync acepta --interval repetido como lo escribe la doc', () => {
    const first = commands.find((c) => c.name === 'candles:sync');
    const request = parseCandlesSyncArgs(first?.argv ?? [], { symbols: ['BTCUSDT'], intervals: ['1h'] }, NOW);
    expect(request.symbols).toEqual(['BTCUSDT']);
    expect([...request.intervals].sort()).toEqual(['15m', '1h']);
  });

  it('los otros candles:sync y el funding:sync de la doc son válidos', () => {
    for (const c of commands.filter((x) => x.name === 'candles:sync')) {
      expect(() => parseCandlesSyncArgs(c.argv, { symbols: ['BTCUSDT'], intervals: ['1h'] }, NOW)).not.toThrow();
    }
    const funding = commands.find((c) => c.name === 'funding:sync');
    expect(() => parseCandlesSyncArgs(funding?.argv ?? [], { symbols: ['BTCUSDT'], intervals: ['1h'] }, NOW, { allowInterval: false })).not.toThrow();
  });
});

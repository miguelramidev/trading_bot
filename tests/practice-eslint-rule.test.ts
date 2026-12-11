// Prueba la regla de ESLint del panel de práctica (regla 1 del CLAUDE.md): en src/practice/** y en los archivos del comando practice,
// importar el adaptador de Binance (exchange/index.js), el SDK @binance/* o ws es error; exchange/types.js (solo tipos) pasa.
import { ESLint } from 'eslint';
import { describe, expect, it, vi } from 'vitest';

const eslint = new ESLint({ cwd: import.meta.dirname + '/..' });

// La primera pasada de ESLint con tipos tarda: con la suite completa en paralelo supera los 5 s por defecto.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

async function ruleErrors(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports').map((m) => m.message);
}

// Archivos que existen en el proyecto (el servicio de tipos de ESLint los necesita); el contenido que se lintea es el del test.
const FILES = ['src/practice/http.ts', 'src/commands/practice.ts', 'src/commands/practice-args.ts'];

describe.each(FILES)('no-restricted-imports en %s', (file) => {
  it('rechaza importar el adaptador de exchange', async () => {
    const errors = await ruleErrors("import { x } from '../exchange/index.js';\nvoid x;\n", file);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('regla 1');
  });

  it('rechaza importar el SDK de Binance', async () => {
    const errors = await ruleErrors("import { y } from '@binance/derivatives-trading-usds-futures';\nvoid y;\n", file);
    expect(errors).toHaveLength(1);
  });

  it('rechaza importar ws', async () => {
    expect(await ruleErrors("import { WebSocket } from 'ws';\nvoid WebSocket;\n", file)).toHaveLength(1);
  });

  it('rechaza otro archivo de exchange, como el cliente REST', async () => {
    expect(await ruleErrors("import { z } from '../exchange/binance-adapter.js';\nvoid z;\n", file)).toHaveLength(1);
  });

  it('deja importar los tipos de exchange/types.js', async () => {
    expect(await ruleErrors("import type { Candle } from '../exchange/types.js';\nexport type C = Candle;\n", file)).toEqual([]);
  });
});

describe('no-restricted-imports fuera del panel', () => {
  it('en src/backtest/ el adaptador de exchange sigue permitido y el SDK de Binance no', async () => {
    const file = 'src/backtest/types.ts';
    expect(await ruleErrors("import { x } from '../exchange/index.js';\nvoid x;\n", file)).toEqual([]);
    expect(await ruleErrors("import { y } from '@binance/derivatives-trading-usds-futures';\nvoid y;\n", file)).toHaveLength(1);
  });
});

// Prueba las reglas de ESLint del cliente web del panel de práctica (TB-46): sin Date (salvo format/reveal.ts), sin módulos de Node,
// sin código de src/ (salvo el contrato), lightweight-charts solo en web/src/chart/, reglas de hooks, y la regla 1 de src/practice/** intacta.
// ESLint con projectService exige que el archivo exista: el test crea archivos de fixture vacíos en web/src/ (solo los que falten) y los borra al terminar.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const root = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: root });

// La primera pasada de ESLint con tipos tarda: con la suite completa en paralelo supera los 5 s por defecto.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const FIXTURES = [
  'web/src/lint-fixture.ts',
  'web/src/lint-fixture-view.tsx',
  'web/src/format/reveal.ts',
  'web/src/chart/lint-fixture.ts',
];
const created: string[] = [];
const createdDirs: string[] = [];

beforeAll(() => {
  for (const rel of FIXTURES) {
    const abs = join(root, rel);
    if (existsSync(abs)) continue;
    const dir = dirname(abs);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      createdDirs.push(dir);
    }
    writeFileSync(abs, 'export {};\n');
    created.push(abs);
  }
});

afterAll(() => {
  for (const abs of created) rmSync(abs, { force: true });
  for (const dir of createdDirs.reverse()) rmSync(dir, { recursive: true, force: true });
});

async function errors(code: string, filePath: string, ruleId: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  const messages = result?.messages ?? [];
  const parsing = messages.filter((m) => m.ruleId === null && m.fatal);
  expect(parsing, 'el archivo no se pudo analizar').toEqual([]);
  return messages.filter((m) => m.ruleId === ruleId).map((m) => m.message);
}

describe('no-restricted-globals: Date en el cliente web', () => {
  it('rechaza new Date() en web/src/', async () => {
    expect(await errors('export const d = new Date();\n', 'web/src/lint-fixture.ts', 'no-restricted-globals')).toHaveLength(1);
  });

  it('rechaza Date.now() en web/src/', async () => {
    expect(await errors('export const n = Date.now();\n', 'web/src/lint-fixture.ts', 'no-restricted-globals')).toHaveLength(1);
  });

  it('rechaza Date también en un .tsx', async () => {
    const code = 'export const A = () => <p>{new Date().getTime()}</p>;\n';
    expect(await errors(code, 'web/src/lint-fixture-view.tsx', 'no-restricted-globals')).toHaveLength(1);
  });

  it('deja usar Date en web/src/format/reveal.ts', async () => {
    const code = 'export const d = new Date();\nexport const n = Date.now();\n';
    expect(await errors(code, 'web/src/format/reveal.ts', 'no-restricted-globals')).toEqual([]);
  });
});

describe('no-restricted-imports: imports del cliente web', () => {
  const file = 'web/src/lint-fixture.ts';

  it('rechaza importar node:fs', async () => {
    const msgs = await errors("import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n", file, 'no-restricted-imports');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('Node');
  });

  it('rechaza importar código de src/ (por ejemplo backtest)', async () => {
    const code = "import { x } from '../../src/backtest/types.js';\nexport const y = x;\n";
    const msgs = await errors(code, file, 'no-restricted-imports');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('contrato');
  });

  it('rechaza importar otro archivo de src/practice que no sea el contrato', async () => {
    const code = "import { x } from '../../src/practice/http.js';\nexport const y = x;\n";
    expect(await errors(code, file, 'no-restricted-imports')).toHaveLength(1);
  });

  it('deja importar el contrato src/practice/contract', async () => {
    const code = "import type { Foo } from '../../src/practice/contract';\nexport type F = Foo;\n";
    expect(await errors(code, file, 'no-restricted-imports')).toEqual([]);
  });

  it('deja importar el contrato con extensión .js', async () => {
    const code = "import type { Foo } from '../../src/practice/contract.js';\nexport type F = Foo;\n";
    expect(await errors(code, file, 'no-restricted-imports')).toEqual([]);
  });
});

describe('no-restricted-imports: lightweight-charts', () => {
  const code = "import { createChart } from 'lightweight-charts';\nexport const c = createChart;\n";

  it('rechaza importarlo fuera de web/src/chart/', async () => {
    const msgs = await errors(code, 'web/src/lint-fixture.ts', 'no-restricted-imports');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('chart');
  });

  it('lo deja importar dentro de web/src/chart/', async () => {
    expect(await errors(code, 'web/src/chart/lint-fixture.ts', 'no-restricted-imports')).toEqual([]);
  });

  it('dentro de web/src/chart/ sigue prohibido importar node:*', async () => {
    const msgs = await errors("import { x } from 'node:fs';\nexport const y = x;\n", 'web/src/chart/lint-fixture.ts', 'no-restricted-imports');
    expect(msgs).toHaveLength(1);
  });
});

describe('react-hooks', () => {
  it('rechaza un hook llamado dentro de un if', async () => {
    const code = [
      "import { useState } from 'react';",
      'export function Panel({ on }: { on: boolean }) {',
      '  if (on) {',
      '    const [n] = useState(0);',
      '    return <p>{n}</p>;',
      '  }',
      '  return null;',
      '}',
      '',
    ].join('\n');
    expect(await errors(code, 'web/src/lint-fixture-view.tsx', 'react-hooks/rules-of-hooks')).toHaveLength(1);
  });

  it('deja un hook llamado en el nivel superior del componente', async () => {
    const code = [
      "import { useState } from 'react';",
      'export function Panel() {',
      '  const [n] = useState(0);',
      '  return <p>{n}</p>;',
      '}',
      '',
    ].join('\n');
    expect(await errors(code, 'web/src/lint-fixture-view.tsx', 'react-hooks/rules-of-hooks')).toEqual([]);
  });
});

describe('control: regla 1 en src/practice/**', () => {
  it('sigue bloqueando exchange/index.js', async () => {
    const msgs = await errors("import { x } from '../exchange/index.js';\nvoid x;\n", 'src/practice/http.ts', 'no-restricted-imports');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('regla 1');
  });
});

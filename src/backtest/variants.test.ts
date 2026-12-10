// Prueba el registro de variantes (TB-29): lectura del archivo línea por línea, armado del registro de una corrida y conteo por
// estrategia y período que se superponen.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { StudyConfigs } from './study.js';
import { countVariants, parseVariantLines, variantLine, variantRecordOf, type VariantRecord } from './variants.js';

const configs: StudyConfigs = { grid: defaultGridConfig, dca: { ...defaultDcaConfig, minDcaOrders: 1 }, risk: defaultRiskConfig, backtest: defaultBacktestConfig };
const AT = Date.UTC(2026, 11, 9, 12, 0, 0);

function record(over: Partial<VariantRecord>): VariantRecord {
  return { at: '2026-12-09T12:00:00.000Z', strategies: ['dca'], mode: 'single', symbols: ['SOLUSDT'], from: '2025-01-01', to: '2025-06-30', tried: { dca: 1 }, params: {}, ...over };
}

describe('variantRecordOf', () => {
  const run = { strategies: ['dca', 'grid'] as const, mode: 'study' as const, symbols: ['SOLUSDT'], from: '2025-01-01', to: '2025-06-30', capital: 'fixed' as const };

  it('en el estudio cuenta todos los candidatos de cada estrategia', () => {
    const r = variantRecordOf(run, configs, AT);
    expect(r.tried).toEqual({ dca: 4, grid: 3 });
    expect(r.params).toEqual({ dcaTakeProfitCandidates: [0.01, 0.015, 0.02, 0.03], dailyTrendFilter: true, minStopDistancePct: 0.03, dcaOrders: { min: 1, max: 2 }, gridRangeCandidates: [30, 40, 50] });
    expect(r.at).toBe('2026-12-09T12:00:00.000Z');
  });

  it('en la corrida suelta cuenta una variante con el valor pedido y solo de las estrategias corridas', () => {
    const custom = { ...configs, dca: { ...defaultDcaConfig, minDcaOrders: 1, takeProfitPct: 0.02 } };
    const r = variantRecordOf({ ...run, strategies: ['dca'], mode: 'single', capital: 'ladder' }, custom, AT);
    expect(r.tried).toEqual({ dca: 1 });
    expect(r.params).toEqual({ capital: 'ladder', dcaTakeProfitPct: 0.02, dailyTrendFilter: true, minStopDistancePct: 0.03, dcaOrders: { min: 1, max: 2 } });
  });

  it('registra las órdenes, el stop mínimo y el filtro diario de la base y de las ajustadas, y una línea vieja sin ellos se sigue leyendo', () => {
    const single = { ...run, strategies: ['dca'] as const, mode: 'single' as const, capital: 'fixed' as const };
    const fixed = { ...configs, dca: { ...defaultDcaConfig, minDcaOrders: 1, maxDcaOrders: 1 } };
    expect(variantRecordOf(single, fixed, AT).params).toMatchObject({ dcaOrders: { min: 1, max: 1 }, dailyTrendFilter: true, minStopDistancePct: 0.03 });
    const base = { ...configs, dca: { ...defaultDcaConfig, minDcaOrders: 2, maxDcaOrders: 5, minStopDistancePct: 0, dailyTrendFilter: false } };
    expect(variantRecordOf(single, base, AT).params).toMatchObject({ dcaOrders: { min: 2, max: 5 }, dailyTrendFilter: false, minStopDistancePct: 0 });
    const old = record({ params: { capital: 'fixed', dcaTakeProfitPct: 0.015 } });
    expect(parseVariantLines(variantLine(old))).toEqual([old]);
  });
});

describe('parseVariantLines', () => {
  it('lee lo que escribe variantLine e ignora las líneas vacías', () => {
    const a = record({});
    const b = record({ strategies: ['grid'], tried: { grid: 3 } });
    const text = `${variantLine(a)}\n\n${variantLine(b)}\n`;
    expect(parseVariantLines(text)).toEqual([a, b]);
    expect(parseVariantLines('')).toEqual([]);
  });

  it('rechaza una línea que no es JSON o no es un registro, con su número', () => {
    expect(() => parseVariantLines(`${variantLine(record({}))}\nno es json`)).toThrow('línea 2: no es JSON');
    expect(() => parseVariantLines('{"at":"x"}')).toThrow('línea 1: registro inválido');
  });

  it('el error dice la ruta y qué hacer', () => {
    expect(() => parseVariantLines('basura', 'data/backtest/variants.jsonl')).toThrow(
      'data/backtest/variants.jsonl, línea 1: no es JSON. Corregí o quitá esa línea; borrar el archivo pierde el conteo.',
    );
  });

  it('acepta un BOM al inicio del archivo', () => {
    const a = record({});
    expect(parseVariantLines(`\uFEFF${variantLine(a)}\n`)).toEqual([a]);
  });
});

describe('parseVariantLines, casos borde', () => {
  it('un archivo vacío, solo con saltos o espacios da lista vacía', () => {
    expect(parseVariantLines('\n\n')).toEqual([]);
    expect(parseVariantLines('  \n\t\n')).toEqual([]);
  });

  it('lee líneas con final de línea de Windows', () => {
    const a = record({});
    expect(parseVariantLines(`${variantLine(a)}\r\n${variantLine(a)}\r\n`)).toEqual([a, a]);
  });

  it('rechaza un registro con claves de más, con su número de línea', () => {
    const extra = JSON.stringify({ ...record({}), extra: 1 });
    expect(() => parseVariantLines(`${variantLine(record({}))}\n\n${extra}`)).toThrow('línea 3: registro inválido');
  });

  it('rechaza fechas mal formadas, estrategias desconocidas y variantes en 0 o decimales', () => {
    for (const bad of [{ from: '2025-1-1' }, { to: 'ayer' }, { strategies: ['forex'] }, { strategies: [] }, { tried: { dca: 0 } }, { tried: { dca: 1.5 } }, { mode: 'otro' }]) {
      expect(() => parseVariantLines(JSON.stringify({ ...record({}), ...bad }))).toThrow('línea 1: registro inválido');
    }
  });

  it('rechaza JSON que no es un objeto', () => {
    for (const bad of ['null', '[]', '5', '"x"']) expect(() => parseVariantLines(bad)).toThrow('línea 1');
  });
});

describe('countVariants', () => {
  const query = { strategies: ['dca'] as const, from: '2025-04-01', to: '2025-09-30' };

  it('suma las variantes de la estrategia en los períodos que se superponen', () => {
    const records = [record({ tried: { dca: 4 }, strategies: ['dca', 'grid'] }), record({ from: '2025-05-01', to: '2025-12-31', tried: { dca: 1 } })];
    expect(countVariants(records, query)).toEqual({ grid: 0, dca: 5 });
  });

  it('no cuenta los períodos que no se superponen y sí los que comparten un solo día', () => {
    const before = record({ from: '2024-01-01', to: '2025-03-31' });
    const touching = record({ from: '2025-09-30', to: '2025-12-31' });
    const after = record({ from: '2025-10-01', to: '2025-12-31' });
    expect(countVariants([before, after], query).dca).toBe(0);
    expect(countVariants([touching], query).dca).toBe(1);
  });

  it('cuenta por estrategia: una corrida de otra estrategia no suma', () => {
    const gridOnly = record({ strategies: ['grid'], tried: { grid: 3 } });
    expect(countVariants([gridOnly], query)).toEqual({ grid: 0, dca: 0 });
    expect(countVariants([gridOnly], { ...query, strategies: ['grid', 'dca'] })).toEqual({ grid: 3, dca: 0 });
  });

  it('el período de un solo día se superpone con un registro que lo contiene o lo toca', () => {
    const day = { strategies: ['dca'] as const, from: '2025-06-30', to: '2025-06-30' };
    expect(countVariants([record({})], day).dca).toBe(1);
    expect(countVariants([record({ from: '2025-06-30', to: '2025-06-30' })], day).dca).toBe(1);
    expect(countVariants([record({ from: '2025-07-01', to: '2025-07-31' })], day).dca).toBe(0);
    expect(countVariants([record({ from: '2025-05-01', to: '2025-06-29' })], day).dca).toBe(0);
  });

  it('una corrida de dca y grid suma cada estrategia por separado', () => {
    const both = record({ strategies: ['dca', 'grid'], tried: { dca: 4, grid: 3 } });
    expect(countVariants([both, both], { ...query, strategies: ['dca', 'grid'] })).toEqual({ grid: 6, dca: 8 });
  });

  it('sin registros todo es 0', () => {
    expect(countVariants([], query)).toEqual({ grid: 0, dca: 0 });
  });
});

// Prueba el registro de variantes (TB-29): lectura del archivo línea por línea, armado del registro de una corrida y conteo por
// estrategia y período que se superponen.
import { describe, expect, it } from 'vitest';
import { defaultBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig as breakoutDefaults } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import type { StudyConfigs } from './study.js';
import { countVariants, parseVariantLines, variantLine, variantRecordOf, type VariantRecord } from './variants.js';

/** El breakout viene archivado y en 1d (TB-34); estas pruebas parten de la variante 4h habilitada. */
const defaultBreakoutConfig = { ...breakoutDefaults, enabled: true, timeframe: '4h' as const };

const configs: StudyConfigs = { grid: defaultGridConfig, dca: { ...defaultDcaConfig, minDcaOrders: 1 }, breakout: defaultBreakoutConfig, risk: defaultRiskConfig, backtest: defaultBacktestConfig };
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

describe('breakout en las variantes (TB-34)', () => {
  const run = { strategies: ['breakout'] as const, mode: 'study' as const, symbols: ['SOLUSDT'], from: '2025-01-01', to: '2025-06-30', capital: 'fixed' as const };

  it('el breakout cuenta 1 variante por corrida, también en el estudio, y registra su temporalidad', () => {
    const r = variantRecordOf(run, configs, AT);
    expect(r.tried).toEqual({ breakout: 1 });
    expect(r.params).toEqual({ breakoutTimeframe: '4h' });
    const daily = variantRecordOf({ ...run, mode: 'single' }, { ...configs, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } }, AT);
    expect(daily.tried).toEqual({ breakout: 1 });
    expect(daily.params).toEqual({ capital: 'fixed', breakoutTimeframe: '1d' });
  });

  it('con DCA y breakout cuenta cada uno por separado', () => {
    const r = variantRecordOf({ ...run, strategies: ['dca', 'breakout'] }, configs, AT);
    expect(r.tried).toEqual({ dca: 4, breakout: 1 });
  });

  it('el registro del breakout es válido para el esquema y correr 4h y 1d en el mismo período cuenta 2', () => {
    const a = variantRecordOf(run, configs, AT);
    const b = variantRecordOf(run, { ...configs, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } }, AT);
    const parsed = parseVariantLines([variantLine(a), variantLine(b)].join('\n'));
    expect(parsed).toEqual([a, b]);
    expect(countVariants(parsed, { strategies: ['breakout'], from: '2025-01-01', to: '2025-06-30' }).breakout).toBe(2);
  });

  it('el conteo del breakout solo aparece si se pide: las consultas de DCA y Grid dan lo de siempre', () => {
    const r = record({ strategies: ['breakout'], tried: { breakout: 1 } });
    expect(countVariants([r], { strategies: ['dca'], from: '2025-01-01', to: '2025-06-30' })).toEqual({ grid: 0, dca: 0 });
    expect(countVariants([], { strategies: ['dca', 'breakout'], from: '2025-01-01', to: '2025-06-30' })).toEqual({ grid: 0, dca: 0, breakout: 0 });
  });
});

describe('breakout en el registro: líneas viejas y combinaciones (TB-34, parte 2)', () => {
  // Línea tal como la escribía la versión anterior (sin breakout), escrita a mano.
  const OLD_LINE =
    '{"at":"2026-12-01T10:00:00.000Z","strategies":["dca","grid"],"mode":"study","symbols":["SOLUSDT"],"from":"2025-01-01","to":"2025-06-30","tried":{"dca":4,"grid":3},"params":{"dcaTakeProfitCandidates":[0.01,0.015,0.02,0.03],"gridRangeCandidates":[30,40,50]}}';
  const OLD_SINGLE =
    '{"at":"2026-12-02T10:00:00.000Z","strategies":["dca"],"mode":"single","symbols":["SOLUSDT"],"from":"2025-03-01","to":"2025-04-30","tried":{"dca":1},"params":{"capital":"fixed","dcaTakeProfitPct":0.015}}';
  const period = { from: '2025-01-01', to: '2025-06-30' };

  it('las líneas viejas se leen y cuentan igual; el breakout solo aparece si se lo pide, y ahí da 0', () => {
    const records = parseVariantLines(`${OLD_LINE}\n${OLD_SINGLE}\n`);
    expect(records).toHaveLength(2);
    const without = countVariants(records, { strategies: ['dca', 'grid'], ...period });
    expect(without).toEqual({ grid: 3, dca: 5 });
    expect(Object.keys(without).sort()).toEqual(['dca', 'grid']);
    expect(countVariants(records, { strategies: ['dca', 'grid', 'breakout'], ...period })).toEqual({ grid: 3, dca: 5, breakout: 0 });
  });

  it('el registro del breakout se suma a las líneas viejas sin tocar su conteo', () => {
    const old = parseVariantLines(OLD_LINE);
    const nuevo = variantRecordOf({ strategies: ['breakout'], mode: 'study', symbols: ['SOLUSDT'], from: '2025-02-01', to: '2025-03-31', capital: 'fixed' }, configs, AT);
    const all = parseVariantLines([OLD_LINE, variantLine(nuevo)].join('\n'));
    expect(old).toHaveLength(1);
    expect(countVariants(all, { strategies: ['dca', 'grid', 'breakout'], ...period })).toEqual({ grid: 3, dca: 4, breakout: 1 });
  });

  it('un estudio con las tres estrategias cuenta 4, 3 y 1 y registra los parámetros de cada una', () => {
    const r = variantRecordOf({ strategies: ['dca', 'grid', 'breakout'], mode: 'study', symbols: ['SOLUSDT'], from: '2025-01-01', to: '2025-06-30', capital: 'fixed' }, configs, AT);
    expect(r.tried).toEqual({ dca: 4, grid: 3, breakout: 1 });
    expect(r.params).toMatchObject({ gridRangeCandidates: [30, 40, 50], dcaTakeProfitCandidates: [0.01, 0.015, 0.02, 0.03], breakoutTimeframe: '4h' });
    expect(parseVariantLines(variantLine(r))).toEqual([r]);
    expect(countVariants([r], { strategies: ['dca', 'grid', 'breakout'], ...period })).toEqual({ grid: 3, dca: 4, breakout: 1 });
  });

  it('correr el breakout de 4h y de 1d en el mismo período da 2, y en períodos que no se superponen no se suman', () => {
    const run = { strategies: ['breakout'] as const, mode: 'single' as const, symbols: ['SOLUSDT'], capital: 'fixed' as const };
    const h4 = variantRecordOf({ ...run, from: '2025-01-01', to: '2025-03-31' }, configs, AT);
    const d1 = variantRecordOf({ ...run, from: '2025-03-31', to: '2025-06-30' }, { ...configs, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } }, AT);
    const later = variantRecordOf({ ...run, from: '2025-07-01', to: '2025-09-30' }, configs, AT);
    const records = parseVariantLines([h4, d1, later].map(variantLine).join('\n'));
    expect(countVariants(records, { strategies: ['breakout'], from: '2025-03-01', to: '2025-04-30' }).breakout).toBe(2);
    expect(countVariants(records, { strategies: ['breakout'], from: '2025-01-01', to: '2025-12-31' }).breakout).toBe(3);
    expect(countVariants(records, { strategies: ['breakout'], from: '2026-01-01', to: '2026-12-31' }).breakout).toBe(0);
  });

  it('el breakout cuenta una sola vez por corrida aunque se pidan varios pares', () => {
    const r = variantRecordOf({ strategies: ['breakout'], mode: 'study', symbols: ['SOLUSDT', 'ETHUSDT', 'BTCUSDT'], from: '2025-01-01', to: '2025-06-30', capital: 'fixed' }, configs, AT);
    expect(r.tried).toEqual({ breakout: 1 });
  });

  it('rechaza un registro con breakout en 0 o decimal', () => {
    for (const bad of [{ tried: { breakout: 0 } }, { tried: { breakout: 1.5 } }]) {
      expect(() => parseVariantLines(JSON.stringify({ ...record({ strategies: ['breakout'] }), ...bad }))).toThrow('línea 1: registro inválido');
    }
  });

  it('una corrida de breakout no suma al DCA ni al Grid aunque se pidan los tres', () => {
    const r = record({ strategies: ['breakout'], tried: { breakout: 1 } });
    expect(countVariants([r], { strategies: ['dca', 'grid', 'breakout'], from: '2025-01-01', to: '2025-06-30' })).toEqual({ grid: 0, dca: 0, breakout: 1 });
  });
});

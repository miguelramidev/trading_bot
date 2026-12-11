// Registro de variantes probadas (TB-29): cada corrida de `pnpm backtest` deja una línea en `data/backtest/variants.jsonl`, y el
// conteo de variantes por estrategia y período que se superponen sale de ahí. Funciones puras: leer y escribir el archivo lo hace
// el comando. Fechas AAAA-MM-DD (UTC), que se comparan como texto.
import { z } from 'zod';
import type { StudyConfigs } from './study.js';

/** Estrategias que se cuentan. */
const STRATEGIES = ['grid', 'dca', 'breakout', 'trend', 'grid1h'] as const;
type CountedStrategy = (typeof STRATEGIES)[number];

const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const variantRecordSchema = z.strictObject({
  /** Momento de la corrida (ISO 8601, UTC). */
  at: z.string(),
  strategies: z.array(z.enum(STRATEGIES)).min(1),
  mode: z.enum(['study', 'single']),
  symbols: z.array(z.string()),
  from: dayText,
  to: dayText,
  /** Variantes de parámetro evaluadas por estrategia en esta corrida (en el estudio, todos los candidatos; en la suelta, 1). */
  tried: z.record(z.string(), z.number().int().positive()),
  /** Parámetros usados (los candidatos en el estudio; los valores pedidos en la corrida suelta). */
  params: z.record(z.string(), z.unknown()),
});

/** Una línea del registro. */
export type VariantRecord = z.infer<typeof variantRecordSchema>;

/** Variantes probadas por estrategia en los períodos que se superponen con el pedido. */
/** `breakout`, `trend` y `grid1h` solo aparecen si se pidieron en la consulta (así el conteo de Grid y DCA no cambia). */
export type VariantCount = Record<'grid' | 'dca', number> & { breakout?: number; trend?: number; grid1h?: number };

/** Estrategias y período (AAAA-MM-DD, inclusive) del que se quiere el conteo. */
export interface VariantQuery {
  strategies: readonly CountedStrategy[];
  from: string;
  to: string;
}

/**
 * Lee el texto de `variants.jsonl` (una línea JSON por corrida; las vacías y un BOM al inicio se ignoran). `source` es la ruta, para los mensajes.
 * @throws Error con la ruta y el número de línea si alguna no es un registro válido; hay que corregirla o quitarla a mano.
 */
export function parseVariantLines(text: string, source = 'variants.jsonl'): VariantRecord[] {
  const records: VariantRecord[] = [];
  const fix = 'Corregí o quitá esa línea; borrar el archivo pierde el conteo.';
  text.replace(/^\uFEFF/, '').split('\n').forEach((line, index) => {
    if (line.trim() === '') return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`${source}, línea ${index + 1}: no es JSON. ${fix}`);
    }
    const parsed = variantRecordSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`${source}, línea ${index + 1}: registro inválido (${parsed.error.issues[0]?.message ?? ''}). ${fix}`);
    records.push(parsed.data);
  });
  return records;
}

/** La línea (sin salto de final) que se agrega al archivo. */
export function variantLine(record: VariantRecord): string {
  return JSON.stringify(record);
}

/**
 * Cuenta, por cada estrategia pedida, las variantes de las corridas que la incluyen y cuyo período se superpone con
 * `[from, to]` (superposición inclusive: compartir un solo día cuenta). Las estrategias no pedidas quedan en 0.
 */
export function countVariants(records: readonly VariantRecord[], query: VariantQuery): VariantCount {
  const counts: VariantCount = {
    grid: 0, dca: 0,
    ...(query.strategies.includes('breakout') ? { breakout: 0 } : {}),
    ...(query.strategies.includes('trend') ? { trend: 0 } : {}),
    ...(query.strategies.includes('grid1h') ? { grid1h: 0 } : {}),
  };
  for (const record of records) {
    if (record.from > query.to || query.from > record.to) continue;
    for (const strategy of query.strategies) counts[strategy] = (counts[strategy] ?? 0) + (record.tried[strategy] ?? 0);
  }
  return counts;
}

/** La corrida que se registra: lo que pidió el comando (fechas AAAA-MM-DD) y el modo. */
export interface VariantRun {
  strategies: readonly CountedStrategy[];
  mode: 'study' | 'single';
  symbols: readonly string[];
  from: string;
  to: string;
  capital: 'fixed' | 'ladder';
}

/**
 * Arma el registro de una corrida. El estudio prueba todos los candidatos de cada estrategia (`dcaTakeProfitCandidates`,
 * `gridRangeCandidates`); la corrida suelta, un solo valor (el de `configs`, con lo que haya pedido el comando). El breakout no tiene
 * candidatos: cuenta 1 variante por corrida, la de su temporalidad (`breakoutTimeframe`).
 */
export function variantRecordOf(run: VariantRun, configs: StudyConfigs, at: number): VariantRecord {
  const study = run.mode === 'study';
  const tried: Record<string, number> = {};
  const params: Record<string, unknown> = study ? {} : { capital: run.capital };
  if (run.strategies.includes('dca')) {
    tried['dca'] = study ? configs.backtest.dcaTakeProfitCandidates.length : 1;
    if (study) params['dcaTakeProfitCandidates'] = configs.backtest.dcaTakeProfitCandidates;
    else params['dcaTakeProfitPct'] = configs.dca.takeProfitPct;
    // Lo que cambia el DCA además del TP: con cuántas órdenes, si el filtro diario está y el stop mínimo (TB-32).
    params['dailyTrendFilter'] = configs.dca.dailyTrendFilter;
    params['minStopDistancePct'] = configs.dca.minStopDistancePct;
    params['dcaOrders'] = { min: configs.dca.minDcaOrders, max: configs.dca.maxDcaOrders };
  }
  if (run.strategies.includes('grid')) {
    tried['grid'] = study ? configs.backtest.gridRangeCandidates.length : 1;
    if (study) params['gridRangeCandidates'] = configs.backtest.gridRangeCandidates;
    else params['gridRangeCandles'] = configs.grid.rangeCandles;
  }
  if (run.strategies.includes('breakout')) {
    tried['breakout'] = 1;
    params['breakoutTimeframe'] = configs.breakout.timeframe;
  }
  return { at: new Date(at).toISOString(), strategies: [...run.strategies], mode: run.mode, symbols: [...run.symbols], from: run.from, to: run.to, tried, params };
}

/** La corrida de la tendencia de 1h (TB-43): un par, una variante de stop (`atr` es la A, `swing` la B) y fechas AAAA-MM-DD. */
export interface TrendVariantRun {
  symbol: string;
  from: string;
  to: string;
  stop: 'atr' | 'swing';
}

/** Registro de una corrida de la tendencia de 1h: cuenta 1 variante de `trend`, aparte de grid, dca y breakout. */
export function trendVariantRecordOf(run: TrendVariantRun, at: number): VariantRecord {
  return {
    at: new Date(at).toISOString(),
    strategies: ['trend'],
    mode: 'single',
    symbols: [run.symbol],
    from: run.from,
    to: run.to,
    tried: { trend: 1 },
    params: { trendStop: run.stop, capital: 'compound' },
  };
}

/** La corrida del grid de 1h (TB-44): un par, la ventana del rango en horas (24 o 48) y fechas AAAA-MM-DD. */
export interface GridHourlyVariantRun {
  symbol: string;
  from: string;
  to: string;
  windowHours: 24 | 48;
}

/** Registro de una corrida del grid de 1h: cuenta 1 variante de `grid1h`, aparte del Grid de 4h (`grid`). */
export function gridHourlyVariantRecordOf(run: GridHourlyVariantRun, at: number): VariantRecord {
  return {
    at: new Date(at).toISOString(),
    strategies: ['grid1h'],
    mode: 'single',
    symbols: [run.symbol],
    from: run.from,
    to: run.to,
    tried: { grid1h: 1 },
    params: { gridWindowHours: run.windowHours, capital: 'compound' },
  };
}

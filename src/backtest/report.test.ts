// Prueba el informe del backtest (TB-16, parte 7): el JSON (`schemaVersion` 1, aclaración de qué mide, reglas de llenado, un punto de
// patrimonio por día, fechas ISO) y las tablas de consola (primera sección, columnas, "sin significancia", veredicto). Parte de un
// estudio corrido sobre velas sintéticas (tests/helpers/backtest-scenarios.ts); sin red, base ni reloj.
import { describe, expect, it } from 'vitest';
import { cycleBars, symbolDataFrom1h, T0, fastRegimeConfig, type Cycle } from '../../tests/helpers/backtest-scenarios.js';
import { defaultBacktestConfig, parseBacktestConfig } from '../config/backtest.js';
import { defaultBreakoutConfig as breakoutDefaults } from '../config/breakout.js';
import { defaultDcaConfig } from '../config/dca.js';
import { defaultGridConfig } from '../config/grid.js';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultValidationConfig } from '../config/validation.js';
import { BREAKOUT_FILL_RULES, FILL_RULES, REPORT_SCHEMA_VERSION, WHAT_IT_MEASURES, renderSingle, renderStudy, runReportJson, singleJson, studyJson, type Protocol, type ReportMeta } from './report.js';
import type { BacktestTrade } from './engine.js';
import { costsOf, runSingle, runStudy, type StudyConfigs } from './study.js';

/** El breakout viene archivado y en 1d (TB-34); estas pruebas parten de la variante 4h habilitada. */
const defaultBreakoutConfig = { ...breakoutDefaults, enabled: true, timeframe: '4h' as const };

const DAY = 86_400_000;
const SYMBOL = 'SOLUSDT';
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const cycles: Cycle[] = Array.from({ length: 40 }, (_, i) => ({ trend: 30, pullback: 6, after: i % 3 === 2 ? 'stop' : 'tp' }));
const bars = cycleBars(cycles);
const data = { [SYMBOL]: symbolDataFrom1h(SYMBOL, bars) };
const days = Math.floor(bars.length / 24);
const request = { strategies: ['dca', 'grid'] as const, symbols: [SYMBOL], from: T0, to: T0 + days * DAY };

const protocol: Protocol = { validation: defaultValidationConfig, minTrades: defaultBacktestConfig.minTradesForSignificance, variants: { grid: 7, dca: 8 } };
const defaults: StudyConfigs = { grid: defaultGridConfig, dca: defaultDcaConfig, breakout: defaultBreakoutConfig, risk: defaultRiskConfig, backtest: defaultBacktestConfig };
const lenient: StudyConfigs = { ...defaults, backtest: parseBacktestConfig({ minTradesForSignificance: 1, minTradesForApproval: 1, maxDrawdownForApproval: 1 }) };

function metaFor(configs: StudyConfigs, mode: 'study' | 'single' = 'study'): ReportMeta {
  return {
    createdAt: Date.UTC(2026, 2, 10, 9, 30, 15, 789),
    command: { strategy: 'all', symbol: SYMBOL, from: '2024-01-01', to: '2024-03-05', mode },
    data,
    configs: { ...configs, regime: fastRegimeConfig },
    costs: costsOf(configs),
    protocol,
  };
}

const study = runStudy(data, request, defaults);
const approvedStudy = runStudy(data, { ...request, strategies: ['dca'] }, lenient);

function asRecord(value: unknown): Record<string, unknown> {
  expect(value).toBeTypeOf('object');
  return value as Record<string, unknown>;
}

describe('studyJson', () => {
  const json = studyJson(study, metaFor(defaults));

  it('lleva schemaVersion 1 y la hora de la corrida en ISO sin milisegundos', () => {
    expect(REPORT_SCHEMA_VERSION).toBe(1);
    expect(json['schemaVersion']).toBe(1);
    expect(json['createdAt']).toBe('2026-03-10T09:30:15Z');
    expect(json['createdAt']).toMatch(ISO_SECONDS);
  });

  it('dice que mide el sistema solo y no las decisiones del CEO', () => {
    expect(json['whatItMeasures']).toBe(WHAT_IT_MEASURES);
    const text = String(json['whatItMeasures']);
    expect(text).toContain('sistema solo');
    expect(text).toContain('No mide las decisiones del CEO');
  });

  it('incluye las reglas de llenado y los supuestos', () => {
    const assumptions = asRecord(json['assumptions']);
    expect(assumptions['fillRules']).toBe(FILL_RULES);
    expect(String(assumptions['fillRules']).length).toBeGreaterThan(50);
    expect(assumptions['costs']).toEqual({ makerFeeRate: 0.0002, takerFeeRate: 0.0005, slippageRate: 0.0005 });
    expect(Object.keys(asRecord(assumptions['configs']))).toEqual(expect.arrayContaining(['grid', 'dca', 'risk', 'regime', 'backtest']));
    const filters = asRecord(asRecord(assumptions['filters'])[SYMBOL]);
    expect(filters).toMatchObject({ tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 1 });
    expect(String(filters['fetchedAt'])).toMatch(ISO_MS);
  });

  it('guarda el comando tal como se escribió', () => {
    expect(json['command']).toEqual({ strategy: 'all', symbol: SYMBOL, from: '2024-01-01', to: '2024-03-05', mode: 'study' });
  });

  it('resume los datos por par con velas, huecos y funding', () => {
    const d = asRecord(asRecord(json['data'])[SYMBOL]);
    expect(d).toMatchObject({ candles1h: bars.length, candles4h: bars.length / 4, candles1d: data[SYMBOL].candles1d.length, fundingRows: 0, fundingMarkFallbacks: 0, fundingGaps: [] });
    expect(d['historyFrom']).toBe('2024-01-01T00:00:00.000Z');
    expect(d['candleGaps']).toEqual({ '1h': [], '4h': [], '1d': [] });
  });

  it('con velas y huecos diarios los cuenta y los pasa a ISO, sin tocar los de 1h y 4h', () => {
    const base = symbolDataFrom1h(SYMBOL, bars);
    const day = (n: number): number => T0 + n * DAY;
    const candle1d = (n: number): (typeof base.candles1d)[number] => ({
      symbol: SYMBOL, interval: '1d', openTime: day(n), closeTime: day(n + 1) - 1, open: 10, high: 11, low: 9, close: 10, volume: 1, quoteVolume: 10, trades: 1,
    });
    const withDaily = {
      ...base,
      candles1d: [candle1d(0), candle1d(1), candle1d(2)],
      candleGaps: { ...base.candleGaps, '1d': [{ from: day(5), to: day(6), kind: 'gap' as const }] },
    };
    const out = studyJson(study, { ...metaFor(defaults), data: { [SYMBOL]: withDaily } });
    const d = asRecord(asRecord(out['data'])[SYMBOL]);
    expect(d['candles1d']).toBe(3);
    expect(d['candles1h']).toBe(bars.length);
    expect(d['candles4h']).toBe(bars.length / 4);
    expect(asRecord(d['candleGaps'])).toEqual({
      '1h': [],
      '4h': [],
      '1d': [{ from: '2024-01-06T00:00:00.000Z', to: '2024-01-07T00:00:00.000Z', kind: 'gap' }],
    });
  });

  it('trae el corte, la optimización, la validación (base y costos x2), la escalera y la aprobación', () => {
    const split = asRecord(json['split']);
    expect(asRecord(split['optimization'])['from']).toBe('2024-01-01T00:00:00.000Z');
    expect(asRecord(split['optimization'])['to']).toBe(asRecord(split['validation'])['from']);
    const optimization = asRecord(json['optimization']);
    expect((optimization['dca'] as unknown[]).length).toBe(4);
    expect((optimization['grid'] as unknown[]).length).toBe(3);
    expect(asRecord((optimization['dca'] as unknown[])[0])).toMatchObject({ takeProfitPct: 0.01 });
    expect(asRecord((optimization['grid'] as unknown[])[0])).toMatchObject({ rangeCandles: 30 });
    expect(asRecord((optimization['dca'] as unknown[])[0])).toHaveProperty('plateauScore');
    expect(asRecord((optimization['dca'] as unknown[])[0])).toHaveProperty('eligible');
    expect(optimization['chosen']).toEqual(study.optimization.chosen);
    const validation = asRecord(json['validation']);
    expect(Object.keys(validation).sort()).toEqual(['combined', 'dca', 'grid']);
    expect(Object.keys(asRecord(validation['dca'])).sort()).toEqual(['base', 'costsX2']);
    expect(asRecord(json['ladder'])['capitalMode']).toBe('ladder');
    expect(json['approval']).toEqual(study.approval);
  });

  it('con una sola estrategia no trae claves de la otra', () => {
    const only = studyJson(runStudy(data, { ...request, strategies: ['dca'] }, defaults), metaFor(defaults));
    const validation = asRecord(only['validation']);
    expect(Object.keys(validation)).toEqual(['dca']);
    expect(asRecord(only['approval'])).not.toHaveProperty('grid');
    expect(asRecord(only['optimization'])['grid']).toEqual([]);
  });

  it('se puede escribir como JSON y leer de nuevo sin perder nada', () => {
    const text = JSON.stringify(json);
    expect(JSON.parse(text)).toEqual(json);
    expect(text).not.toContain('undefined');
  });

  it('no deja milisegundos numéricos en las fechas: todas son ISO', () => {
    const run = asRecord(asRecord(json['validation'])['combined']);
    const period = asRecord(run['period']);
    expect(String(period['from'])).toMatch(ISO_MS);
    expect(String(period['to'])).toMatch(ISO_MS);
    const trades = run['trades'] as Record<string, unknown>[];
    expect(trades.length).toBeGreaterThan(0);
    for (const trade of trades) {
      expect(String(trade['openedAt'])).toMatch(ISO_MS);
      expect(String(trade['closedAt'])).toMatch(ISO_MS);
    }
  });
});

describe('runReportJson', () => {
  it('guarda un punto de patrimonio por día UTC, el último del día', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed');
    const report = runReportJson(run);
    const daily = report['equityDaily'] as { t: string; equity: number }[];
    const distinctDays = new Set(run.equity.map((p) => new Date(p.t).toISOString().slice(0, 10)));
    expect(run.equity.length).toBeGreaterThan(distinctDays.size);
    expect(daily).toHaveLength(distinctDays.size);
    expect(new Set(daily.map((p) => p.t.slice(0, 10))).size).toBe(daily.length);
    for (const point of daily) expect(point.t).toMatch(ISO_MS);
    // El punto del último día es el último patrimonio de la corrida.
    expect(daily[daily.length - 1]?.equity).toBe(run.equity[run.equity.length - 1]?.equityUsdt);
    // Orden cronológico.
    expect([...daily].sort((a, b) => a.t.localeCompare(b.t))).toEqual(daily);
  });

  it('en la corrida fija no trae etapas; en la escalera sí, con fechas ISO', () => {
    const fixed = runReportJson(runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed'));
    expect(fixed).not.toHaveProperty('stages');
    const ladder = runReportJson(runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'ladder'));
    const stages = ladder['stages'] as Record<string, unknown>[];
    expect(stages.length).toBeGreaterThan(0);
    expect(stages[0]).toMatchObject({ stage: 1, startCapital: 50 });
    expect(String(stages[0]?.['start'])).toMatch(ISO_MS);
  });

  it('trae las métricas, las señales y el detalle por estrategia', () => {
    const report = runReportJson(runSingle(data, request, defaults, 'fixed'));
    expect(Object.keys(report)).toEqual(
      expect.arrayContaining(['params', 'capitalMode', 'period', 'endReason', 'finalCapital', 'metrics', 'signals', 'planStats', 'dcaDetail', 'gridDetail', 'trades', 'equityDaily']),
    );
    expect(asRecord(asRecord(report['metrics'])['all'])).toHaveProperty('expectancyUsdt');
    expect(report['endReason']).toBe('end_of_data');
    expect(report['stageDrawdownWouldPauseAt']).toBeNull();
  });
});

describe('capital fijo y caída de la etapa tomados de la configuración', () => {
  const custom: StudyConfigs = {
    ...defaults,
    backtest: parseBacktestConfig({ fixedCapital: 30, ladderStages: [{ target: 40 }, { deposit: 15, target: 80 }] }),
    risk: { ...defaultRiskConfig, stageDrawdownPause: 0.2 },
  };

  it('el informe de una corrida dice "$30 fijos" y "La caída del 20.0%", no los valores por defecto', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, custom, 'fixed');
    expect(run.fixedCapital).toBe(30);
    expect(run.stageDrawdownPause).toBe(0.2);
    const text = renderSingle(run, protocol);
    expect(text).toContain('$30 fijos');
    expect(text).toContain('La caída del 20.0%');
    expect(text).not.toContain('$20 fijos');
    expect(text).not.toContain('30.0%');
  });

  it('el informe del estudio dice "$30 fijos" y "Señales con $30" y la caída del 20%', () => {
    const text = renderStudy(runStudy(data, request, custom), protocol);
    expect(text).toContain('$30 fijos');
    expect(text).toContain('== Señales con $30 (validación) ==');
    expect(text).toContain('La caída del 20.0%');
    expect(text).not.toContain('$20 fijos');
    expect(text).not.toContain('Señales con $20');
    expect(text).not.toContain('30.0%');
  });
});

describe('señales tomadas que no se abrieron', () => {
  it('el JSON de la corrida publica entriesDropped con el valor de la corrida', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed');
    const withDrops = { ...run, dataNotes: { ...run.dataNotes, entriesDropped: 7 } };
    expect(runReportJson(withDrops)['entriesDropped']).toBe(7);
    expect(runReportJson(run)['entriesDropped']).toBe(run.dataNotes.entriesDropped);
  });

  it('la consola de la validación imprime la línea con el número', () => {
    const base = runStudy(data, request, defaults);
    const dca = base.validation.dca;
    if (dca === undefined) throw new Error('se esperaba la validación de dca');
    const edited = { ...base, validation: { ...base.validation, dca: { ...dca, base: { ...dca.base, dataNotes: { ...dca.base.dataNotes, entriesDropped: 5 } } } } };
    expect(renderStudy(edited, protocol)).toContain('Señales tomadas que no se abrieron (hueco o fin del período): 5');
  });
});

describe('singleJson', () => {
  it('lleva el mismo encabezado y un solo run', () => {
    const run = runSingle(data, request, defaults, 'fixed');
    const json = singleJson(run, metaFor(defaults, 'single'));
    expect(json['schemaVersion']).toBe(1);
    expect(json['whatItMeasures']).toBe(WHAT_IT_MEASURES);
    expect(asRecord(json['assumptions'])['fillRules']).toBe(FILL_RULES);
    expect(asRecord(json['command'])['mode']).toBe('single');
    expect(asRecord(json['run'])['capitalMode']).toBe('fixed');
    expect(json).not.toHaveProperty('split');
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });
});

describe('corrida suelta: costos de estrés y sin setup (TB-32)', () => {
  const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed');

  it('el JSON trae la corrida con costos x2 y su significancia en R', () => {
    const json = singleJson(run, metaFor(defaults, 'single'));
    const stress = asRecord(json['costsX2']);
    expect(asRecord(asRecord(asRecord(stress['run'])['metrics'])['all'])['expectancyR']).toBe(run.costsX2.metrics.all.expectancyR);
    expect(asRecord(stress['significance'])).toHaveProperty('meanR');
    expect(asRecord(stress['significance'])['n']).toBe(run.costsX2.metrics.all.n);
    expect(asRecord(json['run'])).not.toHaveProperty('costsX2');
  });

  it('la consola muestra la expectativa en R con costos x2 junto a la de costos normales', () => {
    const text = renderSingle(run, protocol);
    expect(text).toContain('== Con costos de estrés (x2: comisión, deslizamiento) ==');
    expect(text).toContain(run.costsX2.metrics.all.expectancyR.toFixed(3));
    expect(text).toContain('Exp. R');
  });

  it('el JSON y la consola cuentan los sin setup por código, sin sumarlos a las emitidas', () => {
    const withNoSetups = { ...run, noSetups: { daily_trend_against: 12, daily_trend_none: 3, daily_trend_no_data: 1 } };
    expect(asRecord(runReportJson(withNoSetups))['noSetups']).toEqual(withNoSetups.noSetups);
    const text = renderSingle({ ...withNoSetups, costsX2: run.costsX2 }, protocol);
    expect(text).toContain('Sin setup por la tendencia diaria');
    expect(text).toContain('daily_trend_against 12, daily_trend_none 3, daily_trend_no_data 1');
    expect(text).toContain(`emitidas ${run.signals.emitted},`);
  });

  it('sin sin-setup la consola dice "ninguno"', () => {
    expect(renderSingle(run, protocol)).toContain('una por vela de 1h con retroceso): ninguno');
  });
});

describe('renderStudy', () => {
  const text = renderStudy(study, protocol);

  it('empieza con la sección "Qué mide y qué no"', () => {
    expect(text.trimStart().startsWith('== Qué mide y qué no ==')).toBe(true);
    const first = text.indexOf('== Qué mide y qué no ==');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Optimización')).toBeGreaterThan(first);
    expect(text).toContain('No mide las decisiones del CEO');
  });

  it('muestra las columnas del contrato en la validación', () => {
    const header = text.split('\n').find((line) => line.startsWith('Estrategia'));
    expect(header).toBeDefined();
    for (const column of ['n', 'Aciertos', 'Ganancia prom.', 'Pérdida prom.', 'Exp. USDT', 'Exp. %', 'Exp. R', 'PF', 'DD', 'Racha', 'Comisiones', 'Funding', 'Exp. USDT x2', 'Veredicto']) {
      expect(header?.split(/\s{2,}/)).toContain(column);
    }
  });

  it('tiene las secciones de optimización, validación, señales y escalera', () => {
    expect(text).toMatch(/== Optimización \(2024-01-01 a 2024-02-\d\d, \$50 fijos\) ==/);
    expect(text).toContain('DCA: take profit');
    expect(text).toContain('Grid: rango en velas de 4h');
    expect(text).toContain('== Validación');
    expect(text).toContain('== Señales con $50 (validación) ==');
    expect(text).toContain('== Escalera');
    expect(text).toContain('Etapa 1: 2024-01-01 ($50.00)');
    expect(text).toContain('combinada');
  });

  it('marca el valor elegido y que quedó por defecto por pocas operaciones', () => {
    expect(text).toContain('elegido (por defecto, pocas operaciones)');
    expect(text).toContain('1.5%');
  });

  it('escribe "sin significancia" cuando hay menos de 30 operaciones', () => {
    expect(study.validation.dca?.base.metrics.all.n).toBeLessThan(30);
    expect(text).toContain('sin significancia');
  });

  it('no escribe "sin significancia" cuando todas las corridas alcanzan el mínimo', () => {
    const result = runStudy(data, request, lenient);
    expect(renderStudy(result, protocol)).not.toContain('sin significancia');
  });

  it('el veredicto dice NO con el motivo cuando no aprueba', () => {
    expect(study.approval.dca?.pass).toBe(false);
    expect(text).toMatch(/NO \(.*pocas operaciones \(\d+\)/);
    expect(text).not.toContain('APROBADA');
  });

  it('el veredicto dice APROBADA cuando cumple las tres condiciones', () => {
    expect(approvedStudy.approval.dca?.pass).toBe(true);
    const approved = renderStudy(approvedStudy, protocol);
    expect(approved).toContain('APROBADA');
    expect(approved).not.toMatch(/NO \(/);
  });

  it('con una estrategia sola no muestra la fila ni el rótulo de la otra', () => {
    const only = renderStudy(approvedStudy, protocol);
    expect(only).not.toContain('Grid: rango');
    expect(only).not.toContain('combinada');
    expect(only).not.toMatch(/^grid /m);
  });

  it('no deja valores sin formato (NaN, undefined, Infinity)', () => {
    for (const out of [text, renderStudy(approvedStudy, protocol)]) {
      expect(out).not.toMatch(/NaN|undefined|Infinity|\[object/);
    }
  });
});

describe('renderSingle', () => {
  it('empieza con "Qué mide y qué no" y muestra una fila con las columnas de métricas', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed');
    const text = renderSingle(run, protocol);
    expect(text.trimStart().startsWith('== Qué mide y qué no ==')).toBe(true);
    expect(text).toContain('== Corrida (2024-01-01 a 2024-03-05, $50 fijos) ==');
    const header = text.split('\n').find((line) => line.startsWith('Estrategia'));
    expect(header?.split(/\s{2,}/)).toEqual(expect.arrayContaining(['n', 'Aciertos', 'Exp. USDT', 'PF', 'DD', 'Nota']));
    expect(text).toMatch(/^dca\s/m);
    expect(text).toContain('== Caída de la etapa ==');
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('en modo escalera muestra las etapas', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'ladder');
    const text = renderSingle(run, protocol);
    expect(text).toContain('escalera');
    expect(text).toContain('== Escalera ==');
    expect(text).toContain('Etapa 1: 2024-01-01 ($50.00)');
  });

  it('con menos de 30 operaciones dice "sin significancia"', () => {
    const run = runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed');
    expect(run.metrics.all.n).toBeLessThan(30);
    expect(renderSingle(run, protocol)).toContain('sin significancia');
  });
});

describe('protocolo de validación (TB-29)', () => {
  it('el JSON del estudio cuenta las variantes y trae la significancia de cada validación', () => {
    const json = studyJson(study, metaFor(defaults));
    expect(asRecord(json['variants'])).toEqual({ overlappingPeriod: { grid: 7, dca: 8 }, minTStatistic: 3, powerZ: 0.84 });
    const significance = asRecord(json['significance']);
    expect(Object.keys(significance)).toEqual(['dca', 'grid', 'combined']);
    const dca = asRecord(significance['dca']);
    expect(dca).toMatchObject({ minTStatistic: 3 });
    // el fixture da menos de 30 operaciones: aunque el t fuera alto, no es concluyente
    expect(dca['n']).toBeLessThan(protocol.minTrades);
    expect(dca['conclusion']).toBe('no concluyente');
  });

  it('el JSON de una corrida suelta lleva su significancia', () => {
    const run = runSingle(data, request, defaults, 'fixed');
    const json = singleJson(run, metaFor(defaults, 'single'));
    expect(asRecord(json['significance'])).toHaveProperty('t');
    expect(json['variants']).toBeDefined();
  });

  it('la consola muestra las variantes, la regla t > 3 y "no concluyente" si no se llega al umbral', () => {
    const text = renderStudy(study, protocol);
    expect(text).toContain('== Significancia ==');
    expect(text).toContain('grid 7, dca 8');
    expect(text).toContain(`Ventaja real solo con t > 3, al menos ${protocol.minTrades} operaciones y las necesarias según la fórmula`);
    expect(text).toContain('El papel prueba la ejecución, no la ventaja');
    const strict = { ...protocol, validation: { ...protocol.validation, minTStatistic: 1000 } };
    expect(renderSingle(runSingle(data, request, defaults, 'fixed'), strict)).toContain('no concluyente');
  });
});

describe('protocolo de validación con pocas operaciones (TB-29)', () => {
  it('con menos operaciones que el mínimo la consola no dice "ventaja real" aunque el t sea alto', () => {
    const run = runSingle(data, request, defaults, 'fixed');
    const text = renderSingle(run, { ...protocol, minTrades: run.metrics.all.n + 1, validation: { ...protocol.validation, minTStatistic: 0.001 } });
    expect(text).toContain('no concluyente');
    expect(text).not.toContain('ventaja real (t');
  });
});

describe('protocolo de validación con ventaja alta (TB-29)', () => {
  // 40 operaciones con resultados 1, 2, 3, 4, 5 repetidos en R (riesgo 1): media 3, desvío 1,4322, t = 13,25 > 3; faltan ceil(14,7456 · 2,0513 / 9) = 4.
  const dca = study.validation.dca;
  if (dca === undefined) throw new Error('se esperaba la validación de dca');
  const template = dca.base.trades[0];
  if (template === undefined) throw new Error('se esperaba al menos una operación');
  const trades = Array.from({ length: 40 }, (_, i) => ({ ...template, id: `x${i}`, riskUsdt: 1, netPnlUsdt: (i % 5) + 1 }));
  const edited = { ...study, validation: { ...study.validation, dca: { ...dca, base: { ...dca.base, trades } } } };
  const dcaJson = (p: Protocol): Record<string, unknown> => asRecord(asRecord(studyJson(edited, { ...metaFor(defaults), protocol: p })['significance'])['dca']);

  it('el JSON dice "ventaja real" con t 13,25 y 4 operaciones necesarias', () => {
    const s = dcaJson(protocol);
    expect(s['conclusion']).toBe('ventaja real (t por encima del umbral)');
    expect(s['n']).toBe(40);
    expect(s['meanR']).toBe(3);
    expect(s['t']).toBeCloseTo(13.248, 2);
    expect(s['tradesNeeded']).toBe(4);
  });

  it('la consola muestra la fila de dca con t 13.25 y "ventaja real", sin NaN', () => {
    const text = renderStudy(edited, protocol);
    const row = text.split('\n').find((line) => line.startsWith('dca') && line.includes('13.25'));
    expect(row).toBeDefined();
    expect(row).toContain('ventaja real');
    expect(row).not.toContain('no concluyente');
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('con t por debajo del umbral, o con menos operaciones que el mínimo, no es ventaja real', () => {
    expect(dcaJson({ ...protocol, validation: { ...protocol.validation, minTStatistic: 13.3 } })['conclusion']).toBe('no concluyente');
    expect(dcaJson({ ...protocol, minTrades: 41 })['conclusion']).toBe('no concluyente');
  });

  it('sin operaciones el informe no muestra NaN y dice "no concluyente" con "-"', () => {
    const empty = { ...edited, validation: { ...edited.validation, dca: { ...dca, base: { ...dca.base, trades: [] } } } };
    const s = asRecord(asRecord(studyJson(empty, metaFor(defaults))['significance'])['dca']);
    expect(s).toMatchObject({ n: 0, t: null, tradesNeeded: null, conclusion: 'no concluyente' });
    expect(renderStudy(empty, protocol)).not.toMatch(/NaN|undefined|Infinity/);
  });
});

describe('informe con breakout (TB-34)', () => {
  const breakoutStudy = runStudy(data, { ...request, strategies: ['dca', 'breakout'] }, defaults);
  const breakoutOnly = runStudy(data, { ...request, strategies: ['breakout'] }, defaults);
  const meta = metaFor(defaults);
  const json = studyJson(breakoutStudy, meta);

  it('el JSON suma el breakout en los supuestos, la optimización, la validación, la aprobación y la significancia sin subir la versión', () => {
    expect(json['schemaVersion']).toBe(1);
    expect(asRecord(asRecord(json['assumptions'])['configs'])['breakout']).toEqual(defaultBreakoutConfig);
    const optimization = asRecord(json['optimization']);
    expect(optimization['breakout']).toMatchObject([{ timeframe: '4h', metrics: breakoutStudy.optimization.breakout?.run.metrics.all }]);
    const validation = asRecord(json['validation']);
    expect(Object.keys(asRecord(validation['breakout']))).toEqual(['base', 'costsX2']);
    expect(asRecord(json['approval'])['breakout']).toEqual(breakoutStudy.approval.breakout);
    expect(Object.keys(validation)).toEqual(expect.arrayContaining(['dca', 'breakout', 'combined']));
  });

  it('el t de todo el período usa las operaciones de la corrida continua', () => {
    const significance = asRecord(asRecord(json['significance'])['breakout']);
    const full = asRecord(significance['fullPeriod']);
    expect(full['n']).toBe(breakoutStudy.breakoutFullPeriod?.base.n);
    expect(full['n']).toBe(breakoutStudy.breakoutFullPeriod?.trades.length);
    expect(significance['n']).toBe(breakoutStudy.validation.breakout?.base.trades.length);
    expect(full['minTStatistic']).toBe(3);
    expect(['no concluyente', 'ventaja real (t por encima del umbral)']).toContain(full['conclusion']);
    expect(asRecord(asRecord(json['significance'])['dca'])['fullPeriod']).toBeUndefined();
  });

  it('cada corrida con breakout trae su detalle y los contadores de órdenes en dataNotes', () => {
    const base = asRecord(asRecord(asRecord(json['validation'])['breakout'])['base']);
    const detail = asRecord(base['breakoutDetail']);
    expect(Object.keys(detail)).toEqual(['byExitReason', 'lossOverPlanned', 'orders']);
    expect(asRecord(asRecord(base['dataNotes'])['breakoutOrders'])).toEqual(breakoutStudy.validation.breakout?.base.dataNotes.breakoutOrders);
  });

  it('sin breakout el JSON no tiene campos nuevos en las corridas', () => {
    const plain = runReportJson(study.validation.dca?.base ?? study.ladder);
    expect(plain['breakoutDetail']).toBeUndefined();
    expect(plain['dataNotes']).toBeUndefined();
    const full = studyJson(study, meta);
    expect(asRecord(full['optimization'])['breakout']).toBeUndefined();
    expect(asRecord(full['significance'])['breakout']).toBeUndefined();
    expect(asRecord(full['approval'])['breakout']).toBeUndefined();
  });

  it('las tablas muestran la fila con la temporalidad, el veredicto, las dos filas de significancia y las órdenes', () => {
    const text = renderStudy(breakoutOnly, { ...protocol, variants: { grid: 0, dca: 0, breakout: 2 } });
    expect(text).toContain('Breakout: temporalidad');
    expect(text).toMatch(/\n4h\s+\d+/);
    expect(text).toMatch(/\nbreakout\s+\d+/);
    expect(text).toContain('breakout (todo el período)');
    expect(text).toContain('breakout 2');
    expect(text).toMatch(/Órdenes del breakout: puestas \d+, llenas \d+, vencidas \d+, canceladas por el stop \d+/);
  });

  it('sin breakout las tablas no lo nombran', () => {
    const text = renderStudy(study, protocol);
    expect(text).not.toContain('reakout');
  });

  it('la corrida suelta muestra las órdenes del breakout y su JSON trae el detalle', () => {
    const single = runSingle(data, { ...request, strategies: ['breakout'] }, defaults, 'fixed');
    expect(renderSingle(single, protocol)).toContain('Órdenes del breakout');
    const run = asRecord(singleJson(single, metaFor(defaults, 'single'))['run']);
    expect(run['breakoutDetail']).toBeDefined();
  });
});

describe('informe con breakout: las tres estrategias, el t de todo el período y las órdenes (TB-34, parte 2)', () => {
  const allRequest = { ...request, strategies: ['dca', 'grid', 'breakout'] as const };
  const triple = runStudy(data, allRequest, defaults);
  const tripleProtocol: Protocol = { ...protocol, variants: { grid: 3, dca: 4, breakout: 1 } };

  it('el JSON trae las tres estrategias y la combinada en el mismo orden de siempre', () => {
    const json = studyJson(triple, { ...metaFor(defaults), protocol: tripleProtocol });
    expect(Object.keys(asRecord(json['significance']))).toEqual(['dca', 'grid', 'breakout', 'combined']);
    expect(Object.keys(asRecord(json['validation']))).toEqual(['dca', 'grid', 'breakout', 'combined']);
    expect(Object.keys(asRecord(json['approval']))).toEqual(['dca', 'grid', 'breakout']);
    expect(asRecord(json['variants'])['overlappingPeriod']).toEqual({ grid: 3, dca: 4, breakout: 1 });
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });

  it('la consola muestra las filas de validación y de significancia en el orden dca, grid, breakout, combinada', () => {
    const text = renderStudy(triple, tripleProtocol);
    const starts = (prefix: string): number[] => text.split('\n').flatMap((line, i) => (line.startsWith(prefix) ? [i] : []));
    const validationRows = ['dca', 'grid', 'breakout', 'combinada'].map((p) => starts(`${p} `)[0] ?? -1);
    expect(validationRows.every((i) => i >= 0)).toBe(true);
    expect([...validationRows].sort((a, b) => a - b)).toEqual(validationRows);
    expect(text).toContain('breakout 1');
    expect(text).not.toMatch(/NaN|undefined|Infinity|\[object/);
  });

  it('en 1d el JSON y la consola dicen 1d y no se rompen', () => {
    const daily: StudyConfigs = { ...defaults, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } };
    const result = runStudy(data, { ...request, strategies: ['breakout'] }, daily);
    const json = studyJson(result, { ...metaFor(daily), protocol: tripleProtocol });
    expect((asRecord(json['optimization'])['breakout'] as { timeframe: string }[])[0]?.timeframe).toBe('1d');
    expect(asRecord(asRecord(asRecord(json['assumptions'])['configs'])['breakout'])['timeframe']).toBe('1d');
    expect(renderStudy(result, tripleProtocol)).toMatch(/\n1d\s+\d+/);
    expect(renderStudy(result, tripleProtocol)).not.toMatch(/NaN|undefined|Infinity|\[object/);
  });

  describe('t de todo el período con operaciones armadas a mano', () => {
    // Optimización: 20 operaciones con resultados 1..5 repetidos en R (riesgo 1). Validación: otras 20 iguales. Juntas: las 40 de siempre (media 3, t = 13,25).
    // Solo la validación: media 3, desvío muestral sqrt(40/19) = 1,4510, t = 3 / (1,4510 / sqrt(20)) = 9,25.
    const optBase = triple.optimization.breakout;
    const optRun = optBase?.run;
    const valPair = triple.validation.breakout;
    if (optBase === undefined || optRun === undefined || valPair === undefined) throw new Error('se esperaba el breakout en el estudio');
    const fullBlock = triple.breakoutFullPeriod;
    if (fullBlock === undefined) throw new Error('se esperaba el bloque de todo el período');
    const template = (optRun.trades[0] ?? valPair.base.trades[0]);
    if (template === undefined) throw new Error('se esperaba una operación de breakout');
    const make = (offset: number): BacktestTrade[] => Array.from({ length: 20 }, (_, i) => ({ ...template, id: `b${offset + i}`, riskUsdt: 1, netPnlUsdt: (i % 5) + 1 }));
    const edited = {
      ...triple,
      optimization: { ...triple.optimization, breakout: { ...optBase, run: { ...optRun, trades: make(0) } } },
      validation: { ...triple.validation, breakout: { ...valPair, base: { ...valPair.base, trades: make(100) } } },
      // Todo el período sale de la corrida continua: sus operaciones son las 40 armadas a mano.
      breakoutFullPeriod: { ...fullBlock, trades: [...make(0), ...make(100)] },
    };
    const bk = (p: Protocol): Record<string, unknown> => asRecord(asRecord(studyJson(edited, { ...metaFor(defaults), protocol: p })['significance'])['breakout']);

    it('fullPeriod sale de las operaciones de la corrida continua (las 40)', () => {
      const full = asRecord(bk(protocol)['fullPeriod']);
      expect(full['n']).toBe(40);
      expect(full['meanR']).toBe(3);
      expect(full['t']).toBeCloseTo(13.248, 2);
      expect(full['conclusion']).toBe('ventaja real (t por encima del umbral)');
    });

    it('el t de la validación sola usa solo las 20 de ese tramo y con menos de 30 no es concluyente', () => {
      const own = bk(protocol);
      expect(own['n']).toBe(20);
      expect(own['t']).toBeCloseTo(9.246, 2);
      expect(own['conclusion']).toBe('no concluyente');
    });

    it('con el mínimo de operaciones en 41 ni siquiera el período completo concluye', () => {
      expect(asRecord(bk({ ...protocol, minTrades: 41 })['fullPeriod'])['conclusion']).toBe('no concluyente');
    });

    it('la consola muestra la fila "breakout (todo el período)" con n 40 y t 13.25, y la de la validación con n 20 y t 9.25', () => {
      const text = renderStudy(edited, protocol);
      const lines = text.split('\n');
      const full = lines.find((l) => l.startsWith('breakout (todo el período)'));
      expect(full).toBeDefined();
      expect(full?.split(/\s{2,}/)).toEqual(expect.arrayContaining(['40', '13.25', 'ventaja real (t por encima del umbral)']));
      const own = lines.find((l) => /^breakout\s{2,}20\s/.test(l) && l.includes('9.25'));
      expect(own).toBeDefined();
      expect(own).toContain('no concluyente');
    });
  });

  it('con el breakout sin operaciones en ningún tramo el t es nulo y no hay NaN', () => {
    const optBase = triple.optimization.breakout;
    const optRun = optBase?.run;
    const valPair = triple.validation.breakout;
    if (optBase === undefined || optRun === undefined || valPair === undefined) throw new Error('se esperaba el breakout en el estudio');
    const fullBlock = triple.breakoutFullPeriod;
    if (fullBlock === undefined) throw new Error('se esperaba el bloque de todo el período');
    const empty = {
      ...triple,
      optimization: { ...triple.optimization, breakout: { ...optBase, run: { ...optRun, trades: [] } } },
      validation: { ...triple.validation, breakout: { ...valPair, base: { ...valPair.base, trades: [] } } },
      breakoutFullPeriod: { ...fullBlock, trades: [] },
    };
    const s = asRecord(asRecord(studyJson(empty, metaFor(defaults))['significance'])['breakout']);
    expect(s).toMatchObject({ n: 0, t: null, conclusion: 'no concluyente' });
    expect(asRecord(s['fullPeriod'])).toMatchObject({ n: 0, t: null, conclusion: 'no concluyente' });
    expect(renderStudy(empty, protocol)).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('un estudio sin breakout da el mismo JSON y la misma consola aunque la config del breakout cambie (salvo el supuesto de la config)', () => {
    const daily: StudyConfigs = { ...defaults, breakout: { ...defaultBreakoutConfig, timeframe: '1d' } };
    const other = runStudy(data, request, daily);
    const strip = (json: Record<string, unknown>): Record<string, unknown> => {
      const { assumptions, ...rest } = json;
      void assumptions;
      return rest;
    };
    expect(strip(studyJson(other, metaFor(daily)))).toEqual(strip(studyJson(study, metaFor(defaults))));
    expect(JSON.stringify(strip(studyJson(study, metaFor(defaults))))).not.toContain('reakout');
    expect(renderStudy(other, protocol)).toBe(renderStudy(study, protocol));
    expect(renderSingle(runSingle(data, { ...request, strategies: ['dca'] }, daily, 'fixed'), protocol)).toBe(
      renderSingle(runSingle(data, { ...request, strategies: ['dca'] }, defaults, 'fixed'), protocol),
    );
  });

  describe('órdenes del breakout con órdenes canceladas', () => {
    const crashFrom = runStudy(data, { ...request, strategies: ['breakout'] }, defaults).optimization.breakout?.run.trades[0]?.openedAt ?? 0;
    const crashed = bars.map((b) => (b.openTime < crashFrom ? b : { ...b, open: b.open * 0.3, high: b.high * 0.3, low: b.low * 0.3, close: b.close * 0.3 }));
    const crashedData = { [SYMBOL]: symbolDataFrom1h(SYMBOL, crashed) };
    const result = runStudy(crashedData, { ...request, strategies: ['breakout'] }, defaults);

    it('el JSON de cada corrida cumple puestas = llenas + vencidas + canceladas y hay al menos una cancelada', () => {
      const json = studyJson(result, metaFor(defaults));
      const validation = asRecord(asRecord(json['validation'])['breakout']);
      const reports = [asRecord(validation['base']), asRecord(validation['costsX2']), asRecord(json['ladder'])];
      for (const report of reports) {
        const orders = asRecord(asRecord(report['dataNotes'])['breakoutOrders']) as Record<'placed' | 'filled' | 'expired' | 'cancelledGap', number>;
        expect(orders.placed).toBe(orders.filled + orders.expired + orders.cancelledGap);
        expect(asRecord(report['breakoutDetail'])['orders']).toEqual(orders);
      }
      const optimizationOrders = result.optimization.breakout?.run.breakoutDetail?.orders;
      expect(optimizationOrders?.cancelledGap).toBeGreaterThan(0);
      expect(optimizationOrders?.placed).toBe((optimizationOrders?.filled ?? -1) + (optimizationOrders?.expired ?? -1) + (optimizationOrders?.cancelledGap ?? -1));
    });

    it('la consola imprime los números de las órdenes de la validación y suman', () => {
      const text = renderStudy(result, protocol);
      const match = /Órdenes del breakout: puestas (\d+), llenas (\d+), vencidas (\d+), canceladas por el stop (\d+)/.exec(text);
      expect(match).not.toBeNull();
      const [placed, filled, expired, cancelled] = (match ?? []).slice(1).map(Number);
      expect(placed).toBe((filled ?? -1) + (expired ?? -1) + (cancelled ?? -1));
      const orders = result.validation.breakout?.base.breakoutDetail?.orders;
      expect([placed, filled, expired, cancelled]).toEqual([orders?.placed, orders?.filled, orders?.expired, orders?.cancelledGap]);
    });
  });
});

describe('informe con breakout: todo el período (TB-34)', () => {
  const only = runStudy(data, { ...request, strategies: ['breakout'] }, defaults);
  const json = studyJson(only, metaFor(defaults));
  const full = only.breakoutFullPeriod;

  it('el JSON trae el bloque de todo el período con n, R normal y x2, aciertos, drawdown, su regla y las órdenes y las operaciones', () => {
    const block = asRecord(json['breakoutFullPeriod']);
    expect(block['base']).toEqual(full?.base);
    expect(block['costsX2']).toEqual(full?.costsX2);
    expect(block['orders']).toEqual(full?.orders);
    expect((block['trades'] as unknown[]).length).toBe(full?.base.n);
    expect(String(block['drawdownRule'])).toBe(
      'corrida continua de todo el período; patrimonio valuado al mercado al cierre de cada vela de 1h, igual que `--mode single`',
    );
    expect(asRecord(block['base'])['n']).toBe(asRecord(asRecord(asRecord(json['significance'])['breakout'])['fullPeriod'])['n']);
  });

  it('optimization.breakout trae las órdenes, las operaciones (con fechas ISO) y las métricas con x2', () => {
    const row = asRecord((json['optimization'] as Record<string, unknown[]>)['breakout']?.[0]);
    expect(row['orders']).toEqual(only.optimization.breakout?.run.breakoutDetail?.orders);
    const trades = row['trades'] as { openedAt: string }[];
    expect(trades).toHaveLength(only.optimization.breakout?.run.trades.length ?? -1);
    for (const t of trades) expect(t.openedAt).toMatch(ISO_MS);
    expect(asRecord(row['costsX2'])['metrics']).toEqual(only.optimization.breakout?.costsX2.metrics.all);
  });

  it('la consola muestra la fila de todo el período con Exp. R, Exp. R x2 y DD, y las órdenes de todo el período', () => {
    const text = renderStudy(only, protocol);
    expect(text).toContain('Exp. R x2');
    expect(text).toMatch(/\nbreakout \(todo el período\)\s+\d+\s+-?\d+\.\d{3}\s+-?\d+\.\d{3}/);
    expect(text).toMatch(/Órdenes del breakout \(todo el período\): puestas \d+, llenas \d+, vencidas \d+, canceladas por el stop \d+/);
  });

  it('el texto de sin setup aclara qué cuenta el breakout y, sin breakout, queda igual', () => {
    expect(renderStudy(only, protocol)).toContain('breakout: una por cierre de 4h o 1d');
    expect(renderStudy(study, protocol)).toContain('una por vela de 1h con retroceso): ');
  });

  it('sin breakout el JSON y la consola no traen el bloque', () => {
    expect(studyJson(study, metaFor(defaults))['breakoutFullPeriod']).toBeUndefined();
    expect(renderStudy(study, protocol)).not.toContain('todo el período');
  });
});

// --- TB-34, vuelta de QA: todo el período del breakout con otras estrategias y sin operaciones ---

describe('informe con breakout: todo el período con DCA, con las tres estrategias y sin operaciones (TB-34)', () => {
  const alone = runStudy(data, { ...request, strategies: ['breakout'] }, defaults);

  it.each([[['dca', 'breakout']], [['dca', 'grid', 'breakout']]] as const)('%j: el JSON trae el bloque de todo el período igual que con el breakout solo, una sola vez', (strategies) => {
    const result = runStudy(data, { ...request, strategies }, defaults);
    const json = studyJson(result, metaFor(defaults));
    const block = asRecord(json['breakoutFullPeriod']);
    expect(block['base']).toEqual(alone.breakoutFullPeriod?.base);
    expect(block['costsX2']).toEqual(alone.breakoutFullPeriod?.costsX2);
    expect(block['orders']).toEqual(alone.breakoutFullPeriod?.orders);
    expect(Object.keys(asRecord(json['significance']))).toEqual([...strategies.filter((s) => s !== 'breakout'), 'breakout', 'combined']);
    expect(asRecord(asRecord(asRecord(json['significance'])['breakout'])['fullPeriod'])['n']).toBe(alone.breakoutFullPeriod?.base.n);
    const row = asRecord((json['optimization'] as Record<string, unknown[]>)['breakout']?.[0]);
    expect(row['orders']).toEqual(alone.optimization.breakout?.run.breakoutDetail?.orders);
  });

  it.each([[['dca', 'breakout']], [['dca', 'grid', 'breakout']]] as const)('%j: la consola muestra la sección una sola vez, con los mismos números que el breakout solo', (strategies) => {
    const text = renderStudy(runStudy(data, { ...request, strategies }, defaults), protocol);
    expect(text.split('Breakout: todo el período (corrida continua)')).toHaveLength(2);
    const aloneText = renderStudy(alone, protocol);
    const rowOf = (t: string): string | undefined => /\nbreakout \(todo el período\)\s+\d+\s+-?\d+\.\d{3}\s+-?\d+\.\d{3}[^\n]*/.exec(t)?.[0];
    expect(rowOf(text)).toBeDefined();
    expect(rowOf(text)).toBe(rowOf(aloneText));
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('sin ninguna operación en el período (velas planas): JSON y consola sin NaN, con n 0 y las órdenes en cero', () => {
    const flat = Array.from({ length: 24 * 40 }, (_, i) => ({ openTime: T0 + i * 3_600_000, open: 100, high: 100.1, low: 99.9, close: 100 }));
    const flatData = { [SYMBOL]: symbolDataFrom1h(SYMBOL, flat) };
    const result = runStudy(flatData, { ...request, strategies: ['breakout'], to: T0 + 40 * DAY }, defaults);
    expect(result.breakoutFullPeriod?.base.n).toBe(0);
    const block = asRecord(studyJson(result, metaFor(defaults))['breakoutFullPeriod']);
    expect(block['base']).toEqual({ n: 0, winRate: 0, expectancyUsdt: 0, expectancyR: 0, maxDrawdownPct: 0 });
    expect(block['orders']).toEqual({ placed: 0, filled: 0, expired: 0, cancelledGap: 0 });
    expect(JSON.stringify(block)).not.toContain('null');
    const text = renderStudy(result, protocol);
    expect(text).toContain('Órdenes del breakout (todo el período): puestas 0, llenas 0, vencidas 0, canceladas por el stop 0');
    expect(text).not.toMatch(/NaN|undefined|Infinity/);
  });
});

describe('informe con breakout: reglas de llenado y líneas (TB-34, segunda vuelta)', () => {
  const only = runStudy(data, { ...request, strategies: ['breakout'] }, defaults);

  it('las reglas de llenado del breakout se suman solo si la corrida lo incluye', () => {
    const withBreakout = asRecord(studyJson(only, metaFor(defaults))['assumptions'])['fillRules'];
    expect(withBreakout).toBe(`${FILL_RULES} ${BREAKOUT_FILL_RULES}`);
    expect(asRecord(studyJson(study, metaFor(defaults))['assumptions'])['fillRules']).toBe(FILL_RULES);
    for (const word of ['maker', 'taker', 'vence', 'cancela']) expect(BREAKOUT_FILL_RULES).toContain(word);
  });

  it('en una corrida solo de breakout no queda una línea vacía en las señales', () => {
    const text = renderStudy(only, protocol);
    const block = text.slice(text.indexOf('== Señales'));
    expect(block).not.toMatch(/\n\s*\n(?!==)/);
    expect(block).toContain('Órdenes del breakout');
  });
});

describe('informe con breakout: reglas de llenado y líneas según las estrategias de la corrida (TB-34, verificación del drawdown continuo)', () => {
  const withRules = `${FILL_RULES} ${BREAKOUT_FILL_RULES}`;
  const fillRulesOfJson = (strategies: ('dca' | 'grid' | 'breakout')[]): unknown =>
    asRecord(studyJson(runStudy(data, { ...request, strategies }, defaults), metaFor(defaults))['assumptions'])['fillRules'];

  it('DCA más breakout y las tres estrategias suman las reglas del breakout una sola vez', () => {
    for (const strategies of [['dca', 'breakout'], ['grid', 'breakout'], ['dca', 'grid', 'breakout']] as ('dca' | 'grid' | 'breakout')[][]) {
      const rules = String(fillRulesOfJson(strategies));
      expect(rules).toBe(withRules);
      expect(rules.split('Breakout:').length - 1).toBe(1);
    }
  });

  it('una corrida solo de DCA o solo de Grid deja las reglas de siempre, sin mencionar el breakout', () => {
    for (const strategies of [['dca'], ['grid'], ['dca', 'grid']] as ('dca' | 'grid')[][]) {
      const rules = String(fillRulesOfJson(strategies));
      expect(rules).toBe(FILL_RULES);
      expect(rules).not.toContain('Breakout');
    }
  });

  it('solo DCA o solo Grid no trae el bloque ni las claves del breakout en el JSON, y la consola usa el título "Significancia"', () => {
    for (const strategies of [['dca'], ['grid']] as ('dca' | 'grid')[][]) {
      const result = runStudy(data, { ...request, strategies }, defaults);
      const json = studyJson(result, metaFor(defaults));
      expect(json['breakoutFullPeriod']).toBeUndefined();
      expect(Object.keys(asRecord(json['approval']))).toEqual(strategies);
      const text = renderStudy(result, protocol);
      expect(text).toContain('== Significancia ==');
      expect(text).not.toContain('breakout');
      expect(text).not.toContain('Órdenes del breakout');
    }
  });

  it('sin líneas vacías dentro de las señales en ninguna combinación', () => {
    for (const strategies of [['dca'], ['grid'], ['dca', 'breakout'], ['dca', 'grid', 'breakout']] as ('dca' | 'grid' | 'breakout')[][]) {
      const text = renderStudy(runStudy(data, { ...request, strategies }, defaults), protocol);
      const start = text.indexOf('== Señales');
      expect(start).toBeGreaterThanOrEqual(0);
      const block = text.slice(start);
      expect(block).not.toMatch(/\n\s*\n(?!==)/);
    }
  });
});

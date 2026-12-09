// Prueba las métricas de operaciones cerradas (TB-16): expectativa, profit factor, drawdown, rachas, agrupación y
// selección todas/tomadas, con operaciones armadas a mano y resultados calculados aparte.
import { describe, expect, it } from 'vitest';
import {
  computeMetrics,
  groupMetrics,
  longestLosingStreak,
  maxDrawdown,
  selectTrades,
} from './metrics.js';
import type { ClosedTrade } from './types.js';

const opts = { startCapital: 1000, minTradesForSignificance: 4 };

function trade(over: Partial<ClosedTrade> & { id: string; netPnlUsdt: number; closedAt: number }): ClosedTrade {
  return {
    strategy: 'grid',
    symbol: 'SOLUSDT',
    side: 'neutral',
    openedAt: 0,
    capitalAtOpen: 1000,
    riskUsdt: 50,
    grossPnlUsdt: over.netPnlUsdt,
    feesUsdt: 0,
    fundingUsdt: 0,
    exitReason: 'tp',
    taken: true,
    ...over,
  };
}

// +100, -40, 0, +60 por orden de cierre.
const sample = (): ClosedTrade[] => [
  trade({ id: 'A', netPnlUsdt: 100, closedAt: 1, capitalAtOpen: 1000, riskUsdt: 50, feesUsdt: 2, fundingUsdt: 1 }),
  trade({ id: 'B', netPnlUsdt: -40, closedAt: 2, capitalAtOpen: 1000, riskUsdt: 20, feesUsdt: 3, fundingUsdt: -2 }),
  trade({ id: 'C', netPnlUsdt: 0, closedAt: 3, capitalAtOpen: 2000, riskUsdt: 0, feesUsdt: 1, fundingUsdt: 0.5 }),
  trade({ id: 'D', netPnlUsdt: 60, closedAt: 4, capitalAtOpen: 500, riskUsdt: 30, feesUsdt: 4, fundingUsdt: -1 }),
];

describe('computeMetrics', () => {
  it('calcula las métricas básicas con un neto 0 como no ganadora', () => {
    const m = computeMetrics(sample(), opts);
    expect(m.n).toBe(4);
    expect(m.wins).toBe(2);
    expect(m.winRate).toBeCloseTo(0.5, 10);
    expect(m.avgWinUsdt).toBeCloseTo(80, 10); // (100+60)/2
    expect(m.avgLossUsdt).toBeCloseTo(20, 10); // |(-40+0)/2|, positivo
    expect(m.expectancyUsdt).toBeCloseTo(30, 10); // 120/4
    expect(m.netPnlUsdt).toBeCloseTo(120, 10);
  });

  it('calcula la expectativa en % del capital y en R ignorando denominadores <= 0', () => {
    const m = computeMetrics(sample(), opts);
    // % : (0.1 - 0.04 + 0 + 0.12) / 4
    expect(m.expectancyPctCapital).toBeCloseTo(0.045, 10);
    // R: riskUsdt 0 de C se ignora: (2 - 2 + 2) / 3
    expect(m.expectancyR).toBeCloseTo(2 / 3, 10);
  });

  it('ignora capitalAtOpen cero o negativo en la expectativa %', () => {
    const m = computeMetrics(
      [
        trade({ id: 'x', netPnlUsdt: 10, closedAt: 1, capitalAtOpen: 100 }),
        trade({ id: 'y', netPnlUsdt: 999, closedAt: 2, capitalAtOpen: 0 }),
        trade({ id: 'z', netPnlUsdt: 999, closedAt: 3, capitalAtOpen: -5 }),
      ],
      opts,
    );
    expect(m.expectancyPctCapital).toBeCloseTo(0.1, 10);
  });

  it('da expectativa R 0 si ninguna operación tiene riesgo positivo (sin NaN)', () => {
    const m = computeMetrics([trade({ id: 'x', netPnlUsdt: 10, closedAt: 1, riskUsdt: 0 })], opts);
    expect(m.expectancyR).toBe(0);
  });

  it('calcula el profit factor sin contar el neto 0 como pérdida', () => {
    expect(computeMetrics(sample(), opts).profitFactor).toBeCloseTo(4, 10); // 160 / 40
  });

  it('devuelve profit factor null si no hay netos negativos, aunque haya un neto 0', () => {
    const m = computeMetrics(
      [trade({ id: 'a', netPnlUsdt: 50, closedAt: 1 }), trade({ id: 'b', netPnlUsdt: 0, closedAt: 2 })],
      opts,
    );
    expect(m.profitFactor).toBeNull();
  });

  it('devuelve profit factor 0 si solo hay pérdidas', () => {
    const m = computeMetrics([trade({ id: 'a', netPnlUsdt: -10, closedAt: 1 })], opts);
    expect(m.profitFactor).toBe(0);
    expect(m.winRate).toBe(0);
    expect(m.avgWinUsdt).toBe(0);
    expect(m.avgLossUsdt).toBeCloseTo(10, 10);
  });

  it('suma comisiones positivas y funding con signo', () => {
    const m = computeMetrics(sample(), opts);
    expect(m.feesUsdt).toBeCloseTo(10, 10); // 2+3+1+4
    expect(m.fundingUsdt).toBeCloseTo(-1.5, 10); // 1-2+0.5-1
  });

  it('mide el drawdown sobre el capital realizado cuando no hay curva', () => {
    const m = computeMetrics(sample(), opts);
    // curva: 1100, 1060, 1060, 1120 -> caída 40 desde el pico 1100
    expect(m.maxDrawdownUsdt).toBeCloseTo(40, 10);
    expect(m.maxDrawdownPct).toBeCloseTo(40 / 1100, 10);
  });

  it('usa el pico inicial startCapital cuando la primera operación ya pierde', () => {
    const m = computeMetrics([trade({ id: 'a', netPnlUsdt: -100, closedAt: 1 })], opts);
    expect(m.maxDrawdownUsdt).toBeCloseTo(100, 10);
    expect(m.maxDrawdownPct).toBeCloseTo(0.1, 10);
  });

  it('usa la curva de patrimonio cuando viene, en vez del capital realizado', () => {
    const m = computeMetrics(sample(), {
      ...opts,
      equity: [
        { t: 1, equityUsdt: 1000 },
        { t: 2, equityUsdt: 1200 },
        { t: 3, equityUsdt: 900 },
        { t: 4, equityUsdt: 1300 },
      ],
    });
    expect(m.maxDrawdownUsdt).toBeCloseTo(300, 10);
    expect(m.maxDrawdownPct).toBeCloseTo(0.25, 10);
  });

  it('no cambia el orden ni muta la lista de entrada con operaciones desordenadas', () => {
    const input = [
      trade({ id: 'late', netPnlUsdt: 100, closedAt: 20 }),
      trade({ id: 'early', netPnlUsdt: -200, closedAt: 10 }),
    ];
    const snapshot = JSON.stringify(input);
    const m = computeMetrics(input, opts);
    // por cierre: 800 y luego 900 -> caída 200 desde 1000
    expect(m.maxDrawdownUsdt).toBeCloseTo(200, 10);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('marca significant en el borde n == umbral y no por debajo', () => {
    const four = sample();
    expect(computeMetrics(four, opts).significant).toBe(true);
    expect(computeMetrics(four.slice(0, 3), opts).significant).toBe(false);
  });

  it('con lista vacía devuelve ceros sin NaN, profitFactor null y significant false', () => {
    const m = computeMetrics([], opts);
    expect(m).toEqual({
      n: 0,
      wins: 0,
      winRate: 0,
      avgWinUsdt: 0,
      avgLossUsdt: 0,
      expectancyUsdt: 0,
      expectancyPctCapital: 0,
      expectancyR: 0,
      profitFactor: null,
      netPnlUsdt: 0,
      maxDrawdownUsdt: 0,
      maxDrawdownPct: 0,
      longestLosingStreak: 0,
      feesUsdt: 0,
      fundingUsdt: 0,
      significant: false,
    });
    expect(Object.is(m.avgLossUsdt, -0)).toBe(false);
  });
});

describe('maxDrawdown', () => {
  it('mide USDT y % en momentos distintos', () => {
    // pico 100 -> 90 (10 USDT, 10%); luego pico 1000 -> 950 (50 USDT, 5%)
    const dd = maxDrawdown([90, 1000, 950], 100);
    expect(dd.usdt).toBeCloseTo(50, 10);
    expect(dd.pct).toBeCloseTo(0.1, 10);
  });

  it('da 0 sin valores y no cuenta fracción con pico <= 0', () => {
    expect(maxDrawdown([], 1000)).toEqual({ usdt: 0, pct: 0 });
    const dd = maxDrawdown([-50], 0);
    expect(dd.pct).toBe(0);
  });
});

describe('longestLosingStreak', () => {
  it('cuenta la racha más larga por orden de cierre y un neto 0 la extiende', () => {
    const t = [
      trade({ id: '1', netPnlUsdt: -1, closedAt: 1 }),
      trade({ id: '2', netPnlUsdt: 0, closedAt: 2 }),
      trade({ id: '3', netPnlUsdt: -1, closedAt: 3 }),
      trade({ id: '4', netPnlUsdt: 5, closedAt: 4 }),
      trade({ id: '5', netPnlUsdt: -1, closedAt: 5 }),
    ];
    expect(longestLosingStreak(t)).toBe(3);
  });

  it('ordena por cierre, no por posición en la lista', () => {
    const t = [
      trade({ id: 'win', netPnlUsdt: 5, closedAt: 2 }),
      trade({ id: 'l1', netPnlUsdt: -1, closedAt: 1 }),
      trade({ id: 'l2', netPnlUsdt: -1, closedAt: 3 }),
    ];
    expect(longestLosingStreak(t)).toBe(1);
  });

  it('da 0 sin operaciones o sin pérdidas', () => {
    expect(longestLosingStreak([])).toBe(0);
    expect(longestLosingStreak([trade({ id: 'w', netPnlUsdt: 1, closedAt: 1 })])).toBe(0);
  });
});

describe('groupMetrics', () => {
  const mixed = (): ClosedTrade[] => [
    trade({ id: '1', strategy: 'grid', symbol: 'SOLUSDT', netPnlUsdt: 10, closedAt: 1 }),
    trade({ id: '2', strategy: 'grid', symbol: 'BTCUSDT', netPnlUsdt: -5, closedAt: 2 }),
    trade({ id: '3', strategy: 'dca', symbol: 'SOLUSDT', netPnlUsdt: 20, closedAt: 3 }),
    trade({ id: '4', strategy: 'grid', symbol: 'SOLUSDT', netPnlUsdt: 30, closedAt: 4 }),
  ];

  it('agrupa por estrategia', () => {
    const g = groupMetrics(mixed(), 'strategy', opts);
    expect(Object.keys(g).sort()).toEqual(['dca', 'grid']);
    expect(g.grid?.n).toBe(3);
    expect(g.grid?.netPnlUsdt).toBeCloseTo(35, 10);
    expect(g.dca?.n).toBe(1);
    expect(g.dca?.netPnlUsdt).toBeCloseTo(20, 10);
  });

  it('agrupa por símbolo', () => {
    const g = groupMetrics(mixed(), 'symbol', opts);
    expect(Object.keys(g).sort()).toEqual(['BTCUSDT', 'SOLUSDT']);
    expect(g.SOLUSDT?.n).toBe(3);
    expect(g.SOLUSDT?.netPnlUsdt).toBeCloseTo(60, 10);
    expect(g.BTCUSDT?.n).toBe(1);
    expect(g.BTCUSDT?.maxDrawdownUsdt).toBeCloseTo(5, 10);
  });

  it('agrupa por estrategia y símbolo con clave estrategia:símbolo', () => {
    const g = groupMetrics(mixed(), 'strategy_symbol', opts);
    expect(Object.keys(g).sort()).toEqual(['dca:SOLUSDT', 'grid:BTCUSDT', 'grid:SOLUSDT']);
    expect(g['grid:SOLUSDT']?.n).toBe(2);
    expect(g['grid:SOLUSDT']?.netPnlUsdt).toBeCloseTo(40, 10);
  });

  it('devuelve un objeto vacío sin operaciones', () => {
    expect(groupMetrics([], 'strategy', opts)).toEqual({});
  });
});

describe('selectTrades', () => {
  const mixed = (): ClosedTrade[] => [
    trade({ id: 'taken1', netPnlUsdt: 100, closedAt: 1, taken: true }),
    trade({ id: 'skipped', netPnlUsdt: -50, closedAt: 2, taken: false }),
    trade({ id: 'taken2', netPnlUsdt: 20, closedAt: 3, taken: true }),
  ];

  it('all devuelve todas y taken solo las tomadas', () => {
    expect(selectTrades(mixed(), 'all').map((t) => t.id)).toEqual(['taken1', 'skipped', 'taken2']);
    expect(selectTrades(mixed(), 'taken').map((t) => t.id)).toEqual(['taken1', 'taken2']);
  });

  it('permite comparar el sistema completo contra lo que el CEO tomó', () => {
    const all = computeMetrics(selectTrades(mixed(), 'all'), opts);
    const taken = computeMetrics(selectTrades(mixed(), 'taken'), opts);
    expect(all.n).toBe(3);
    expect(all.netPnlUsdt).toBeCloseTo(70, 10);
    expect(taken.n).toBe(2);
    expect(taken.netPnlUsdt).toBeCloseTo(120, 10);
    expect(taken.profitFactor).toBeNull();
    expect(all.profitFactor).toBeCloseTo(120 / 50, 10);
  });

  it('devuelve una copia: no es la misma lista de entrada', () => {
    const input = mixed();
    expect(selectTrades(input, 'all')).not.toBe(input);
  });
});

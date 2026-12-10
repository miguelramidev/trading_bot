// Recalcular la corrida de papel (TB-35, docs/design/TB-35-modo-papel.md sección 2): con las velas en vivo desde el inicio de la corrida
// hasta el cierre T, arma los datos con `assembleSymbolData` y corre el mismo `runBacktest` que el backtest, con las opciones `live` del
// motor. Así "mismo código en backtest, papel y real" (regla 7) vale por construcción y el estado del papel es una función de las velas.
// Puro: sin red, base ni reloj; solo velas cerradas hasta T (regla 4).
import { assembleSymbolData, type RawSymbolData, type SymbolData } from '../backtest/assemble.js';
import {
  runBacktest,
  type BacktestTrade,
  type DroppedEntry,
  type LiveAdvice,
  type LiveClose,
  type LiveEntry,
  type LiveOpen,
  type RunSpec,
} from '../backtest/engine.js';
import type { RegimeConfig } from '../config/regime.js';
import type { TrendConfig } from '../config/trend.js';
import type { MetricsStrategy, SignalEvent } from '../metrics/index.js';
import type { ClosedResult } from '../risk/rules.js';
import type { Costs } from '../backtest/types.js';

/** La configuración de una corrida de papel: lo que decide y no cambia mientras la corrida está abierta. */
export interface PaperRun {
  /** Inicio de la corrida: apertura de la primera vela de 1h evaluada (ms UTC, hora en punto). */
  startedAt: number;
  /** Pares, en el orden en que se evalúan. */
  symbols: readonly string[];
  /** Estrategias habilitadas, en orden de evaluación (hoy solo `dca`). */
  strategies: readonly MetricsStrategy[];
  configs: RunSpec['configs'];
  costs: Costs;
  /** Capital fijo de la corrida (`fixedCapital`); en papel la escalera no se usa. */
  account: RunSpec['account'];
  regimeConfig: RegimeConfig;
  trendConfig: TrendConfig;
  /** Tamaño de las ventanas que ve `advise` (`market.historyCandles`). Cambia las señales, así que entra en la foto de la configuración. */
  historyCandles?: number;
}

/** Estado de la corrida en el cierre `t`, calculado desde cero con las velas. */
export interface PaperSnapshot {
  /** Cierre evaluado (ms UTC). */
  t: number;
  /** Cada evaluación con setup hasta `t` (aprobadas, rechazadas y huecos saltados), con su plan o motivo. */
  advice: readonly LiveAdvice[];
  /** Eventos de señal del motor, para `countSignals`. */
  signals: readonly SignalEvent[];
  /** Operaciones simuladas ya cerradas, con `entryPrice`. */
  trades: readonly BacktestTrade[];
  /** Señales aprobadas cuya entrada no se pudo abrir. */
  notOpened: readonly DroppedEntry[];
  /** Posiciones simuladas abiertas, con su marca a mercado al último cierre. */
  open: readonly LiveOpen[];
  /** Señal aprobada en `t` cuya entrada se ejecuta en la apertura siguiente. */
  scheduledEntries: readonly LiveEntry[];
  /** Cierres recomendados que se ejecutan en la apertura siguiente. */
  scheduledCloses: readonly LiveClose[];
  /** Estado del día UTC de `t`. */
  day: {
    /** Resultados cerrados en el día (de ahí salen las pérdidas seguidas). */
    todayResults: readonly ClosedResult[];
    realizedCapital: number;
    /** Hay una posición abierta o una entrada programada: el único lugar está ocupado. */
    busy: boolean;
  };
}

/**
 * Recalcula la corrida `[run.startedAt, T)` con las velas de `raw` (que deben terminar en T y traer la misma historia previa que el
 * backtest: ver `historyRange`). No cierra lo abierto al final y guarda cada plan y su motivo.
 * @throws Error si falta el par en `raw`, o si `T` es anterior al inicio de la corrida.
 */
export function replayRun(raw: Readonly<Record<string, RawSymbolData>>, run: PaperRun, T: number): PaperSnapshot {
  if (T <= run.startedAt) throw new RangeError('El cierre evaluado tiene que ser posterior al inicio de la corrida.');
  const data: Record<string, SymbolData> = {};
  for (const symbol of run.symbols) {
    const symbolRaw = raw[symbol];
    if (symbolRaw === undefined) throw new Error(`Faltan las velas de ${symbol}.`);
    data[symbol] = assembleSymbolData(symbol, symbolRaw, run.regimeConfig, run.trendConfig);
  }
  const result = runBacktest(data, {
    period: { from: run.startedAt, to: T },
    strategies: run.strategies,
    symbols: run.symbols,
    configs: run.configs,
    costs: run.costs,
    capitalMode: 'fixed',
    account: run.account,
    ...(run.historyCandles === undefined ? {} : { historyCandles: run.historyCandles }),
    live: { recordAdvice: true, keepOpenAtEnd: true },
  });
  const live = result.live;
  if (live === undefined) throw new Error('El motor no devolvió el estado en vivo.');
  return {
    t: T,
    advice: live.advice,
    signals: result.signals,
    trades: result.trades,
    notOpened: live.droppedEntries,
    open: live.open,
    scheduledEntries: live.scheduledEntries,
    scheduledCloses: live.scheduledCloses,
    day: {
      todayResults: live.todayResults,
      realizedCapital: live.realizedCapital,
      busy: live.open.length > 0 || live.scheduledEntries.length > 0,
    },
  };
}

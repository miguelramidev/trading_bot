// ADX (índice direccional promedio) con el suavizado de Wilder, como en su libro y en StockCharts.
// Mismo largo que la entrada, NaN donde no hay datos suficientes.
import { trueRange, type HlcBar } from './atr.js';
import { assertPeriod, at } from './guards.js';

/** Movimientos direccionales (+DM, -DM) de la vela `i` (i >= 1). */
function directionalMoves(bars: readonly HlcBar[], i: number): { plus: number; minus: number } {
  const bar = at(bars, i);
  const prev = at(bars, i - 1);
  const up = bar.high - prev.high;
  const down = prev.low - bar.low;
  return {
    plus: up > down && up > 0 ? up : 0,
    minus: down > up && down > 0 ? down : 0,
  };
}

/** DX = 100 * |+DI - -DI| / (+DI + -DI); 0 si no hubo movimiento. */
function dx(smoothedTr: number, smoothedPlus: number, smoothedMinus: number): number {
  if (smoothedTr === 0) return 0;
  const plusDi = (100 * smoothedPlus) / smoothedTr;
  const minusDi = (100 * smoothedMinus) / smoothedTr;
  const total = plusDi + minusDi;
  return total === 0 ? 0 : (100 * Math.abs(plusDi - minusDi)) / total;
}

/**
 * ADX de `period`. TR, +DM y -DM se suman en las velas 1..`period` y después se suavizan con
 * `s = s - s / period + x`; el primer ADX (índice `2 * period - 1`) es el promedio de los
 * primeros `period` DX y luego `adx = (prev * (period - 1) + dx) / period`.
 * @returns serie alineada con `bars`; NaN antes del índice `2 * period - 1`.
 * @throws RangeError si `period` no es un entero >= 1.
 */
export function adx(bars: readonly HlcBar[], period: number): number[] {
  assertPeriod(period);
  const out: number[] = new Array<number>(bars.length).fill(NaN);
  if (bars.length < 2 * period) return out;

  let sTr = 0;
  let sPlus = 0;
  let sMinus = 0;
  let dxSum = 0;
  let prevAdx = NaN;
  for (let i = 1; i < bars.length; i++) {
    const moves = directionalMoves(bars, i);
    const tr = trueRange(bars, i);
    if (i <= period) {
      sTr += tr;
      sPlus += moves.plus;
      sMinus += moves.minus;
    } else {
      sTr += tr - sTr / period;
      sPlus += moves.plus - sPlus / period;
      sMinus += moves.minus - sMinus / period;
    }
    if (i < period) continue;

    const currentDx = dx(sTr, sPlus, sMinus);
    if (i < 2 * period - 1) {
      dxSum += currentDx;
    } else if (i === 2 * period - 1) {
      prevAdx = (dxSum + currentDx) / period;
      out[i] = prevAdx;
    } else {
      prevAdx = (prevAdx * (period - 1) + currentDx) / period;
      out[i] = prevAdx;
    }
  }
  return out;
}

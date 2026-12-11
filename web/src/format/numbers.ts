// Formatos de números del panel de práctica (TB-46): precios, BTC, múltiplos de R, porcentajes, indicadores y conteos, en es-PY.
// `useGrouping: 'always'` hace falta porque en español CLDR no agrupa los números de 4 cifras ("1426"), y el diseño pide "1.426".
const LOCALE = 'es-PY';

function fixed(decimals: number, signed = false): Intl.NumberFormat {
  return new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: 'always',
    signDisplay: signed ? 'always' : 'auto',
  });
}

const price = fixed(2);
const btc = fixed(4);
const multipleR = fixed(2, true);
const indicator = fixed(1);
const percent = fixed(2);
const count = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0, useGrouping: 'always' });

/** Precio o monto con 2 decimales: `67250` da "67.250,00". */
export const formatPrice = (value: number): string => price.format(value);

/** Cantidad de BTC con 4 decimales: `0.5` da "0,5000". */
export const formatBtc = (value: number): string => btc.format(value);

/** Resultado en múltiplos de R con signo explícito: `1.92` da "+1,92 R" y `-1.04` da "-1,04 R". */
export const formatR = (value: number): string => `${multipleR.format(value)} R`;

/** Valor de un indicador (RSI, ADX) con 1 decimal: `41.23` da "41,2". */
export const formatIndicator = (value: number): string => indicator.format(value);

/** Porcentaje desde una fracción (el proyecto guarda `0.015` = 1,5%): `-0.0052` da "-0,52%". */
export const formatPercent = (fraction: number): string => `${percent.format(fraction * 100)}%`;

/** Conteo entero con miles: `1426` da "1.426". */
export const formatCount = (value: number): string => count.format(value);

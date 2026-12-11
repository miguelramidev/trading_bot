// Detector de régimen de mercado (lateral, tendencia alcista, tendencia bajista, dudoso) y filtro de tendencia diaria.
export { detectRegime, classify, type Regime, type RegimeBar, type RegimeReading, type RegimeValues } from './detector.js';
export {
  readHourlyTrend,
  type HourlyBar,
  type HourlyDirection,
  type HourlyRegime,
  type HourlyTrendReading,
} from './hourly.js';
export { dailyTrendAt, dailyTrendSeries, lastClosedDailyIndex, type DailyBar, type DailyTrend } from './daily-trend.js';

// Detector de régimen de mercado (lateral, tendencia alcista, tendencia bajista, dudoso) y filtro de tendencia diaria.
export { detectRegime, classify, type Regime, type RegimeBar, type RegimeReading, type RegimeValues } from './detector.js';
export { dailyTrendAt, dailyTrendSeries, lastClosedDailyIndex, type DailyBar, type DailyTrend } from './daily-trend.js';

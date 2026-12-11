// Backtest de TB-16: simuladores de posición (parte 5), datos, línea de régimen, cuenta y motor (parte 6). estudio e informe (parte 7).
export { feeUsdt, fundingPaymentUsdt, marketFillPrice, scaleCosts, sideSign } from './costs.js';
export { applyDcaFunding, closeDcaAtClose, closeDcaAtOpen, markDcaToMarket, openDca, stepDca } from './dca-sim.js';
export {
  applyDirectFunding,
  closeDirectAtClose,
  closeDirectAtOpen,
  markDirectToMarket,
  openDirect,
  stepDirect,
  stepDirectPending,
} from './direct-sim.js';
export type { DirectCancelCode, DirectOpenResult, DirectPendingResult } from './direct-sim.js';
export { applyGridFunding, closeGridAtClose, closeGridAtOpen, markGridToMarket, openGrid, stepGrid } from './grid-sim.js';
export { createAccount, pauseAccount, recordClosedTrade, riskStateOf, signalCapital } from './account.js';
export type { Account, AccountRules, CapitalMode, StageRecord } from './account.js';
export { assembleSymbolData, historyRange, FUNDING_LOOKBACK_MS } from './assemble.js';
export type { BacktestData, HistoryRange, RawSymbolData, SymbolData } from './assemble.js';
export { loadBacktestData } from './data.js';
export type { DataRequest } from './data.js';
export { assembleIntradayData, loadIntradayData } from './intraday-data.js';
export type { IntradayData, IntradayHistoryConfigs, IntradayInterval, IntradayRequest, RawIntradayData } from './intraday-data.js';
export { runIntradayBacktest } from './intraday-core.js';
export type { DecisionView, IntradayRunResult, IntradayRunSpec, IntradayStrategy, StrategyDecision } from './intraday-core.js';
export { runTrendBacktest } from './intraday-engine.js';
export type { GapSkips, TrendRunResult, TrendRunSpec, TrendTrade } from './intraday-engine.js';
export { runGridHourlyBacktest } from './intraday-grid-hourly.js';
export type { GridHourlyGapSkips, GridHourlyRunResult, GridHourlyRunSpec, GridHourlyTrade } from './intraday-grid-hourly.js';
export { buildGridHourlyContext, lastAtr } from './grid-hourly-context.js';
export type { GridHourlyContext, GridHourlyContextInput } from './grid-hourly-context.js';
export {
  applyHourlyGridFunding,
  closeHourlyGridAtClose,
  closeHourlyGridAtOpen,
  markHourlyGrid,
  openHourlyGrid,
  stepHourlyGrid,
} from './grid-hourly-sim.js';
export type { HourlyGridClosed, HourlyGridPosition, OpenHourlyGridResult, StepHourlyGridResult } from './grid-hourly-sim.js';
export { atrPercentSeries, atrPercentile, atrVariantPrices, buildTrendContext, dailyRelation, localTimeOf } from './trend-context.js';
export type { DailyTrendRelation, LocalTime, TrendContext, TrendContextInput } from './trend-context.js';
export {
  TREND_FILL_RULES,
  TREND_HYPOTHESIS_PATH,
  TREND_REPORT_SCHEMA_VERSION,
  TREND_VERDICT_REMINDER,
  TREND_WHAT_IT_MEASURES,
  buildTrendReport,
  groupDiscards,
  makerRepricing,
  renderTrendReport,
  shortStatsOf,
  trendReportJson,
  trendRunReport,
  trendVerdict,
} from './trend-report.js';
export type {
  DiscardCounts,
  DiscardGroup,
  ShortStats,
  TrendInformative,
  TrendReport,
  TrendReportConfig,
  TrendReportInput,
  TrendRunReport,
  TrendStats,
  TrendVerdict,
  TrendVerdictResult,
  VerdictCondition,
} from './trend-report.js';
export {
  GRID_HOURLY_EXIT_REASONS,
  GRID_HOURLY_FILL_RULES,
  GRID_HOURLY_REPORT_SCHEMA_VERSION,
  buildGridHourlyReport,
  gridHourlyReportJson,
  gridHourlyRunReport,
  renderGridHourlyReport,
} from './grid-hourly-report.js';
export type {
  GridHourlyInformative,
  GridHourlyReport,
  GridHourlyReportConfig,
  GridHourlyReportInput,
  GridHourlyRunReport,
  GridHourlyStats,
} from './grid-hourly-report.js';
export { intradayVerdict } from './intraday-report.js';
export type { DiscardGroupSpec, DiscardsReport, IntradayReportConfig, IntradayStats, IntradayVerdict, IntradayVerdictResult } from './intraday-report.js';
export { runBacktest } from './engine.js';
export type {
  BacktestTrade,
  DroppedEntry,
  LiveAdvice,
  LiveClose,
  LiveEntry,
  LiveOpen,
  LiveOptions,
  LiveState,
  PlanStats,
  RecordedAdvice,
  RunEndReason,
  RunResult,
  RunSpec,
} from './engine.js';
export { choosePlateau, costsOf, runSingle, runStudy, splitPeriod } from './study.js';
export type { Approval, BreakoutDetail, BreakoutFullPeriod, BreakoutOptimization, FullPeriodMetrics, DcaDetail, GridDetail, OptimizationRow, Period, PlateauChoice, RunSummary, SingleRun, StudyConfigs, StudyRequest, StudyResult, StudyStrategy } from './study.js';
export { FILL_RULES, NOT_CONCLUSIVE, REPORT_SCHEMA_VERSION, WHAT_IT_MEASURES, renderSingle, renderStudy, runReportJson, singleJson, studyJson } from './report.js';
export type { JsonReport, Protocol, ReportMeta } from './report.js';
export { countVariants, parseVariantLines, variantLine, variantRecordOf, trendVariantRecordOf } from './variants.js';
export type { VariantCount, TrendVariantRun, VariantQuery, VariantRecord, VariantRun } from './variants.js';
export { buildRegimeTimeline, segmentStarts } from './regime-timeline.js';
export type {
  ClosedPosition,
  Costs,
  DcaPosition,
  DirectClosedPosition,
  DirectOrder,
  DirectPendingOrder,
  DirectPosition,
  DirectSignal,
  ExitReason,
  FundingCharge,
  GridPosition,
  PendingOrder,
  Position,
  SimCandle,
  StepResult,
} from './types.js';

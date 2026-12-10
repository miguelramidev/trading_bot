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
export { countVariants, parseVariantLines, variantLine, variantRecordOf } from './variants.js';
export type { VariantCount, VariantQuery, VariantRecord, VariantRun } from './variants.js';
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

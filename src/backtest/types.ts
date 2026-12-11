// Tipos de los simuladores de posición del backtest (TB-16, parte 5): costos, vela, posición abierta y cerrada.
// Montos en USDT; porcentajes como fracción (0.0005 = 0,05%); fechas en milisegundos UTC.
import type { Candle, SymbolFilters } from '../exchange/types.js';
import type { Side } from '../risk/position-size.js';

/** Costos de ejecución (fracciones). En la corrida de costos ×2 se multiplican (`scaleCosts`) solo al simular. */
export interface Costs {
  makerFeeRate: number;
  takerFeeRate: number;
  slippageRate: number;
}

/** Lo que los simuladores leen de una vela de 1h cerrada. */
export type SimCandle = Pick<Candle, 'openTime' | 'closeTime' | 'open' | 'high' | 'low' | 'close'>;

/** Una fila de funding ya resuelta: la tasa y el precio de marca (si la fila no lo traía, lo completa el motor). */
export interface FundingCharge {
  rate: number;
  markPrice: number;
}

/** Motivo de cierre de una posición simulada. */
export type ExitReason =
  | 'take_profit'
  | 'stop'
  | 'liquidation'
  | 'close_signal'
  | 'stop_bottom'
  | 'stop_top'
  | 'out_of_range'
  | 'adx_trend'
  | 'end_of_data';

/** Posición cerrada: lo que necesita el motor para armar un `ClosedTrade` (le faltan `id`, `capitalAtOpen` y `taken`). */
export interface ClosedPosition {
  strategy: 'grid' | 'dca';
  symbol: string;
  side: 'long' | 'short' | 'neutral';
  openedAt: number;
  /** Cierre a mercado en la apertura de la vela: `candle.openTime`; en cualquier otro caso, el cierre de la vela (`closeTime + 1`). */
  closedAt: number;
  exitReason: ExitReason;
  /** Precio de salida (ya con el deslizamiento). */
  exitPrice: number;
  /** 1R = `maxLossUsdt` del plan. */
  riskUsdt: number;
  grossPnlUsdt: number;
  /** Comisiones pagadas (positivas). */
  feesUsdt: number;
  /** Con signo: positivo si se cobró. */
  fundingUsdt: number;
  /** Bruto − comisiones + funding. */
  netPnlUsdt: number;
  /** DCA: órdenes llenas (base incluida). Grid: llenados. */
  filledOrders: number;
  /** DCA: base + órdenes DCA del plan. Grid: cantidad de grillas. */
  totalOrders: number;
  /** Grid: ciclos (llenados que achican la posición). DCA: 0. */
  cycles: number;
}

/** Orden límite DCA todavía sin llenar. */
export interface PendingOrder {
  price: number;
  quantity: number;
}

/** Posición de un Futures DCA abierta. Estado entre velas: se reemplaza entera en cada paso. */
export interface DcaPosition {
  strategy: 'dca';
  symbol: string;
  side: Side;
  leverage: number;
  maintenanceMarginRate: number;
  filters: SymbolFilters;
  /** `openTime` de la vela donde se llenó la base. */
  openedAt: number;
  stopPrice: number;
  takeProfitTarget: number;
  /** Se recalcula con el promedio en cada llenado. */
  takeProfitPrice: number;
  /** Cantidad llena (positiva, la dirección la da `side`). */
  quantity: number;
  /** Suma de precio × cantidad de lo llenado. */
  costBasis: number;
  averagePrice: number;
  /** Órdenes DCA sin llenar, de la más cercana a la más lejana. */
  pending: readonly PendingOrder[];
  filledOrders: number;
  totalOrders: number;
  feesUsdt: number;
  fundingUsdt: number;
  riskUsdt: number;
}

/** Posición de un Futures Grid neutral abierta. Estado entre velas: se reemplaza entera en cada paso. */
export interface GridPosition {
  strategy: 'grid';
  symbol: string;
  side: 'neutral';
  openedAt: number;
  /** Los N+1 niveles del plan, de menor a mayor. */
  levels: readonly number[];
  quantityPerGrid: number;
  stopBottomPrice: number;
  stopTopPrice: number;
  /** Índice del nivel vacío cuando se abrió (la posición era 0). */
  initialEmpty: number;
  /** Índice del nivel vacío ahora. La posición firmada es `quantityPerGrid × (initialEmpty − empty)`. */
  empty: number;
  /** Flujo de caja de los llenados (compras restan, ventas suman), sin comisiones ni funding. */
  cash: number;
  feesUsdt: number;
  fundingUsdt: number;
  fills: number;
  cycles: number;
  riskUsdt: number;
}

/** Posición abierta de cualquier estrategia: con bot de Binance (DCA, Grid) o directa (breakout). */
export type Position = DcaPosition | GridPosition | DirectPosition;

/** Resultado de simular una vela: la posición sigue abierta o se cerró. */
export type StepResult<P extends Position> = { position: P } | { closed: ClosedPosition };

/** Cómo se sale en el take profit: `limit` es una orden maker que solo se llena si el precio la atraviesa; `market` es taker y sale al tocarlo. */
export type TakeProfitOrder = 'limit' | 'market';

/**
 * Señal de una operación directa (sin bot de Binance): lado, entrada (límite a un precio, o a mercado en la apertura de la vela siguiente),
 * stop y take profit. Precios ya redondeados al `tickSize`.
 */
export interface DirectSignal {
  symbol: string;
  side: Side;
  entry: { type: 'limit'; price: number } | { type: 'market' };
  stopPrice: number;
  takeProfitPrice: number;
  takeProfitOrder: TakeProfitOrder;
}

/**
 * Operación directa abierta (TB-31, TB-34). Parte de la unión `Position`; en el motor la estrategia que la abrió va en `OpenPosition`.
 * Estado entre velas: se reemplaza entero en cada paso.
 */
export interface DirectPosition {
  strategy: 'direct';
  symbol: string;
  side: Side;
  filters: SymbolFilters;
  /** `openTime` de la vela donde se llenó la entrada. */
  openedAt: number;
  entryPrice: number;
  stopPrice: number;
  takeProfitPrice: number;
  takeProfitOrder: TakeProfitOrder;
  /** Cantidad llena (positiva, la dirección la da `side`). */
  quantity: number;
  feesUsdt: number;
  fundingUsdt: number;
  /** 1R: la pérdida planeada al stop que calculó `risk/` (comisiones incluidas). */
  riskUsdt: number;
  /** Margen aislado puesto: lo máximo que se pierde (bruto) si el precio llega a la liquidación. */
  marginUsdt: number;
  /** Liquidación estimada que calculó `risk/` al dimensionar. */
  liquidationPrice: number;
}

/**
 * Orden límite de entrada ya dimensionada: la cantidad se calcula una sola vez, al armar la señal, con el precio de la límite
 * (la de `risk/`, la misma que ve el CEO en el mensaje); el simulador no la recalcula con el precio de llenado.
 */
export interface DirectOrder {
  signal: DirectSignal;
  filters: SymbolFilters;
  quantity: number;
  /** 1R: la pérdida planeada al stop que calculó `risk/`. */
  riskUsdt: number;
  marginUsdt: number;
  liquidationPrice: number;
  /** La orden vence: la primera vela de 1h que abre en `validUntil` o después ya no la puede llenar (ms UTC). */
  validUntil: number;
}

/** Orden límite de entrada puesta y todavía sin llenar. */
export interface DirectPendingOrder extends DirectOrder {
  /** `openTime` de la vela en la que se puso la orden. */
  placedAt: number;
}

/** Operación directa cerrada: el formato de `ClosedPosition` con `strategy: 'direct'`, los lados reales y el resultado en R. */
export type DirectClosedPosition = Omit<ClosedPosition, 'strategy' | 'side'> & {
  strategy: 'direct';
  side: Side;
  /** Neto ÷ riesgo planeado. */
  rMultiple: number;
};

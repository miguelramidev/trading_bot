// Contrato compartido del panel de práctica (TB-46, parte 5): esquemas Zod y tipos de los pedidos y las respuestas de la API.
// Lo usan el servidor (`http.ts`, `session.ts`) y el cliente de `web/`, así que solo puede importar `zod` (lo compila también el
// tsconfig del cliente). Todos los objetos son `strictObject`: un campo de más en una respuesta (por ejemplo un `openTime`) rompe el test de esquema.
import { z } from 'zod';

/** Valor de un indicador: `null` si la ventana no está completa o cruza un hueco. */
const indicatorValue = z.number().nullable();

/** Vela de 15m: `t` tiempo de sesión en segundos, `m` minuto del día en Asunción de la apertura (0 a 1439). */
export const bar15m = z.strictObject({
  t: z.number().int(),
  m: z.number().int().min(0).max(1439),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  indicators: z.strictObject({ rsi: indicatorValue, atr: indicatorValue, emaFast: indicatorValue, emaSlow: indicatorValue }),
});
export type Bar15m = z.infer<typeof bar15m>;

/** Vela de 1h: igual que la de 15m, con los indicadores de la tendencia. */
export const bar1h = z.strictObject({
  t: z.number().int(),
  m: z.number().int().min(0).max(1439),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  indicators: z.strictObject({ emaFast: indicatorValue, emaSlow: indicatorValue, adx: indicatorValue }),
});
export type Bar1h = z.infer<typeof bar1h>;

/** Períodos y niveles de los indicadores, para rotular y dibujar las líneas de nivel. */
export const indicatorSettings = z.strictObject({
  emaFastPeriod: z.number(),
  emaSlowPeriod: z.number(),
  adxPeriod: z.number(),
  adxTrendMin: z.number(),
  adxRangeMax: z.number(),
  rsiPeriod: z.number(),
  rsiLongLevel: z.number(),
  rsiShortLevel: z.number(),
  atrPeriod: z.number(),
});
export type IndicatorSettings = z.infer<typeof indicatorSettings>;

/** Fechas reales de la sesión, en ISO 8601 UTC; solo con la sesión terminada. */
export const reveal = z.strictObject({ startedAt: z.string(), endedAt: z.string(), firstVisibleAt: z.string() });
export type Reveal = z.infer<typeof reveal>;

/** Estado de una sesión. */
export const sessionStatus = z.enum(['open', 'finished', 'discarded']);
export type SessionStatus = z.infer<typeof sessionStatus>;

/** Estado de una sesión, ya enmascarado. `repeated`: el tramo ya se había visto (no cuenta para medir). */
export const sessionView = z.strictObject({
  id: z.string(),
  seq: z.number().int().positive(),
  status: sessionStatus,
  repeated: z.boolean(),
  symbol: z.string(),
  step: z.number().int().nonnegative(),
  startBarT: z.number().int(),
  candles: z.strictObject({ '15m': z.array(bar15m), '1h': z.array(bar1h) }),
  truncated: z.strictObject({ '15m': z.boolean(), '1h': z.boolean() }),
  atEnd: z.boolean(),
  indicatorSettings,
  reveal: reveal.nullable(),
});
export type SessionView = z.infer<typeof sessionView>;

/** Por qué se frenó un avance. TB-47 suma `signal`. */
export const sessionStop = z.discriminatedUnion('reason', [z.strictObject({ reason: z.literal('end_of_data') })]);
export type SessionStop = z.infer<typeof sessionStop>;

/** Lo que cambió en un avance: solo las velas que cerraron en él. */
export const sessionDelta = z.strictObject({
  step: z.number().int().nonnegative(),
  appended: z.strictObject({ '15m': z.array(bar15m), '1h': z.array(bar1h) }),
  stop: sessionStop.nullable(),
});
export type SessionDelta = z.infer<typeof sessionDelta>;

/** Ítem de la lista de sesiones; `createdAt` y `finishedAt` son horas reales de la máquina (ms UTC), no del mercado. */
export const sessionListItem = z.strictObject({
  id: z.string(),
  seq: z.number().int().positive(),
  status: sessionStatus,
  repeated: z.boolean(),
  step: z.number().int().nonnegative(),
  createdAt: z.number().int(),
  finishedAt: z.number().int().nullable(),
});
export type SessionListItem = z.infer<typeof sessionListItem>;

/** Página de la lista; `nextBefore` es el `before` de la página siguiente o `null` si no hay más. */
export const sessionList = z.strictObject({ items: z.array(sessionListItem), nextBefore: z.number().int().nullable() });
export type SessionList = z.infer<typeof sessionList>;

/** Formato único de error; `sessionId` solo en `OPEN_SESSION_EXISTS`. */
export const apiError = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), sessionId: z.string().nullable().optional() }),
});
export type ApiError = z.infer<typeof apiError>;

/** Cuerpo vacío de `POST /api/sessions`, `finish` y `discard`. */
export const emptyBody = z.strictObject({});

/** Cuerpo de `advance`: el tope de `count` por temporalidad lo aplica el servidor con `maxAdvance`. */
export const advanceBody = z.strictObject({
  fromStep: z.number().int().nonnegative(),
  count: z.number().int().positive(),
  timeframe: z.enum(['15m', '1h']),
});
export type AdvanceBody = z.infer<typeof advanceBody>;

/** Query de `GET /api/sessions`. */
export const listQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.coerce.number().int().nonnegative().optional(),
  status: sessionStatus.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

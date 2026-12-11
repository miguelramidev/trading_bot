// Velocidades de reproducción del panel de práctica (TB-46) y el paso del temporizador para cada una (funciones puras).

/** Velocidades disponibles, en velas por segundo. */
export const SPEEDS = [1, 2, 5, 10, 20] as const;

/** Una de las velocidades de `SPEEDS`. */
export type Speed = (typeof SPEEDS)[number];

/** Velocidad con la que empieza cada sesión. */
export const DEFAULT_SPEED: Speed = 2;

/** Intervalo mínimo entre pedidos: por encima de 10 velas/s se piden varias velas por pedido en lugar de pedir más seguido. */
export const MIN_TICK_MS = 100;

/** Cada cuánto se pide y cuántas velas de 15m trae cada pedido. */
export interface PlaybackStep {
  readonly intervalMs: number;
  readonly count: number;
}

/** Paso de la reproducción: intervalo `max(1000 / velocidad, 100 ms)` y `count = velocidad × intervalo / 1000` (a 20 velas/s, 2 velas cada 100 ms). */
export function playbackStep(speed: Speed): PlaybackStep {
  const intervalMs = Math.max(1000 / speed, MIN_TICK_MS);
  return { intervalMs, count: Math.round((speed * intervalMs) / 1000) };
}

/** La velocidad vecina en la dirección pedida; en el extremo devuelve la misma. */
export function stepSpeed(speed: Speed, direction: 1 | -1): Speed {
  const index = SPEEDS.indexOf(speed) + direction;
  return SPEEDS[index] ?? speed;
}

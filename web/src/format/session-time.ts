// Tiempo de sesión del panel de práctica (TB-46): hora del día, número de vela y tiempo simulado. Aritmética entera, sin `Date`:
// el cliente nunca tiene una fecha real (la hora del eje sale de `m`, el minuto del día en Asunción que manda el servidor).
const MINUTES_PER_DAY = 1440;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_DAY = 86_400;
const BAR_SECONDS = 900;
const BAR_MINUTES = 15;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `hh:mm` desde el minuto del día de Asunción (`m` de una vela, 0 a 1439): `1275` da "21:15". */
export function clockFromMinute(minuteOfDay: number): string {
  return `${pad2(Math.floor(minuteOfDay / MINUTES_PER_HOUR))}:${pad2(minuteOfDay % MINUTES_PER_HOUR)}`;
}

/**
 * `hh:mm` desde el tiempo de sesión `t` (segundos): el ancla es la medianoche de Asunción, así que es `t mod 86400`.
 * Solo es el respaldo de `m`: se corre una hora si la sesión cruza un cambio de horario (decisión 1 del diseño).
 */
export function clock(t: number): string {
  const secondOfDay = ((t % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  return clockFromMinute(Math.floor(secondOfDay / 60));
}

/** Número de vela respecto del inicio, como lo escribe el diseño: "+37", "0" en el inicio y "-12" en el historial. */
export function barNumber(t: number, startBarT: number): string {
  const n = Math.round((t - startBarT) / BAR_SECONDS);
  return n > 0 ? `+${n}` : String(n);
}

/** Tiempo simulado de una sesión que avanzó `step` velas de 15m: "9 h 15 min", "10 h", "14 d 20 h 30 min". */
export function elapsed(step: number): string {
  const total = step * BAR_MINUTES;
  const days = Math.floor(total / MINUTES_PER_DAY);
  const hours = Math.floor((total % MINUTES_PER_DAY) / MINUTES_PER_HOUR);
  const minutes = total % MINUTES_PER_HOUR;
  const parts = [days > 0 ? `${days} d` : '', hours > 0 ? `${hours} h` : '', minutes > 0 ? `${minutes} min` : ''].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : '0 min';
}

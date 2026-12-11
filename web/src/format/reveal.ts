// Fechas reveladas de una sesión terminada (TB-46): ISO UTC a "14 mar 2023, 03:15" en hora de Asunción.
// Es el único archivo del cliente que puede usar `Date` (lo controla ESLint): solo se llama con la sesión terminada (`reveal`).
const formatter = new Intl.DateTimeFormat('es-PY', {
  timeZone: 'America/Asuncion',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** `true` si `iso` es una fecha que `formatRevealDate` puede mostrar. */
export function isValidRevealDate(iso: string): boolean {
  return !Number.isNaN(new Date(iso).getTime());
}

/** Fecha revelada desde un ISO 8601 UTC: `"2023-03-14T06:15:00.000Z"` da "14 mar 2023, 03:15" (UTC-3 en verano). Con una fecha inválida devuelve "" (no lanza). */
export function formatRevealDate(iso: string): string {
  if (!isValidRevealDate(iso)) return '';
  const parts = Object.fromEntries(formatter.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const month = (parts['month'] ?? '').replace(/\.$/, '');
  return `${parts['day'] ?? ''} ${month} ${parts['year'] ?? ''}, ${parts['hour'] ?? ''}:${parts['minute'] ?? ''}`;
}

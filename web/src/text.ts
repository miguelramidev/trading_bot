// Todos los textos del panel de práctica (TB-46), en español rioplatense, en un solo lugar (diseño `TB-46-panel-replay.md`, "Textos").
// Donde el diseño dice "replay", el CEO decidió "práctica". Ningún texto lleva una fecha. TB-47, TB-48 y TB-50 suman sus textos acá.
import type { Announcement, SessionNotice } from './session/practice-session';
import { formatCount, formatIndicator, formatPrice } from './format/numbers';

/** Sitio de TradingView al que enlaza la atribución de Lightweight Charts. */
export const TRADINGVIEW_URL = 'https://www.tradingview.com';

/** Textos del pie de página. */
export const attributionText = {
  prefix: 'Gráficos:',
  link: 'TradingView Lightweight Charts',
} as const;

/** Textos comunes a varias pantallas. */
export const commonText = {
  appTitle: 'Panel de práctica',
  retry: 'Reintentar',
  backHome: 'Volver al inicio',
  sessionNotFound: 'No encontramos esa sesión.',
  serverError: 'No se pudo hablar con el servidor del panel. Revisá que siga corriendo en tu computadora.',
  loadingCandles: 'Cargando velas…',
} as const;

/**
 * Comandos que se corren (cada uno por separado) cuando faltan velas en la caché: los dos de `syncHint` en `src/commands/practice.ts`
 * (fuente de verdad), con el `--from` que calcula ese archivo (hoy 2020-05-25 para velas y 2020-12-11 para funding; ver `docs/practice.md`).
 */
export const CACHE_COMMANDS = [
  'pnpm candles:sync --symbol BTCUSDT --interval 5m --interval 15m --interval 1h --interval 1d --from 2020-05-25',
  'pnpm funding:sync --symbol BTCUSDT --from 2020-12-11',
] as const;

/** Textos de la pantalla de inicio. */
export const homeText = {
  title: 'Panel de práctica',
  intro: 'BTCUSDT, velas de 15 minutos. La fecha está oculta hasta que termines la sesión.',
  loading: 'Cargando…',
  start: 'Empezar sesión nueva',
  starting: 'Eligiendo un punto al azar…',
  openSessionTitle: 'Sesión en curso',
  resume: 'Continuar',
  discard: 'Descartar sesión',
  discarding: 'Descartando…',
  confirmTitle: '¿Empezar otra sesión?',
  confirmBody: 'Ya tenés una sesión en curso. Si empezás otra, esta se descarta. ¿Seguir?',
  confirmAccept: 'Descartar y empezar otra',
  confirmCancel: 'Volver',
  cacheTitle: 'Faltan velas en la caché local.',
  cacheBody:
    'Las velas de la caché local (data/candles/candles.db) no alcanzan para empezar una sesión de BTCUSDT. Corré estos comandos en la terminal, uno por vez, y volvé a revisar:',
  copyCommand: 'Copiar comando',
  commandCopied: 'Comando copiado',
  recheck: 'Volver a revisar',
} as const;

/** "Sesión 5 · vela +184": el avance de una sesión abierta, sin fecha de mercado. */
export function openSessionSummary(seq: number, step: number): string {
  const bar = step > 0 ? `+${formatCount(step)}` : formatCount(step);
  return `Sesión ${formatCount(seq)} · vela ${bar}`;
}

/** Textos de la pantalla de práctica (los usa la parte 5): barra superior, controles, gráficos y diálogos. */
export const practiceText = {
  session: 'Sesión',
  bar: 'vela',
  simulated: 'simulado:',
  price: 'Precio',
  finish: 'Terminar sesión',
  stepOnce: 'Avanzar una vela (→)',
  play: 'Reproducir (Espacio)',
  pause: 'Pausar (Espacio)',
  speedDown: 'Bajar velocidad (-)',
  speedUp: 'Subir velocidad (+)',
  backToLast: 'Volver a la última vela (R)',
  barsTraveled: 'Velas recorridas:',
  shortcuts: 'Atajos: ?',
  shortcutsTitle: 'Atajos de teclado',
  closeDialog: 'Cerrar',
  endOfData: 'Llegaste al final de los datos. No hay más velas para recorrer.',
  chart15m: 'BTCUSDT 15m',
  chart1h: 'BTCUSDT 1h · solo velas cerradas',
  startMarker: 'Inicio',
  lastClosedMarker: 'Última cerrada',
  finishDialogTitle: '¿Terminar la sesión?',
  finishDialogBody: 'Se revela el período y ya no vas a poder seguir avanzando. Si hay una operación abierta, no cuenta en las métricas.',
  finishDialogCancel: 'Seguir en la sesión',
  controlsLabel: 'Controles de avance',
  sidePanelLabel: 'Panel lateral',
  chartsLabel: 'Gráficos',
  currency: 'USDT',
  noValue: '-',
} as const;

/** Etiqueta accesible de un gráfico: "Gráfico de 15 minutos. Última vela: cierre 67.250,00, RSI 41,2". Sin datos, solo el título. */
export function chartLabel15m(close: number | null, rsi: number | null): string {
  const title = 'Gráfico de 15 minutos';
  if (close === null) return title;
  const tail = rsi === null ? '' : `, RSI ${formatIndicator(rsi)}`;
  return `${title}. Última vela: cierre ${formatPrice(close)}${tail}`;
}

/** Etiqueta accesible del gráfico de 1h: "Gráfico de 1 hora, solo velas cerradas. ADX 28,4". */
export function chartLabel1h(adx: number | null): string {
  const title = 'Gráfico de 1 hora, solo velas cerradas';
  return adx === null ? title : `${title}. ADX ${formatIndicator(adx)}`;
}

/** "Velocidad: 2 velas/s". */
export function speedLabel(speed: number): string {
  return `Velocidad: ${speed} velas/s`;
}

/** Atajos de la ayuda `?` de TB-46: tecla y acción. */
export const SHORTCUT_HELP = [
  { keys: '→', action: 'Avanzar una vela' },
  { keys: 'Espacio', action: 'Reproducir o pausar' },
  { keys: '- y +', action: 'Bajar o subir la velocidad' },
  { keys: 'R', action: 'Volver a la última vela' },
  { keys: '?', action: 'Mostrar u ocultar esta ayuda' },
  { keys: 'Esc', action: 'Cerrar la ayuda o un diálogo' },
] as const;

/** Avisos de la barra superior; la clave es el `notice` del orquestador. */
export const noticeText: Readonly<Record<SessionNotice, string>> = {
  advance_failed: 'No se pudo avanzar. Reintentá.',
  finish_failed: 'No se pudo terminar la sesión. Reintentá.',
};

/** Lo que lee el lector de pantalla en cada evento; la clave es el `kind` del anuncio del orquestador. */
export const announcementText: Readonly<Record<Announcement['kind'], string>> = {
  paused: 'Pausado.',
  stepped: 'Avanzaste una vela.',
  end_of_data: 'Llegaste al final de los datos. No hay más velas para recorrer.',
};

/** Textos del resumen mínimo de la sesión . */
export const summaryText = {
  title: (seq: number): string => `Sesión ${formatCount(seq)} terminada`,
  period: (from: string, to: string): string => `Recorriste del ${from} al ${to} (hora de Asunción).`,
  barsTraveled: (bars: number, elapsed: string): string => `Velas recorridas: ${formatCount(bars)} (${elapsed})`,
  startAnother: 'Empezar otra sesión',
  backHome: 'Volver al inicio',
} as const;

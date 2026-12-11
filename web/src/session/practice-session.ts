// Orquestador de la sesión de práctica (TB-46): toda la lógica de la pantalla sin React, sin DOM y sin Lightweight Charts.
// Un solo pedido por vez, reproducción de 1 a 20 velas/s sin encolar, resincronización ante el 409 `SESSION_STEP_MISMATCH` y errores tipados.
// El reloj y el temporizador se inyectan (sin `Date` ni `setTimeout`), así que se prueba con la API falsa y un temporizador falso.
// Las velas no viven en el estado: van directo a `charts`.
import type { SessionDelta, SessionView } from '../../../src/practice/contract';
import { ERROR_CODES, isApiErrorCode, type PracticeApi } from '../api/practice-api';
import { DEFAULT_SPEED, playbackStep, stepSpeed, type Speed } from './speed';

/** Lo que el orquestador usa de los gráficos (lo cumple `PracticeCharts`; en los tests, un doble). */
export interface SessionCharts {
  reset(view: SessionView): void;
  append(appended: SessionDelta['appended']): void;
}

/** Temporizador inyectado. */
export interface SessionTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** Reloj inyectado, en ms (solo para descontar lo que tardó un pedido del intervalo de la reproducción). */
export interface SessionClock {
  now(): number;
}

/** Dependencias de `createPracticeSession`. */
export interface PracticeSessionDeps {
  readonly api: PracticeApi;
  readonly charts: SessionCharts;
  readonly timer: SessionTimer;
  readonly clock: SessionClock;
}

/** `loading` cargando; `ready` sesión abierta; `not_found` no existe (o descartada); `error` no se pudo cargar; `finished` terminada (ir al resumen). */
export type SessionStatus = 'loading' | 'ready' | 'not_found' | 'error' | 'finished';

/** Aviso de la barra superior: falló un avance o falló terminar la sesión. Ambos se reintentan con `retry`. */
export type SessionNotice = 'advance_failed' | 'finish_failed';

/** Lo que cambió que vale la pena anunciar al lector de pantalla. `seq` crece en cada evento, para anunciar dos iguales seguidos. */
export interface Announcement {
  readonly kind: 'paused' | 'stepped' | 'end_of_data';
  readonly seq: number;
}

/** Cierre y indicadores de la última vela de 15m y de 1h cerradas, para la barra superior y la etiqueta accesible. */
export interface LastBarsSummary {
  readonly price: number | null;
  readonly rsi15m: number | null;
  readonly adx1h: number | null;
}

/** Lo que muestra React. Una instancia nueva por cada cambio. */
export interface SessionState {
  readonly status: SessionStatus;
  /** Velas de 15m recorridas desde el inicio. */
  readonly step: number;
  readonly playing: boolean;
  readonly speed: Speed;
  /** Hay un pedido en vuelo (avanzar o resincronizar). */
  readonly inFlight: boolean;
  /** No hay más velas: avanzar y reproducir no hacen nada. */
  readonly atEnd: boolean;
  readonly notice: SessionNotice | null;
  readonly summary: LastBarsSummary | null;
  readonly announcement: Announcement | null;
}

/** Interfaz del orquestador. */
export interface PracticeSession {
  /** Carga la sesión. Con `initial` (la vista recién creada) no pide `GET`. Cancela lo que estuviera en curso. */
  load(id: string, initial?: SessionView): Promise<void>;
  /** Avanza una vela de 15m (se ignora con un pedido en vuelo, reproduciendo o sin velas). */
  stepOnce(): void;
  /** Reproduce o pausa. */
  togglePlay(): void;
  pause(): void;
  faster(): void;
  slower(): void;
  /** Repite lo último que falló (cargar, avanzar o terminar). */
  retry(): void;
  /** Termina la sesión en el servidor; con éxito el estado pasa a `finished`. */
  finish(): Promise<void>;
  getState(): SessionState;
  /** Para `useSyncExternalStore`; devuelve la función que cancela la suscripción. */
  subscribe(listener: () => void): () => void;
}

const INITIAL_STATE: SessionState = {
  status: 'loading',
  step: 0,
  playing: false,
  speed: DEFAULT_SPEED,
  inFlight: false,
  atEnd: false,
  notice: null,
  summary: null,
  announcement: null,
};

/** Cómo se clasifica un error de un pedido. */
type Failure = 'mismatch' | 'finished' | 'not_found' | 'other';

function classify(error: unknown): Failure {
  if (isApiErrorCode(error, ERROR_CODES.stepMismatch)) return 'mismatch';
  if (isApiErrorCode(error, ERROR_CODES.finished)) return 'finished';
  if (isApiErrorCode(error, ERROR_CODES.notFound) || isApiErrorCode(error, ERROR_CODES.discarded)) return 'not_found';
  return 'other';
}

/** Cierre y RSI de la última vela de 15m y ADX de la última de 1h, o `null` si todavía no hay velas. */
function summarize(last15m: SessionView['candles']['15m'][number] | undefined, last1h: SessionView['candles']['1h'][number] | undefined): LastBarsSummary | null {
  if (last15m === undefined) return null;
  return { price: last15m.c, rsi15m: last15m.indicators.rsi, adx1h: last1h?.indicators.adx ?? null };
}

/** Crea el orquestador de una sesión de práctica. */
export function createPracticeSession(deps: PracticeSessionDeps): PracticeSession {
  const { api, charts, timer, clock } = deps;
  const listeners = new Set<() => void>();
  let state = INITIAL_STATE;
  let sessionId = '';
  /** Cambia con cada `load`: lo que vuelve de una carga anterior se descarta. */
  let epoch = 0;
  let loadController: AbortController | null = null;
  let tick: unknown = null;
  let finishing = false;
  let last15m: SessionView['candles']['15m'][number] | undefined;
  let last1h: SessionView['candles']['1h'][number] | undefined;
  let announceSeq = 0;

  function set(patch: Partial<SessionState>): void {
    state = { ...state, ...patch };
    listeners.forEach((listener) => {
      listener();
    });
  }

  function announce(kind: Announcement['kind']): Announcement {
    announceSeq += 1;
    return { kind, seq: announceSeq };
  }

  function clearTick(): void {
    if (tick !== null) timer.clear(tick);
    tick = null;
  }

  /** Pausa sin anunciar (fallos y cambios de sesión: los avisa la barra, no el lector de pantalla). */
  function stopPlaying(): void {
    clearTick();
    if (state.playing) set({ playing: false });
  }

  function applyView(view: SessionView): void {
    charts.reset(view);
    last15m = view.candles['15m'].at(-1);
    last1h = view.candles['1h'].at(-1);
    set({ step: view.step, atEnd: view.atEnd, summary: summarize(last15m, last1h) });
  }

  function applyDelta(delta: SessionDelta): void {
    charts.append(delta.appended);
    last15m = delta.appended['15m'].at(-1) ?? last15m;
    last1h = delta.appended['1h'].at(-1) ?? last1h;
    set({ step: delta.step, summary: summarize(last15m, last1h) });
  }

  /** Pide la vista actual y redibuja: el gráfico queda al día con el servidor. */
  async function resync(myEpoch: number): Promise<void> {
    const view = await api.getSession(sessionId);
    if (myEpoch !== epoch) return;
    if (view.status === 'finished') {
      set({ status: 'finished' });
      return;
    }
    if (view.status === 'discarded') {
      set({ status: 'not_found' });
      return;
    }
    applyView(view);
  }

  function handleFailure(error: unknown): void {
    switch (classify(error)) {
      case 'finished':
        set({ status: 'finished' });
        return;
      case 'not_found':
        set({ status: 'not_found' });
        return;
      default:
        set({ notice: 'advance_failed' });
    }
  }

  /** Un pedido de avance. Devuelve `true` si salió bien y la reproducción puede seguir. */
  async function advance(count: number): Promise<boolean> {
    const myEpoch = epoch;
    set({ inFlight: true, notice: null });
    try {
      const delta = await api.advance(sessionId, { fromStep: state.step, count, timeframe: '15m' });
      if (myEpoch !== epoch) return false;
      applyDelta(delta);
      if (delta.stop?.reason === 'end_of_data') {
        stopPlaying();
        set({ atEnd: true, announcement: announce('end_of_data') });
        return false;
      }
      return true;
    } catch (error) {
      if (myEpoch !== epoch) return false;
      stopPlaying();
      if (classify(error) === 'mismatch') {
        try {
          await resync(myEpoch);
        } catch (resyncError) {
          if (myEpoch === epoch) handleFailure(resyncError);
        }
      } else {
        handleFailure(error);
      }
      return false;
    } finally {
      if (myEpoch === epoch) set({ inFlight: false });
    }
  }

  function canAdvance(): boolean {
    return state.status === 'ready' && !state.inFlight && !state.atEnd && !finishing;
  }

  /** Un tick de la reproducción: pide, y recién cuando vuelve programa el siguiente (si el servidor tarda, la velocidad baja sola). */
  async function playTick(): Promise<void> {
    tick = null;
    if (!state.playing || !canAdvance()) return;
    const { intervalMs, count } = playbackStep(state.speed);
    const startedAt = clock.now();
    const ok = await advance(count);
    if (!ok || !state.playing) return;
    const wait = Math.max(0, intervalMs - (clock.now() - startedAt));
    tick = timer.set(() => void playTick(), wait);
  }

  async function load(id: string, initial?: SessionView): Promise<void> {
    stopPlaying();
    loadController?.abort();
    epoch += 1;
    const myEpoch = epoch;
    sessionId = id;
    finishing = false;
    last15m = undefined;
    last1h = undefined;
    state = { ...INITIAL_STATE, speed: state.speed };
    set({});
    const controller = new AbortController();
    loadController = controller;
    try {
      const view = initial ?? (await api.getSession(id, { signal: controller.signal }));
      if (myEpoch !== epoch) return;
      if (view.status === 'finished') {
        set({ status: 'finished' });
        return;
      }
      if (view.status === 'discarded') {
        set({ status: 'not_found' });
        return;
      }
      applyView(view);
      set({ status: 'ready' });
    } catch (error) {
      if (myEpoch !== epoch) return;
      // Un id que no es UUID da 400: para el usuario es una sesión que no existe, y reintentar no sirve.
      const missing = classify(error) === 'not_found' || isApiErrorCode(error, ERROR_CODES.invalidRequest);
      set({ status: missing ? 'not_found' : 'error' });
    }
  }

  async function finish(): Promise<void> {
    if (state.status !== 'ready' || finishing) return;
    const myEpoch = epoch;
    stopPlaying();
    finishing = true;
    set({ notice: null });
    try {
      await api.finish(sessionId);
      if (myEpoch === epoch) set({ status: 'finished' });
    } catch (error) {
      if (myEpoch !== epoch) return;
      if (classify(error) === 'other') set({ notice: 'finish_failed' });
      else handleFailure(error);
    } finally {
      if (myEpoch === epoch) finishing = false;
    }
  }

  function stepOnce(): void {
    if (state.playing || !canAdvance()) return;
    void advance(1).then((ok) => {
      if (ok) set({ announcement: announce('stepped') });
    });
  }

  function pause(): void {
    if (!state.playing) return;
    stopPlaying();
    set({ announcement: announce('paused') });
  }

  function togglePlay(): void {
    if (state.playing) {
      pause();
      return;
    }
    if (!canAdvance()) return;
    set({ playing: true });
    void playTick();
  }

  function retry(): void {
    if (state.status === 'error') {
      void load(sessionId);
      return;
    }
    if (state.notice === 'finish_failed') {
      void finish();
      return;
    }
    if (state.notice === 'advance_failed') stepOnce();
  }

  return {
    load,
    finish,
    stepOnce,
    togglePlay,
    pause,
    retry,
    faster: () => {
      set({ speed: stepSpeed(state.speed, 1) });
    },
    slower: () => {
      set({ speed: stepSpeed(state.speed, -1) });
    },
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

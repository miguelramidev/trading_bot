// Área de gráficos de la pantalla de práctica: los dos contenedores (15m y 1h), el esqueleto de carga y "Volver a la última vela (R)".
// `createChartsHost` es el controlador que se le pasa al orquestador como `charts`: crea `createPracticeCharts` cuando ya hay contenedores
// y vista (los períodos salen de `view.indicatorSettings`), y guarda la vista si llega antes que los contenedores. Es lo único de acá
// que toca el controlador de gráficos; `lightweight-charts` no se importa fuera de `chart/`.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { SessionView } from '../../../src/practice/contract';
import { createPracticeCharts, type PracticeCharts } from '../chart/practice-charts';
import type { LastBarsSummary, SessionCharts } from '../session/practice-session';
import { chartLabel15m, chartLabel1h, commonText, practiceText } from '../text';

/** Controlador de gráficos para el orquestador, con el ciclo de vida de los contenedores. */
export interface ChartsHost extends SessionCharts {
  /** Los contenedores ya están en el DOM. Si había una vista esperando, se dibuja. */
  attach(el: { chart15m: HTMLElement; chart1h: HTMLElement }): void;
  /** Los contenedores se van: destruye los gráficos. */
  detach(): void;
  recenter(): void;
  onFollowChange(callback: (following: boolean) => void): () => void;
}

/** Crea el controlador. Uno por pantalla de práctica. */
export function createChartsHost(): ChartsHost {
  let elements: { chart15m: HTMLElement; chart1h: HTMLElement } | null = null;
  let charts: PracticeCharts | null = null;
  let stopFollowing: (() => void) | null = null;
  let pending: SessionView | null = null;
  const followListeners = new Set<(following: boolean) => void>();

  function reset(view: SessionView): void {
    if (charts === null && elements !== null) {
      charts = createPracticeCharts(elements, view.indicatorSettings);
      stopFollowing = charts.onFollowChange((following) => {
        followListeners.forEach((listener) => {
          listener(following);
        });
      });
    }
    if (charts === null) {
      pending = view;
      return;
    }
    pending = null;
    charts.reset(view);
  }

  return {
    reset,
    append: (appended) => {
      charts?.append(appended);
    },
    attach: (el) => {
      elements = el;
      if (pending !== null) reset(pending);
    },
    detach: () => {
      stopFollowing?.();
      charts?.destroy();
      stopFollowing = null;
      charts = null;
      elements = null;
    },
    recenter: () => {
      charts?.recenter();
    },
    onFollowChange: (callback) => {
      followListeners.add(callback);
      return () => {
        followListeners.delete(callback);
      };
    },
  };
}

interface ChartsAreaProps {
  readonly host: ChartsHost;
  readonly loading: boolean;
  readonly summary: LastBarsSummary | null;
  /** Cambia solo en los eventos que se anuncian (pausar, avanzar una vela, fin): las etiquetas accesibles se actualizan ahí y no en cada vela. */
  readonly labelKey: string;
}

/** Los dos gráficos. Los contenedores están siempre en el DOM (el controlador los necesita antes de que llegue la vista). */
export function ChartsArea({ host, loading, summary, labelKey }: ChartsAreaProps): ReactElement {
  const ref15m = useRef<HTMLDivElement>(null);
  const ref1h = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [labelled, setLabelled] = useState({ key: labelKey, summary });
  if (labelled.key !== labelKey) setLabelled({ key: labelKey, summary });

  useEffect(() => {
    const chart15m = ref15m.current;
    const chart1h = ref1h.current;
    if (chart15m === null || chart1h === null) return;
    host.attach({ chart15m, chart1h });
    const stop = host.onFollowChange(setFollowing);
    return () => {
      stop();
      host.detach();
    };
  }, [host]);

  return (
    <section className="charts" aria-label={practiceText.chartsLabel} aria-busy={loading}>
      {!following && (
        <button type="button" className="charts__recenter" onClick={() => {
            host.recenter();
          }}>
          {practiceText.backToLast}
        </button>
      )}
      <div className="charts__box charts__box--15m">
        <div ref={ref15m} className="charts__canvas" role="img" aria-label={chartLabel15m(labelled.summary?.price ?? null, labelled.summary?.rsi15m ?? null)} />
      </div>
      <div className="charts__box charts__box--1h">
        <div ref={ref1h} className="charts__canvas" role="img" aria-label={chartLabel1h(labelled.summary?.adx1h ?? null)} />
      </div>
      {loading && (
        <div className="charts__loading" aria-hidden="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton" />
          <div className="skeleton" />
          <p className="muted">{commonText.loadingCandles}</p>
        </div>
      )}
    </section>
  );
}

// Pantalla de práctica (TB-46, parte 5): barra superior, controles, gráficos, panel lateral, avisos y ayuda de atajos.
// Arma el orquestador con un temporizador y un reloj reales y le pasa como `charts` el controlador de `ChartsArea`.
// Estados: cargando (esqueleto), error del servidor, sesión inexistente, fin de los datos y error al avanzar. Sin fechas.
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import type { PracticeApi } from '../api/practice-api';
import { HOME_PATH, navigate, summaryPath, takeHandoff } from '../app/router';
import { ChartsArea, createChartsHost } from '../components/ChartsArea';
import { Controls } from '../components/Controls';
import { NoticeBar } from '../components/NoticeBar';
import { ShortcutsDialog } from '../components/ShortcutsDialog';
import { SidePanel } from '../components/SidePanel';
import { TopBar } from '../components/TopBar';
import { useShortcuts, usePauseWhenHidden } from '../keys/use-shortcuts';
import { createPracticeSession, type SessionTimer } from '../session/practice-session';
import { announcementText, commonText } from '../text';

const realTimer: SessionTimer = {
  set: (fn, ms) => window.setTimeout(fn, ms),
  clear: (handle) => {
    if (typeof handle === 'number') window.clearTimeout(handle);
  },
};
const realClock = { now: () => performance.now() };

/** Mensaje al centro con una acción (error del servidor, sesión inexistente). */
function Problem({ message, action, onAction }: { message: string; action: string; onAction: () => void }): ReactElement {
  return (
    <section className="screen">
      <div className="card card--problem" role="alert">
        <p>{message}</p>
        <button type="button" onClick={onAction}>
          {action}
        </button>
      </div>
    </section>
  );
}

/** Pantalla de práctica de la sesión `id`. */
export function PracticeScreen({ api, id }: { api: PracticeApi; id: string }): ReactElement {
  const [seq, setSeq] = useState<number | null>(null);
  const [host] = useState(createChartsHost);
  const [session] = useState(() =>
    createPracticeSession({
      api,
      timer: realTimer,
      clock: realClock,
      charts: {
        reset: (view) => {
          setSeq(view.seq);
          host.reset(view);
        },
        append: (appended) => {
          host.append(appended);
        },
      },
    }),
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const state = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getState(),
  );
  const retry = (): void => {
    session.retry();
  };

  useEffect(() => {
    void session.load(id, takeHandoff(id) ?? undefined);
    return () => {
      session.pause();
    };
  }, [session, id]);

  useEffect(() => {
    if (state.status === 'finished') navigate(summaryPath(id));
  }, [state.status, id]);

  useShortcuts({
    step: () => {
      session.stepOnce();
    },
    togglePlay: () => {
      session.togglePlay();
    },
    faster: () => {
      session.faster();
    },
    slower: () => {
      session.slower();
    },
    recenter: () => {
      host.recenter();
    },
    help: () => {
      setHelpOpen((open) => !open);
    },
  });
  usePauseWhenHidden(() => {
    session.pause();
  });

  if (state.status === 'not_found') {
    return <Problem message={commonText.sessionNotFound} action={commonText.backHome} onAction={() => { navigate(HOME_PATH); }} />;
  }
  if (state.status === 'error') {
    return <Problem message={commonText.serverError} action={commonText.retry} onAction={retry} />;
  }

  const finish = (): void => {
    void session.finish();
  };
  const ready = state.status === 'ready';
  const announcement = state.announcement;
  return (
    <div className="practice">
      <TopBar seq={seq} step={state.step} price={state.summary?.price ?? null} canFinish={ready} onFinish={finish} />
      <Controls
        ready={ready}
        playing={state.playing}
        atEnd={state.atEnd}
        speed={state.speed}
        onStep={() => {
          session.stepOnce();
        }}
        onTogglePlay={() => {
          session.togglePlay();
        }}
        onSlower={() => {
          session.slower();
        }}
        onFaster={() => {
          session.faster();
        }}
      />
      <NoticeBar notice={state.notice} atEnd={state.atEnd} onRetry={retry} onFinish={finish} />
      <div className="practice__body">
        <ChartsArea host={host} loading={!ready} summary={state.summary} labelKey={`${state.status}:${announcement?.seq ?? 0}`} />
        <SidePanel
          step={state.step}
          onOpenShortcuts={() => {
            setHelpOpen(true);
          }}
        />
      </div>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement !== null && <p key={announcement.seq}>{announcementText[announcement.kind]}</p>}
      </div>
      <ShortcutsDialog
        open={helpOpen}
        onClose={() => {
          setHelpOpen(false);
        }}
      />
    </div>
  );
}

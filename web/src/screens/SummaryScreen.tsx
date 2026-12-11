// Resumen de la sesión terminada (TB-46): revela el período real (único lugar del cliente que muestra fechas) y las velas recorridas.
// Estados: cargando (esqueleto), error del servidor con "Reintentar", sesión inexistente o descartada, y sesión todavía abierta (vuelve a la práctica).
import { useEffect, useState, type ReactElement } from 'react';
import type { SessionView } from '../../../src/practice/contract';
import { ERROR_CODES, isApiErrorCode, type PracticeApi } from '../api/practice-api';
import { HOME_PATH, navigate, sessionPath } from '../app/router';
import { Skeleton } from '../components/Skeleton';
import { elapsed } from '../format/session-time';
import { formatRevealDate, isValidRevealDate } from '../format/reveal';
import { commonText, homeText, summaryText } from '../text';

/** Qué se sabe de la sesión: se está pidiendo, falló, no existe o ya llegó. */
type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'ready'; readonly view: SessionView };

/** Problema al empezar otra sesión: solo el error general; los demás casos se resuelven en el inicio. */
type StartProblem = 'server' | null;

function Problem({ message, action, onAction }: { message: string; action: string; onAction: () => void }): ReactElement {
  return (
    <section className="screen home">
      <div className="card card--problem" role="alert">
        <p>{message}</p>
        <button type="button" onClick={onAction}>
          {action}
        </button>
      </div>
    </section>
  );
}

/** Resumen de la sesión `id`. Recibe la API (real o falsa). */
export function SummaryScreen({ api, id }: { api: PracticeApi; id: string }): ReactElement {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<StartProblem>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.getSession(id, { signal: controller.signal }).then(
      (view) => {
        setLoaded({ kind: 'ready', view });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // Un id que no es UUID da 400: para el usuario es una sesión que no existe.
        const missing = isApiErrorCode(error, ERROR_CODES.notFound) || isApiErrorCode(error, ERROR_CODES.invalidRequest);
        setLoaded(missing ? { kind: 'not_found' } : { kind: 'error' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, id, attempt]);

  const view = loaded.kind === 'ready' ? loaded.view : null;
  const stillOpen = view?.status === 'open';
  useEffect(() => {
    if (stillOpen) navigate(sessionPath(id));
  }, [stillOpen, id]);

  async function startAnother(): Promise<void> {
    setCreating(true);
    setProblem(null);
    try {
      const created = await api.createSession();
      navigate(sessionPath(created.id), created);
    } catch (error) {
      setCreating(false);
      if (isApiErrorCode(error, ERROR_CODES.noValidStart) || isApiErrorCode(error, ERROR_CODES.openSessionExists)) {
        navigate(HOME_PATH);
      } else {
        setProblem('server');
      }
    }
  }

  if (loaded.kind === 'error') {
    return (
      <Problem
        message={commonText.serverError}
        action={commonText.retry}
        onAction={() => {
          setLoaded({ kind: 'loading' });
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  // Una sesión descartada no revela nada: para el cliente es como si no existiera.
  if (loaded.kind === 'not_found' || view?.status === 'discarded' || (view?.status === 'finished' && view.reveal === null)) {
    return (
      <Problem
        message={commonText.sessionNotFound}
        action={commonText.backHome}
        onAction={() => {
          navigate(HOME_PATH);
        }}
      />
    );
  }
  if (view === null || view.status !== 'finished' || view.reveal === null) {
    return (
      <section className="screen home">
        <Skeleton label={homeText.loading} />
      </section>
    );
  }

  // Con una fecha inválida se omite la línea del período (el resto del resumen sigue valiendo).
  const showPeriod = isValidRevealDate(view.reveal.startedAt) && isValidRevealDate(view.reveal.endedAt);
  return (
    <section className="screen home">
      <h1>{summaryText.title(view.seq)}</h1>
      <div className="card">
        {showPeriod && (
          <p>{summaryText.period(formatRevealDate(view.reveal.startedAt), formatRevealDate(view.reveal.endedAt))}</p>
        )}
        <p>{summaryText.barsTraveled(view.step, elapsed(view.step))}</p>
      </div>
      {problem === 'server' && (
        <div className="card card--problem" role="alert">
          <p>{commonText.serverError}</p>
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="button--primary"
          disabled={creating}
          aria-busy={creating}
          onClick={() => {
            void startAnother();
          }}
        >
          {creating ? homeText.starting : summaryText.startAnother}
        </button>
        <button
          type="button"
          className="button--secondary"
          disabled={creating}
          onClick={() => {
            navigate(HOME_PATH);
          }}
        >
          {summaryText.backHome}
        </button>
      </div>
    </section>
  );
}

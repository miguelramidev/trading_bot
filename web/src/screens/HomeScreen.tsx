// Pantalla de inicio del panel de práctica (TB-46): empezar una sesión nueva o retomar la que está abierta.
// Estados: cargando (esqueleto), error del servidor, sesión abierta, creando (sin doble envío), confirmación de reemplazo y
// "faltan velas en la caché" (503 NO_VALID_START). Estado local: no hay caché entre pantallas.
import { useEffect, useState, type ReactElement } from 'react';
import type { SessionListItem } from '../../../src/practice/contract';
import { ERROR_CODES, isApiErrorCode, type PracticeApi } from '../api/practice-api';
import { navigate, sessionPath } from '../app/router';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Skeleton } from '../components/Skeleton';
import { CACHE_COMMANDS, commonText, homeText, openSessionSummary } from '../text';

/** La sesión abierta: se está pidiendo, falló el pedido o ya se sabe si hay una. */
type OpenSessionState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly open: SessionListItem | null };

/** Lo que está haciendo la pantalla por pedido del usuario. */
type Busy = 'idle' | 'creating' | 'discarding';

/** Por qué falló la última acción: el servidor no respondió, o las velas de la caché no alcanzan. */
type Problem = 'server' | 'no_valid_start' | null;

interface CommandRowProps {
  readonly command: string;
}

/** Un comando para copiar, con su botón. */
function CommandRow({ command }: CommandRowProps): ReactElement {
  const [copied, setCopied] = useState(false);
  function copy(): void {
    navigator.clipboard.writeText(command).then(
      () => {
        setCopied(true);
      },
      () => {
        setCopied(false);
      },
    );
  }
  return (
    <li className="command">
      <code>{command}</code>
      <button type="button" className="button--secondary" onClick={copy}>
        {copied ? homeText.commandCopied : homeText.copyCommand}
      </button>
    </li>
  );
}

/** Mensaje de "faltan velas en la caché", con los comandos y "Volver a revisar". */
function MissingCandles({ onRecheck, disabled }: { onRecheck: () => void; disabled: boolean }): ReactElement {
  return (
    <section className="card card--problem" aria-labelledby="cache-title">
      <h2 id="cache-title">{homeText.cacheTitle}</h2>
      <p>{homeText.cacheBody}</p>
      <ul className="commands">
        {CACHE_COMMANDS.map((command) => (
          <CommandRow key={command} command={command} />
        ))}
      </ul>
      <button type="button" onClick={onRecheck} disabled={disabled}>
        {homeText.recheck}
      </button>
    </section>
  );
}

/** Pantalla de inicio. Recibe la API (real o falsa). */
export function HomeScreen({ api }: { api: PracticeApi }): ReactElement {
  const [openSession, setOpenSession] = useState<OpenSessionState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<Busy>('idle');
  const [problem, setProblem] = useState<Problem>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api.listSessions({ status: 'open', limit: 1 }, { signal: controller.signal }).then(
      (list) => {
        setOpenSession({ kind: 'ready', open: list.items[0] ?? null });
      },
      () => {
        if (!controller.signal.aborted) setOpenSession({ kind: 'error' });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, attempt]);

  function reload(): void {
    setProblem(null);
    setOpenSession({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }

  /** Crea la sesión (antes descarta `discardId`, si hay) y navega a ella con la vista recién creada. */
  async function start(discardId: string | null): Promise<void> {
    setBusy('creating');
    setProblem(null);
    setConfirming(false);
    try {
      if (discardId !== null) await api.discard(discardId);
      const view = await api.createSession();
      navigate(sessionPath(view.id), view);
    } catch (error) {
      setBusy('idle');
      if (isApiErrorCode(error, ERROR_CODES.noValidStart)) {
        setProblem('no_valid_start');
      } else if (isApiErrorCode(error, ERROR_CODES.openSessionExists)) {
        // Se abrió otra sesión por otro lado: se vuelve a pedir cuál es.
        reload();
      } else {
        setProblem('server');
      }
    }
  }

  async function discard(id: string): Promise<void> {
    setBusy('discarding');
    setProblem(null);
    try {
      await api.discard(id);
      setOpenSession({ kind: 'ready', open: null });
    } catch {
      setProblem('server');
    }
    setBusy('idle');
  }

  if (openSession.kind === 'error') {
    return (
      <section className="screen home">
        <h1>{homeText.title}</h1>
        <div className="card card--problem" role="alert">
          <p>{commonText.serverError}</p>
          <button type="button" onClick={reload}>
            {commonText.retry}
          </button>
        </div>
      </section>
    );
  }

  const open = openSession.kind === 'ready' ? openSession.open : null;
  const loading = openSession.kind === 'loading';
  const working = busy !== 'idle';

  return (
    <section className="screen home">
      <h1>{homeText.title}</h1>
      <p className="muted">{homeText.intro}</p>

      {loading && <Skeleton label={homeText.loading} />}

      {open !== null && (
        <section className="card" aria-labelledby="open-session-title">
          <h2 id="open-session-title">{homeText.openSessionTitle}</h2>
          <p>{openSessionSummary(open.seq, open.step)}</p>
          <div className="actions">
            <button
              type="button"
              disabled={working}
              onClick={() => {
                navigate(sessionPath(open.id));
              }}
            >
              {homeText.resume}
            </button>
            <button
              type="button"
              className="button--secondary"
              disabled={working}
              onClick={() => {
                void discard(open.id);
              }}
            >
              {busy === 'discarding' ? homeText.discarding : homeText.discard}
            </button>
          </div>
        </section>
      )}

      {problem === 'no_valid_start' && (
        <MissingCandles
          disabled={working}
          onRecheck={() => {
            void start(null);
          }}
        />
      )}

      {problem === 'server' && (
        <div className="card card--problem" role="alert">
          <p>{commonText.serverError}</p>
          <button type="button" onClick={reload}>
            {commonText.retry}
          </button>
        </div>
      )}

      {!loading && problem !== 'no_valid_start' && (
        <button
          type="button"
          className="button--primary"
          disabled={working}
          aria-busy={busy === 'creating'}
          onClick={() => {
            if (open === null) void start(null);
            else setConfirming(true);
          }}
        >
          {busy === 'creating' ? homeText.starting : homeText.start}
        </button>
      )}

      <ConfirmDialog
        titleId="replace-title"
        open={confirming}
        title={homeText.confirmTitle}
        body={homeText.confirmBody}
        acceptLabel={homeText.confirmAccept}
        cancelLabel={homeText.confirmCancel}
        onAccept={() => {
          if (open !== null) void start(open.id);
        }}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </section>
  );
}

// Barra de avisos sobre los gráficos: "No se pudo avanzar/terminar" con "Reintentar", y el fin de los datos con "Terminar sesión".
import type { ReactElement } from 'react';
import type { SessionNotice } from '../session/practice-session';
import { commonText, noticeText, practiceText } from '../text';

interface NoticeBarProps {
  readonly notice: SessionNotice | null;
  readonly atEnd: boolean;
  readonly onRetry: () => void;
  readonly onFinish: () => void;
}

/** Un aviso por vez: el error pesa más que el fin de los datos. No dibuja nada si no hay nada que avisar. */
export function NoticeBar({ notice, atEnd, onRetry, onFinish }: NoticeBarProps): ReactElement | null {
  if (notice !== null) {
    return (
      <div className="notice notice--error" role="alert">
        <span>{noticeText[notice]}</span>
        <button type="button" onClick={onRetry}>
          {commonText.retry}
        </button>
      </div>
    );
  }
  if (atEnd) {
    return (
      <div className="notice" role="status">
        <span>{practiceText.endOfData}</span>
        <button type="button" className="button--primary" onClick={onFinish}>
          {practiceText.finish}
        </button>
      </div>
    );
  }
  return null;
}

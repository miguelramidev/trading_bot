// Pie de página con la atribución de TradingView Lightweight Charts (decisión 4 del CEO): texto y enlace, sin logo dentro de los gráficos.
import type { ReactElement } from 'react';
import { TRADINGVIEW_URL, attributionText } from '../text';

/** Pie con "Gráficos: TradingView Lightweight Charts" y el enlace a tradingview.com. */
export function Attribution(): ReactElement {
  return (
    <footer className="app-footer">
      <p>
        {attributionText.prefix}{' '}
        <a href={TRADINGVIEW_URL} target="_blank" rel="noopener noreferrer">
          {attributionText.link}
        </a>
      </p>
    </footer>
  );
}

// Prueba el pie de atribución: texto, enlace a tradingview.com y atributos de seguridad del enlace externo.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Attribution } from './Attribution';

afterEach(cleanup);

describe('Attribution', () => {
  it('enlaza a TradingView en otra pestaña y sin pasar el origen', () => {
    render(<Attribution />);
    const link = screen.getByRole('link', { name: 'TradingView Lightweight Charts' });
    expect(link.getAttribute('href')).toBe('https://www.tradingview.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('es el pie de la página con el texto "Gráficos:"', () => {
    render(<Attribution />);
    expect(screen.getByRole('contentinfo').textContent).toBe('Gráficos: TradingView Lightweight Charts');
  });
});

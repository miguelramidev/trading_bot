// Prueba el esqueleto de carga (TB-46, parte 6): se anuncia como estado ("status") con el texto recibido y las barras grises no se leen.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';

afterEach(cleanup);

describe('Skeleton', () => {
  it('se anuncia con role="status" y el texto que recibe', () => {
    render(<Skeleton label="Cargando…" />);
    expect(screen.getByRole('status').textContent).toBe('Cargando…');
  });

  it('usa el texto que le pasan, no uno fijo', () => {
    render(<Skeleton label="Buscando sesiones" />);
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Buscando sesiones');
  });

  it('marca la zona como ocupada y oculta las barras decorativas al lector de pantalla', () => {
    const { container } = render(<Skeleton label="Cargando…" />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    const decorative = container.querySelectorAll('[aria-hidden="true"]');
    expect(decorative.length).toBeGreaterThan(0);
    for (const bar of decorative) expect(bar.textContent).toBe('');
  });
});

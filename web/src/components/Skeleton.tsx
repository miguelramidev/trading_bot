// Esqueleto de carga del panel de práctica (TB-46): una tarjeta con un título y una línea grises, estáticos, y el texto de carga
// solo para el lector de pantalla. Lo usan el inicio y el resumen.
import type { ReactElement } from 'react';

/** Tarjeta de carga. `label` es lo que anuncia el lector de pantalla ("Cargando…"). */
export function Skeleton({ label }: { readonly label: string }): ReactElement {
  return (
    <div className="card" aria-busy="true">
      <div className="skeleton skeleton--title" aria-hidden="true" />
      <div className="skeleton" aria-hidden="true" />
      <p className="visually-hidden" role="status">
        {label}
      </p>
    </div>
  );
}

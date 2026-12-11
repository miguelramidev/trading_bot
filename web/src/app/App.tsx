// Raíz del cliente del panel de práctica (TB-46): elige la pantalla según la ruta y pone el pie con la atribución.
import type { ReactElement } from 'react';
import type { PracticeApi } from '../api/practice-api';
import { Attribution } from '../components/Attribution';
import { HomeScreen } from '../screens/HomeScreen';
import { PracticeScreen } from '../screens/PracticeScreen';
import { SummaryScreen } from '../screens/SummaryScreen';
import { commonText } from '../text';
import { HOME_PATH, navigate, useRoute, type Route } from './router';

function Placeholder({ message }: { message: string }): ReactElement {
  return (
    <section className="screen">
      <p>{message}</p>
      <button type="button" onClick={() => { navigate(HOME_PATH); }}>
        {commonText.backHome}
      </button>
    </section>
  );
}

function Screen({ route, api }: { route: Route; api: PracticeApi }): ReactElement {
  switch (route.name) {
    case 'home':
      return <HomeScreen api={api} />;
    case 'session':
      return <PracticeScreen key={route.id} api={api} id={route.id} />;
    case 'summary':
      return <SummaryScreen key={route.id} api={api} id={route.id} />;
    case 'not_found':
      return <Placeholder message={commonText.sessionNotFound} />;
  }
}

/** La aplicación: recibe la API (real o falsa) y muestra la pantalla de la ruta actual. */
export function App({ api }: { api: PracticeApi }): ReactElement {
  const route = useRoute();
  return (
    <div className="app">
      <main className="app__main">
        <Screen route={route} api={api} />
      </main>
      <Attribution />
    </div>
  );
}

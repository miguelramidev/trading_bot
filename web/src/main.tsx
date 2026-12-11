// Punto de entrada del cliente del panel de práctica (TB-46): elige la API y monta <App/>.
// La API real es `createHttpApi()`. Con `VITE_FAKE_API=1` (por ejemplo `VITE_FAKE_API=1 pnpm web:dev`) se usa la API falsa en memoria,
// para trabajar sin el servidor; Vite reemplaza el flag al armar el build, así que la API falsa no entra en `web/dist`.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHttpApi, type PracticeApi } from './api/practice-api';
import { App } from './app/App';
import './styles/tokens.css';
import './styles/app.css';

async function chooseApi(): Promise<PracticeApi> {
  if (import.meta.env.VITE_FAKE_API === '1') {
    const { createFakeApi } = await import('./api/fake-api');
    return createFakeApi();
  }
  return createHttpApi();
}

const container = document.getElementById('root');
if (container === null) throw new Error('Falta el elemento #root en index.html');
const root = createRoot(container);

void chooseApi().then((api) => {
  root.render(
    <StrictMode>
      <App api={api} />
    </StrictMode>,
  );
});

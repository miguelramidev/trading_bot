// Configuración de Vite del cliente web del panel de práctica (TB-46): raíz en web/, build en web/dist y proxy de /api al servidor local.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Dirección del servidor del panel (`pnpm practice`); es solo local. */
const PRACTICE_SERVER = 'http://127.0.0.1:4646';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: PRACTICE_SERVER,
        // El servidor rechaza un Host o un Origin que no sean los suyos (421 y 403): se reescriben.
        changeOrigin: true,
        headers: { Origin: PRACTICE_SERVER },
      },
    },
  },
});

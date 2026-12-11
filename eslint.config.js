// Configuración de ESLint (flat config) con typescript-eslint y reglas con tipos.
import eslint from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Importaciones prohibidas en el cliente web: Node y todo src/ salvo el contrato compartido.
const webImportPatterns = [
  { group: ['node:*'], message: 'El cliente corre en el navegador: no importa módulos de Node.' },
  {
    regex: '(^|/)src/(?!practice/contract(\\.js)?$)',
    message: 'El cliente solo importa el contrato compartido (src/practice/contract).',
  },
];
const lightweightChartsPattern = { group: ['lightweight-charts'], message: 'Solo web/src/chart/ importa lightweight-charts.' };

export default tseslint.config(
  {
    ignores: ['node_modules/', 'dist/', 'coverage/', 'src/db/migrations/', '.office/', '.claude/', '.qa/', 'web/dist/'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      eqeqeq: 'error',
    },
  },
  // El SDK de Binance y `ws` solo se importan dentro de src/exchange/ (el resto usa ExchangeAdapter).
  {
    files: ['src/**/*.ts'],
    ignores: ['src/exchange/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@binance/*', 'ws'],
              message: 'Solo src/exchange/ importa el SDK de Binance y ws; el resto usa ExchangeAdapter.',
            },
          ],
        },
      ],
    },
  },
  // El panel de práctica solo lee la caché local: no importa el adaptador de Binance (regla 1). `exchange/types.js` trae tipos y la constante `INTERVAL_MS`.
  {
    files: ['src/practice/**/*.ts', 'src/commands/practice.ts', 'src/commands/practice-args.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@binance/*', 'ws'],
              message: 'Solo src/exchange/ importa el SDK de Binance y ws; el resto usa ExchangeAdapter.',
            },
            {
              group: ['**/exchange/*', '!**/exchange/types.js'],
              message: 'El panel de práctica no usa el adaptador de Binance (regla 1); solo puede importar tipos de exchange/types.js.',
            },
          ],
        },
      ],
    },
  },
  // Cliente web del panel de práctica (TB-46): reglas de hooks; sin Node, sin código de src/ (salvo el contrato compartido) y Lightweight Charts solo en web/src/chart/.
  {
    files: ['web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...webImportPatterns, lightweightChartsPattern] }],
    },
  },
  {
    files: ['web/src/chart/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: webImportPatterns }],
    },
  },
  // El cliente no maneja fechas reales: solo format/reveal.ts puede usar Date.
  {
    files: ['web/src/**/*.{ts,tsx}'],
    ignores: ['web/src/format/reveal.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'El cliente no maneja fechas reales: el tiempo de sesión se formatea en format/session-time.ts.' },
      ],
    },
  },
  // Los .js de configuración no están en el proyecto de TypeScript: sin reglas con tipos.
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
);

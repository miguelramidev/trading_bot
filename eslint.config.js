// Configuración de ESLint (flat config) con typescript-eslint y reglas con tipos.
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['node_modules/', 'dist/', 'coverage/', 'src/db/migrations/', '.office/', '.claude/', '.qa/'],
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
  // Los .js de configuración no están en el proyecto de TypeScript: sin reglas con tipos.
  { files: ['**/*.js'], extends: [tseslint.configs.disableTypeChecked] },
);

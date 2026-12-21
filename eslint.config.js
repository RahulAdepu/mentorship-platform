// ESLint flat config. Formatting is left to Prettier (eslint-config-prettier is applied last).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'dist-e2e/',
      'coverage/',
      'node_modules/',
      '.wrangler/',
      '.vercel/',
      'test-results/',
      'playwright-report/',
      'migrations/', // D1 SQL migrations, applied by wrangler
      '**/*.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // Allow intentionally unused args/vars when prefixed with an underscore.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Frontend (browser + React)
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    // Tests, e2e, scripts and the Workers API run in Node-like runtimes.
    files: [
      'tests/**/*.{ts,tsx}',
      'e2e/**/*.ts',
      'api/src/**/*.ts',
      'scripts/**/*.ts',
      '*.config.{js,ts}',
      'vitest.workspace.ts',
    ],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['api/src/**/*.ts', 'shared/**/*.ts'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
  prettier,
);

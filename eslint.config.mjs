import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Configuration ESLint du monorepo (HRP-004, HRP-006).
 *
 * Deux règles portent une décision produit :
 *  • `@typescript-eslint/no-explicit-any` et `no-unused-vars` — TypeScript strict ;
 *  • `react/jsx-no-literals` — aucune chaîne affichée en dur dans le JSX, pour
 *    que l'ajout de l'arabe en R3 ne demande pas de reprendre quarante écrans.
 */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      '**/src/generated/**',
      '**/prisma/migrations/**',
      'index.html',
      'hr_platform_documentation_guide.html',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.es2023 },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'smart'],
      // L'arithmétique décimale exacte des soldes, scores et primes (CLAUDE.md)
      // n'est pas exprimable en lint : interdire `Math.round` globalement ne
      // ferait que signaler des arrondis d'affichage légitimes. La règle est
      // tenue par la revue de code et par les tests de `HRP-058` et `HRP-083`.
    },
  },

  // --- Application web : React, JSX, et interdiction des littéraux affichés ---
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: 'detect' } },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react/jsx-key': 'error',
      'react/no-danger': 'error',
      // HRP-006, CA-1 : une chaîne affichée en dur dans le JSX est une erreur.
      'react/jsx-no-literals': [
        'error',
        {
          noStrings: true,
          allowedStrings: ['*', '—', '·', '/', ':', '(', ')'],
          ignoreProps: true,
          noAttributeStrings: false,
        },
      ],
    },
  },

  // Les tests écrivent des textes attendus en clair : c'est leur rôle.
  {
    files: ['**/*.{test,spec}.{ts,tsx}', '**/src/test/**', '**/test/**'],
    rules: {
      'react/jsx-no-literals': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'no-console': 'off',
    },
  },

  // La page de démonstration affiche volontairement des données factices.
  {
    files: ['apps/web/src/components/demo/**'],
    rules: { 'react/jsx-no-literals': 'off' },
  },

  // Scripts d'outillage : JavaScript simple, console assumée.
  {
    files: ['scripts/**/*.mjs', 'apps/*/scripts/**/*.mjs', '*.config.{js,mjs,ts}'],
    rules: { 'no-console': 'off', '@typescript-eslint/no-explicit-any': 'off' },
  },

  // API NestJS : les décorateurs imposent des classes sans membres apparents.
  {
    files: ['apps/api/**/*.ts'],
    rules: {
      '@typescript-eslint/no-extraneous-class': 'off',
      'no-console': 'off',
      // `consistent-type-imports` transformerait les dépendances injectées en
      // imports de type, que `emitDecoratorMetadata` efface à la compilation :
      // l'injection échouerait à l'exécution. Règle désactivée côté API.
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },

  prettier,
);

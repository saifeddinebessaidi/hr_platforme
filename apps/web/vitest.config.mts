import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const racine = import.meta.dirname;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolve(racine, './src'),
      '@hrp/shared': resolve(racine, '../../packages/shared/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    /*
     * Le défaut de 5 s suffit à un test isolé et pas à `pnpm verify`, qui
     * fait tourner la suite web pendant que l'API occupe le processeur. Les
     * tests concernés attendent un `userEvent` suivi d'un aller-retour
     * simulé — quelques millisecondes de travail, une seconde d'attente
     * d'ordonnancement sous charge. Un seuil large ne masque rien : un test
     * qui ne se termine pas échoue toujours, simplement plus tard.
     */
    testTimeout: 20_000,
    hookTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.{test,spec}.{ts,tsx}', 'src/app/**/layout.tsx'],
      /*
       * Seuils laissés à zéro **à dessein** (`HRP-100`, `CA-1`).
       *
       * `NFR-MNT-01` porte sur la logique métier — congés, scoring,
       * permissions, reporting —, et cette logique vit dans `@hrp/shared` et
       * dans l'API, où les seuils sont bloquants. Les tester à 70 % ici
       * reviendrait à mesurer des composants d'affichage, c'est-à-dire à
       * obtenir un chiffre qu'on relève en ajoutant des rendus plutôt qu'en
       * couvrant une règle.
       *
       * Ce qui tient la qualité de cette couche est ailleurs et est déjà
       * bloquant : les fonctions pures partagées avec le serveur (`HRP-082`,
       * `HRP-094`), les invariants d'accessibilité écrits à la main
       * (`HRP-074`) et les filets qui se vérifient eux-mêmes (`HRP-085`,
       * `HRP-090`).
       */
      thresholds: { lines: 0, functions: 0, branches: 0, statements: 0 },
    },
  },
});

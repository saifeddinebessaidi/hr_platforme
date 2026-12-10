import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.{test,spec}.ts', 'src/index.ts'],
      /*
       * Seuils relevés par `HRP-100` (`CA-1`, `CA-4`), après avoir été
       * déclarés non bloquants au sprint 0 (`HRP-004`).
       *
       * `NFR-MNT-01` porte sur la **logique métier** : les quatre domaines
       * que le ticket nomme — congés, performance, permissions, reporting —
       * ont leur propre seuil, en plus du plancher global. Un seuil unique
       * aurait laissé un domaine tomber à 40 % sans que rien ne bouge, du
       * moment qu'un autre compensait ; c'est précisément ce que « 70 % par
       * domaine » refuse.
       *
       * Le seuil porte sur les **branches** et non sur les lignes : une
       * ligne exécutée ne dit pas que ses deux issues l'ont été, et c'est
       * dans l'issue non prise que vit le bug qu'on cherche.
       */
      thresholds: {
        branches: 70,
        'src/conges/**': { branches: 70 },
        'src/performance/**': { branches: 70 },
        'src/auth/**': { branches: 70 },
        'src/rapports/**': { branches: 70 },
      },
    },
  },
});

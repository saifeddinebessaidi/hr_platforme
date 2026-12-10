import { render as rtlRender, type RenderOptions, type RenderResult } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import messages from '../../messages/fr.json';
import { attendreAucuneViolation } from './accessibilite';
import { DEFAULT_LOCALE, FALLBACK_TIME_ZONE } from '@/i18n/config';

/**
 * Rendu de test avec les vrais messages français.
 *
 * Utiliser les messages réels — et non un jeu factice — fait échouer le test
 * dès qu'une clé est supprimée ou renommée.
 *
 * **Chaque rendu est aussi passé au filet d'accessibilité** (`HRP-101`,
 * `CA-7`). `axe-core` n'étant pas installable hors ligne — `HRP-054` et
 * `HRP-074` l'avaient déjà constaté —, les règles qu'il aurait appliquées
 * sont écrites à la main dans `accessibilite.ts` ; ce qui change ici est
 * **où elles s'appliquent**.
 *
 * `CA-7` demande « l'ensemble des écrans de R1 ». Une liste d'écrans tenue à
 * la main n'aurait couvert que ceux qu'on y aurait inscrits, et aurait
 * vieilli au premier écran ajouté. Le branchement sur `render` prend le
 * problème par l'autre bout : **tout composant qui a un test est vérifié**,
 * et un écran livré sans test est un manque qui se voit ailleurs (la
 * couverture, `HRP-100`). Mesuré avant d'être rendu bloquant : les 521 tests
 * du web ne produisaient aucune violation.
 *
 * Limite assumée : le contrôle porte sur le rendu **initial**. Un défaut
 * n'apparaissant qu'après une interaction lui échappe — `mon-espace.a11y`
 * et `arbre-organigramme` couvrent ces cas-là à la main.
 */
export function render(ui: React.ReactElement, options?: RenderOptions): RenderResult {
  const resultat = rtlRender(ui, {
    wrapper: ({ children }) => (
      <NextIntlClientProvider
        locale={DEFAULT_LOCALE}
        messages={messages}
        timeZone={FALLBACK_TIME_ZONE}
      >
        {children}
      </NextIntlClientProvider>
    ),
    ...options,
  });

  attendreAucuneViolation(resultat.container, 'rendu de test');
  return resultat;
}

export { messages };
export * from '@testing-library/react';

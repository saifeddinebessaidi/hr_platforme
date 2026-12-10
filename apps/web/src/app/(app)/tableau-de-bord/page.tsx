import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { CarteReprise } from '@/components/assistant/carte-reprise';
import { EnteteTableauDeBord } from '@/components/tableau-de-bord/entete';
import { GrilleCartes } from '@/components/tableau-de-bord/grille-cartes';
import { VueEnsemble } from '@/components/tableau-de-bord/vue-ensemble';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tableauDeBord');
  return { title: t('entreprise') };
}

/**
 * Écran `PLT-DSH-001` — tableau de bord (HRP-031).
 *
 * Le contenu dépend des permissions, pas du rôle : un rôle personnalisé
 * (`HRP-098`) obtient donc les bonnes cartes sans que cet écran le sache.
 * La vue d'ensemble n'apparaît qu'à qui lit les rapports (`HRP-095`), et
 * la mise en route se réduit à une barre de progression (`HRP-048`, `CA-5`).
 */
export default function TableauDeBordPage(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <EnteteTableauDeBord />

      {/* `CA-5` — elle reste tant que la mise en route n'est pas achevée. */}
      <CarteReprise />

      <VueEnsemble />

      <GrilleCartes />
    </div>
  );
}

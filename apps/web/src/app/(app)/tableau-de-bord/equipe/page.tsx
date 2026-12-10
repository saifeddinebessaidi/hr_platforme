import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { EnteteTableauDeBord } from '@/components/tableau-de-bord/entete';
import { GrilleCartes } from '@/components/tableau-de-bord/grille-cartes';
import { VueEnsemble } from '@/components/tableau-de-bord/vue-ensemble';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tableauDeBord');
  return { title: t('equipe') };
}

/**
 * Tableau de bord du manager — sa destination après connexion
 * (`PLT-DSH-001`, `HRP-031`, `destinationForRoles`).
 *
 * **Le même cadre que celui de l'entreprise, et non un second écran.** Le
 * contenu dépend des permissions, pas du rôle : la vue d'ensemble emprunte la
 * porte d'équipe des rapports (`HRP-095`), et les cartes — congés à valider,
 * évaluations à rendre — sont celles que les permissions d'un manager
 * ouvrent. Un écran propre au rôle aurait été la table « rôle → contenu »
 * que `HRP-031` refuse : un rôle personnalisé (`HRP-098`) n'y aurait rien
 * trouvé. Seul le titre diffère.
 *
 * La carte de mise en route n'y figure pas : elle s'adresse à qui configure
 * l'entreprise, et sa permission (`HRP-048`) n'est pas celle d'un manager.
 */
export default function TableauDeBordEquipePage(): React.JSX.Element {
  return (
    <div className="space-y-6">
      <EnteteTableauDeBord titre="equipe" />

      <VueEnsemble />

      <GrilleCartes />
    </div>
  );
}

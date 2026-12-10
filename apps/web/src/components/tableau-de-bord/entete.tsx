'use client';

import { PERMISSIONS } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { useContexteUtilisateur, usePermissions } from '@/components/layout/contexte-utilisateur';

const DATE_LONGUE = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/**
 * En-tête du tableau de bord : le nom de l'entreprise et le jour.
 *
 * La date est celle du **poste** et ne sert qu'à l'affichage : les
 * indicateurs d'instant portent le jour du serveur (`HRP-096`).
 */
export function EnteteTableauDeBord({
  titre = 'entreprise',
}: {
  /** Le titre seul change : le contenu, lui, suit les permissions. */
  titre?: 'entreprise' | 'equipe';
} = {}): React.JSX.Element {
  const t = useTranslations('tableauDeBord');
  const { contexte } = useContexteUtilisateur();
  const droits = usePermissions();
  const date = DATE_LONGUE.format(new Date());

  const analytique =
    droits.has(PERMISSIONS.RAPPORTS_RH_CONSULTER) ||
    droits.has(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER);

  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="space-y-1">
        {contexte?.entreprise ? (
          <p className="text-primary text-xs font-semibold tracking-wider uppercase">
            {contexte.entreprise.nom}
          </p>
        ) : null}
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t(titre)}</h1>
        {/* Le serveur et le navigateur peuvent ne pas être dans le même
            fuseau : l'écart d'un jour autour de minuit n'est pas une erreur. */}
        <p className="text-muted-foreground text-sm" suppressHydrationWarning>
          {t(analytique ? 'description' : 'descriptionSimple', { date })}
        </p>
      </div>
    </header>
  );
}

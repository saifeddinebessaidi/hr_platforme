'use client';

import type { AnalyseSurMonDocument, CompetencesDuDossier } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { formatDateTime } from '@/lib/format';
import { ListeCompetences } from './competences-employe';

/**
 * `CA-4` — **la personne sait qu'on a analysé ses documents**, lequel, quand
 * et ce qui en est sorti. Elle n'y lit ni le texte transmis ni les
 * propositions rejetées une à une : un compte suffit à dire ce qui a été
 * retenu, et le détail est l'instrument de qui décide.
 */
export function MesCompetences(): React.JSX.Element {
  const t = useTranslations('competences');
  const competences = useRessource<CompetencesDuDossier>('/moi/competences', 0);
  const analyses = useRessource<AnalyseSurMonDocument[]>('/moi/competences/analyses', 0);

  return (
    <div className="space-y-8">
      <section aria-labelledby="mes-competences-titre" className="space-y-3">
        <h2 id="mes-competences-titre" className="text-lg font-semibold">
          {t('titre')}
        </h2>
        {competences.erreur ? (
          <p role="alert" className="text-destructive text-sm">
            {t('erreurChargement')}
          </p>
        ) : competences.valeur ? (
          <ListeCompetences competences={competences.valeur.competences} />
        ) : null}
      </section>

      <section aria-labelledby="mes-analyses-titre" className="space-y-3">
        <h2 id="mes-analyses-titre" className="text-lg font-semibold">
          {t('analyses.titre')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('analyses.aide')}</p>
        {analyses.erreur ? (
          <p role="alert" className="text-destructive text-sm">
            {t('erreurChargement')}
          </p>
        ) : analyses.valeur && analyses.valeur.length === 0 ? (
          <p className="text-sm">{t('analyses.aucune')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(analyses.valeur ?? []).map((analyse) => (
              <li
                key={analyse.id}
                className="border-border-soft bg-card shadow-card rounded-xl border p-4"
              >
                <p className="font-medium">{analyse.documentTitre}</p>
                <p className="text-muted-foreground text-xs">
                  {t('analyses.realiseeLe', { date: formatDateTime(analyse.realiseeLe) })}
                </p>
                <p>
                  {analyse.statut === 'ECHEC'
                    ? t('analyses.echec')
                    : t('analyses.bilan', {
                        validees: analyse.propositionsValidees,
                        rejetees: analyse.propositionsRejetees,
                      })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

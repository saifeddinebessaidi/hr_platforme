'use client';

import type { CopieAValider } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { scoreLisible } from './calibration-commun';

/**
 * La copie que le N+2 relit — `HRP-135`, `CA-1`.
 *
 * Lecture seule : la décision se prend dans la file, d'où l'on arrive. La
 * grille se relit **dans les contributions du moteur** (`HRP-083`), et un
 * score ajusté en calibration dit son calcul d'origine (`CA-5`).
 */
export function CopieAValiderEcran({ evaluationId }: { evaluationId: string }): React.JSX.Element {
  const t = useTranslations('validationsEvaluation');
  const copie = useRessource<CopieAValider>(`/performance/validations/${evaluationId}`, 0);

  if (copie.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('chargementEchoue')}
      </p>
    );
  }
  if (copie.chargement || copie.valeur === undefined) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t('chargement')}
      </p>
    );
  }

  const { attendue, score, pointsForts, axesAmelioration } = copie.valeur;
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link href="/performance/validations" className="text-sm underline">
          {t('copie.retour')}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{attendue.evalue.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {t('copie.contexte', {
            campagne: attendue.campagne.nom,
            evaluateur: attendue.evaluateur?.nom ?? t('ligne.sansEvaluateur'),
          })}
        </p>
        <p className="text-sm">
          {t('ligne.score', {
            score: scoreLisible(score.scoreCentiemes),
            max: String(attendue.echelle.max),
          })}
        </p>
        {score.calibration ? (
          <p className="text-sm">
            {t('copie.calibre', { calcule: scoreLisible(score.calibration.calculeCentiemes) })}
          </p>
        ) : null}
      </div>

      <table className="w-full text-sm">
        <caption className="sr-only">{t('copie.grille')}</caption>
        <thead>
          <tr className="text-left">
            <th scope="col">{t('copie.critere')}</th>
            <th scope="col">{t('copie.ponderation')}</th>
            <th scope="col">{t('copie.note')}</th>
          </tr>
        </thead>
        <tbody>
          {score.contributions.map((ligne) => (
            <tr key={ligne.critereId} className="border-t">
              <th scope="row" className="py-1 text-left font-normal">
                {ligne.libelle}
              </th>
              <td>{scoreLisible(ligne.ponderationEffectiveCentiemes)}</td>
              <td>{scoreLisible(ligne.noteCentiemes)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <section aria-labelledby="copie-forts" className="space-y-1">
        <h2 id="copie-forts" className="text-base font-semibold">
          {t('copie.pointsForts')}
        </h2>
        <p className="text-sm whitespace-pre-wrap">{pointsForts ?? t('copie.vide')}</p>
      </section>
      <section aria-labelledby="copie-axes" className="space-y-1">
        <h2 id="copie-axes" className="text-base font-semibold">
          {t('copie.axes')}
        </h2>
        <p className="text-sm whitespace-pre-wrap">{axesAmelioration ?? t('copie.vide')}</p>
      </section>
    </div>
  );
}

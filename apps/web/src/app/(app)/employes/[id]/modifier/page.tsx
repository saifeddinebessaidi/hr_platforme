import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { FormulaireEmploye } from '@/components/employes/formulaire-employe';
import { CompetencesProposees } from '@/components/postes/competences-proposees';

/**
 * Écran `EMP-PRO-002` — modification d'un dossier (HRP-039).
 *
 * La **fiche de consultation** est un autre écran (`HRP-040`) : celui-ci est
 * le formulaire, et lui seul. Les séparer évite l'écran à double visage qui
 * bascule en édition sur un clic et laisse une saisie en cours derrière une
 * navigation.
 *
 * `?demandePosteId=` y mène depuis un recrutement (`HRP-115`, `CA-5`) : les
 * compétences du poste sont alors **proposées** sous le formulaire, à
 * confirmer une par une. Dans l'URL et non dans un état de navigation, pour
 * que la page se recharge et revienne sans perdre d'où elle vient
 * (`HRP-041`, `HRP-052`).
 */
export default async function ModifierEmployePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('employes');
  const { id } = await params;
  const brut = (await searchParams)['demandePosteId'];
  const demandePosteId = typeof brut === 'string' && brut.length > 0 ? brut : undefined;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titreModification')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitreModification')}</p>
      </header>

      <FormulaireEmploye employeId={id} />

      {demandePosteId ? (
        <CompetencesProposees employeId={id} demandePosteId={demandePosteId} />
      ) : null}
    </div>
  );
}

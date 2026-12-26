import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MesCompetences } from '@/components/competences/mes-competences';

/**
 * Mes compétences (`HRP-105`, `HRP-130`, `CA-4`).
 *
 * Sous `/moi/` : le dossier vient de la session (`HRP-068`). La personne y lit
 * ses compétences et **les analyses faites sur ses documents** — c'est là que
 * mène la notification qui l'en informe.
 */
export default async function MesCompetencesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('competences');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('mesTitre')}</h1>
      </header>
      <MesCompetences />
    </div>
  );
}

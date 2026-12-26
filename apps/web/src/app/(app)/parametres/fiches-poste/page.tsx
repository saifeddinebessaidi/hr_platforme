import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { CatalogueFichesPoste } from '@/components/postes/catalogue-fiches-poste';

/**
 * Écran `POS-TPL-001` — modèles de fiches de poste (`HRP-109`, `EXI-POS-02`).
 *
 * Rangé dans les paramètres et non sous `/postes` : un modèle se configure,
 * il ne se consulte pas au fil de l'eau — même place que les grilles
 * d'évaluation (`PERF-TPL-001`), la politique de congés (`CFG-LEA-001`) et
 * les circuits de validation. Une demande de poste, elle, se dépose et se
 * suit : c'est du courant, et son écran vivra ailleurs (`HRP-107`).
 */
export default async function FichesPostePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('fichesPoste');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <CatalogueFichesPoste />
    </div>
  );
}

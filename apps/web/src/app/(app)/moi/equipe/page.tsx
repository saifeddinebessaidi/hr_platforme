import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MonEquipeEcran } from '@/components/moi/mon-equipe';

/**
 * Écran `EMP-ESP-003` — « mon équipe » (HRP-071, `EXI-ESP-03`).
 *
 * Atteint depuis la carte équipe de Mon espace. Ce n'est pas l'organigramme
 * (`HRP-049`, `HRP-050`), qui montre l'entreprise : celui-ci montre les
 * quelques personnes qu'on côtoie, avec de quoi les joindre.
 */
export default async function MonEquipePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('monEquipe');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <MonEquipeEcran />
    </div>
  );
}

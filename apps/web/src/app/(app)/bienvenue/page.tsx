import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { Assistant } from '@/components/assistant/assistant';

/**
 * Écran `PLT-SET-001` — mise en route de l'entreprise (HRP-048).
 *
 * Page serveur minimale : le titre, et l'assistant. Les droits ne sont pas
 * vérifiés ici — masquer n'est jamais protéger (`HRP-031`) : l'API refuse tout
 * à qui n'a pas `administration.entreprise.configurer`, et l'écran le dit.
 */
export default async function BienvenuePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('assistant');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <Assistant />
    </div>
  );
}

import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ParametresConges } from '@/components/conges/parametres-conges';

/**
 * Écran `CFG-LEA-001` — paramètres des congés (HRP-057).
 *
 * Page serveur minimale : elle pose le titre et monte le composant client.
 * Les droits ne sont pas vérifiés ici — **masquer n'est jamais protéger**
 * (`HRP-031`) : l'entrée de menu est filtrée par les permissions, et quiconque
 * tape l'URL sans la permission reçoit un 403 de l'API, qui est la seule
 * chose qui compte.
 */
export default async function ParametresCongesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('conges.parametres');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <ParametresConges />
    </div>
  );
}

import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { PolitiqueMobilite } from '@/components/postes/politique-mobilite';

/**
 * Écran `CFG-POS-001` — politique « interne d'abord » (`HRP-113`,
 * `EXI-POS-08`).
 *
 * Rangé dans les paramètres, comme les fiches de poste (`HRP-109`), la
 * politique de congés et les circuits : une politique se configure, elle ne
 * se consulte pas au fil de l'eau. Le pilotage des postes, lui, vit sous
 * `/postes` (`HRP-108`).
 */
export default async function MobiliteInternePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('politiqueMobilite');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <PolitiqueMobilite />
    </div>
  );
}

import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { JournalAudit } from '@/components/audit/journal-audit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('journalAudit');
  return { title: t('titre') };
}

/**
 * Écran `CFG-AUD-001` — journal d'audit (HRP-027).
 *
 * Aucun filtrage de rôle ici : l'API refuse l'appel à qui ne détient pas
 * `securite.journal.consulter` (HRP-017), et l'écran affiche alors l'erreur.
 * Masquer l'entrée de menu est le travail de `HRP-031` ; ce n'est pas une
 * protection, seulement une politesse.
 */
export default async function JournalAuditPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('journalAudit');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      <JournalAudit />
    </div>
  );
}

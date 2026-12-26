import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { DocumentsEmploye } from '@/components/employes/documents';

/**
 * Écran `EMP-DOC-001`, côté employé — « mes documents » (HRP-045, CA-1).
 *
 * Une page à part de la fiche : l'employé n'a pas accès à son propre dossier
 * RH, il a accès à **ses documents**. L'endpoint `/moi/documents` résout son
 * dossier depuis sa session — lui faire découvrir son identifiant d'employé
 * serait un détour, et une occasion d'essayer celui du voisin.
 */
export default async function MesDocumentsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('documents');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titreMien')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitreMien')}</p>
      </header>

      <DocumentsEmploye chemin="/moi/documents" />
    </div>
  );
}

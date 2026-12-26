import { Construction } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type * as React from 'react';

export interface EcranAVenirProps {
  /** Titre de l'écran, déjà traduit. */
  titre: string;
  /** Identifiant d'écran de la documentation produit (`EMP-ESP-001`). */
  ecran: string;
  /** Ticket qui le livrera (`HRP-068`). */
  ticket: string;
}

/**
 * Écran annoncé mais pas encore construit.
 *
 * Il existe pour une raison précise : la connexion redirige **dès maintenant**
 * selon le rôle (HRP-013, CA-1), et une destination qui renverrait 404 rendrait
 * ce critère invérifiable. Chaque occurrence nomme le ticket qui la remplacera,
 * de sorte qu'aucune ne puisse être oubliée en place.
 */
export async function EcranAVenir({
  titre,
  ecran,
  ticket,
}: EcranAVenirProps): Promise<React.JSX.Element> {
  const t = await getTranslations('aVenir');

  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{titre}</h1>

      <div className="border-border bg-muted/40 text-muted-foreground flex gap-3 rounded-md border px-4 py-3 text-sm">
        <Construction aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p>{t('description')}</p>
          <p className="font-mono text-xs">{t('reference', { ecran, ticket })}</p>
        </div>
      </div>
    </div>
  );
}

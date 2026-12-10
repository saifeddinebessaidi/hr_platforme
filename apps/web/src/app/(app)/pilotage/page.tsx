import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { ActionsDuJourEcran } from '@/components/pilotage/actions-du-jour';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pilotageActions');
  return { title: t('titre') };
}

/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * Page serveur minimale : les droits ne sont pas vérifiés ici, masquer n'est
 * jamais protéger (`HRP-031`) — l'API répond 403 à qui n'a pas l'écran.
 */
export default function PilotagePage(): React.JSX.Element {
  return <ActionsDuJourEcran />;
}

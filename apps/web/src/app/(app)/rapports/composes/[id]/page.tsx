import type * as React from 'react';
import { RapportEnregistre } from '@/components/rapports/generateur/generateur';

/**
 * Un rapport enregistré (`HRP-132`, `CA-3`, `CA-8`) : la **définition** est
 * lue, les chiffres sont **recalculés** sous les droits du lecteur.
 */
export default async function RapportComposePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <RapportEnregistre id={id} />;
}

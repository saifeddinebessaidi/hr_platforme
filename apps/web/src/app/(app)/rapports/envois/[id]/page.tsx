import type * as React from 'react';
import { OuvertureEnvoi } from '@/components/rapports/ouverture-envoi';

/**
 * Le lien d'un courriel de rapport planifié (`HRP-129`, `CA-8`).
 *
 * Sans session, `proxy.ts` conduit à la connexion et ramène ici ; avec, la
 * page résout la période et conduit au détail de l'indicateur, **recalculé
 * sous les droits du lecteur**.
 */
export default async function OuvertureEnvoiPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <OuvertureEnvoi id={id} />;
}

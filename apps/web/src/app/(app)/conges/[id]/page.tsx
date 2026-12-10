import type * as React from 'react';
import { DetailDemande } from '@/components/conges/detail-demande';

/**
 * `LEA-REQ-002` — détail et validation d'une demande (HRP-062).
 *
 * Atteignable depuis « Mes demandes », depuis la file du valideur et depuis
 * la notification, qui porte l'identifiant de la demande.
 */
export default async function PageDetailDemande({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <DetailDemande id={id} />;
}

import type * as React from 'react';
import { PosteOuvert } from '@/components/postes/postes-ouverts';

/**
 * Le détail d'un poste ouvert (`HRP-112`).
 *
 * C'est aussi la page vers laquelle mène l'invitation de `HRP-111` : une
 * notification qui conduirait vers une page absente serait une porte qui ne
 * s'ouvre pas (`HRP-031`, `HRP-096`).
 */
export default async function MonPostePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <PosteOuvert posteId={id} />;
}

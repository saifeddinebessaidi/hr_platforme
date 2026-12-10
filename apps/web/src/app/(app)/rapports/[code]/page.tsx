import { codeIndicateurSchema } from '@hrp/shared';
import { notFound } from 'next/navigation';
import type * as React from 'react';
import { Suspense } from 'react';
import { DetailIndicateur } from '@/components/rapports/detail-indicateur';

/**
 * Détail d'un indicateur — écran `REP-DET-001` (`HRP-097`).
 *
 * Le code est **validé ici** : un segment inconnu n'est pas un écran vide
 * mais un 404, et laisser passer n'importe quelle chaîne aurait fait monter
 * l'écran pour le voir échouer à l'appel suivant.
 */
export default async function DetailIndicateurPage({
  params,
}: {
  params: Promise<{ code: string }>;
}): Promise<React.JSX.Element> {
  const { code } = await params;
  const connu = codeIndicateurSchema.safeParse(code);
  if (!connu.success) notFound();

  return (
    <Suspense>
      <DetailIndicateur code={connu.data} />
    </Suspense>
  );
}

import type * as React from 'react';
import { CopieAValiderEcran } from '@/components/performance/copie-a-valider';

/** La copie que le N+2 relit — `HRP-135`, `CA-1`. */
export default async function PageCopieAValider({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <CopieAValiderEcran evaluationId={id} />;
}

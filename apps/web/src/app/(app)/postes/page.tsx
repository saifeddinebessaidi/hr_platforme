import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { ListePostes } from '@/components/postes/liste-postes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('postes');
  return { title: t('titre') };
}

/** `POS-LST-001` — suivi de tous les postes et de leur état (`HRP-108`). */
export default async function PostesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('postes');

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      {/* `ListePostes` lit l'URL (`useSearchParams`) : sans `Suspense`, le prérendu échoue. */}
      <Suspense>
        <ListePostes />
      </Suspense>
    </main>
  );
}

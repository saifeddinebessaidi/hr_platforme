import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { Correspondance } from '@/components/postes/correspondance';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('correspondance');
  return { title: t('titre') };
}

/** `POS-MAT-001` — correspondance de talents internes (`HRP-111`). */
export default async function CorrespondancePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('correspondance');
  const { id } = await params;

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      <Correspondance demandeId={id} />
    </main>
  );
}

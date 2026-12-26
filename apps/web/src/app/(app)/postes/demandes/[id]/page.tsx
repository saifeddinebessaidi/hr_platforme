import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { DemandePoste } from '@/components/postes/demande-poste';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demandesPoste');
  return { title: t('titre') };
}

/**
 * `POS-REQ-001` — reprendre une demande (`CA-5`) ou la relire (`CA-4`).
 *
 * Le brouillon **vit au serveur** : il se reprend par son identifiant, et non
 * par un état gardé dans le navigateur qui se serait perdu au changement de
 * poste de travail.
 */
export default async function DemandePostePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('demandesPoste');
  const { id } = await params;

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      <DemandePoste demandeId={id} />
    </main>
  );
}

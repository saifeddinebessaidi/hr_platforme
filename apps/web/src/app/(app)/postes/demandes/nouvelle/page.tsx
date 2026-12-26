import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { DemandePoste } from '@/components/postes/demande-poste';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demandesPoste');
  return { title: t('titreNouvelle') };
}

/** `POS-REQ-001` — déposer une demande de poste (`HRP-107`). */
export default async function NouvelleDemandePostePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('demandesPoste');

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titreNouvelle')}</h1>
      <DemandePoste demandeId={null} />
    </main>
  );
}

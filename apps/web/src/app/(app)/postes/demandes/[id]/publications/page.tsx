import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { ClotureRecrutement } from '@/components/postes/cloture-recrutement';
import { Publications } from '@/components/postes/publications';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('publications');
  return { title: t('titre') };
}

/**
 * `POS-EXT-001` — suivi de publication externe (`HRP-114`).
 *
 * Rangé **sous le poste** et non à la racine : une offre n'existe pas « en
 * général », et aucune entrée de menu ne la désigne (`HRP-092`, `HRP-111`,
 * même rangement) — on y arrive par la demande, comme pour la
 * correspondance.
 *
 * La **clôture « pourvu »** de `HRP-115` y est montée plutôt que d'avoir son
 * écran : c'est la fin du même parcours — on ferme les offres et on déclare
 * le poste pourvu au même endroit —, et un écran de plus aurait fait chercher
 * où se termine un recrutement. Le bloc **disparaît de lui-même** quand le
 * poste ne se pourvoit pas : les gestes viennent du serveur (`HRP-069`).
 */
export default async function PublicationsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('publications');
  const { id } = await params;

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      <Publications demandeId={id} />
      <ClotureRecrutement demandeId={id} />
    </main>
  );
}

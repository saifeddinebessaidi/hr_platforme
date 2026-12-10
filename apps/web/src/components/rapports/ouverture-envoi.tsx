'use client';

import type { EnvoiRapportOuvert } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';

/**
 * Résout l'envoi puis **remplace** l'URL par celle du détail (`CA-8`).
 *
 * `replace` et non `push` : la touche « précédent » ne doit pas ramener sur
 * une page de passage qui renverrait aussitôt en avant. Le rapport n'est pas
 * lu ici — il se recalcule sur l'écran du détail, sous la porte et la portée
 * du lecteur, comme s'il y était venu par le tableau de bord.
 */
export function OuvertureEnvoi({ id }: { id: string }): React.JSX.Element {
  const t = useTranslations('rapports.planifications');
  const router = useRouter();
  const envoi = useRessource<EnvoiRapportOuvert>(`/rapports/envois/${encodeURIComponent(id)}`, 0);

  const cible = envoi.valeur ? cheminDuDetail(envoi.valeur) : null;
  React.useEffect(() => {
    if (cible) router.replace(cible);
  }, [cible, router]);

  if (envoi.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('envoiIntrouvable')}
      </p>
    );
  }
  return (
    <p role="status" className="text-muted-foreground text-sm">
      {t('ouverture')}
    </p>
  );
}

function cheminDuDetail(envoi: EnvoiRapportOuvert): string {
  const parametres = new URLSearchParams({ debut: envoi.debut, fin: envoi.fin });
  if (envoi.departementId) parametres.set('departementId', envoi.departementId);
  if (envoi.siteId) parametres.set('siteId', envoi.siteId);
  return `/rapports/${envoi.indicateur}?${parametres.toString()}`;
}

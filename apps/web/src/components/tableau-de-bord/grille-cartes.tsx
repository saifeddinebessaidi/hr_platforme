'use client';

import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { EmptyState } from '@/components/common/empty-state';
import { LoadingState } from '@/components/common/loading-state';
import { useContexteUtilisateur, usePermissions } from '@/components/layout/contexte-utilisateur';
import { CARTES, cartesPour, type CarteTableauDeBord } from '@/components/tableau-de-bord/cartes';

/**
 * Cadre du tableau de bord `PLT-DSH-001` (HRP-031).
 *
 * Il ne connaît aucune carte : il lit le registre, le filtre par les
 * permissions, et rend ce qui reste. Les modules à venir n'auront donc pas à
 * toucher ce fichier — c'est tout l'intérêt d'un cadre.
 *
 * `CA-5` : aucune carte ne donne un **état vide utile**, pas une page
 * blanche. Le cas se produira pour de bon — un compte tout juste créé, sans
 * attribution, n'a encore rien à voir.
 */
export interface GrilleCartesProps {
  /**
   * Registre à rendre. Le défaut est celui de l'application ; le paramètre
   * existe pour que le cadre puisse s'éprouver **vide**, ce que le registre
   * réel ne permet pas tant qu'il porte des cartes ouvertes à tous.
   */
  cartes?: readonly CarteTableauDeBord[];
}

export function GrilleCartes({
  cartes: registre = CARTES,
}: GrilleCartesProps = {}): React.JSX.Element {
  const t = useTranslations('tableauDeBord');
  const { chargement } = useContexteUtilisateur();
  const permissions = usePermissions();

  if (chargement) {
    return <LoadingState rows={3} />;
  }

  const cartes = cartesPour(permissions, registre);

  if (cartes.length === 0) {
    return <EmptyState title={t('vide.titre')} description={t('vide.description')} />;
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {cartes.map(({ id, Rendu }) => (
        <Rendu key={id} />
      ))}
    </div>
  );
}

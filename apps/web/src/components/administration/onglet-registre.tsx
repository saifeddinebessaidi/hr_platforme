'use client';

import { DELAI_REPONSE_JOURS, type DemandeAcces } from '@hrp/shared';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { BadgeStatut } from '@/components/ui/badge';
import { useListe } from './confidentialite-commun';

/**
 * Onglet « Registre » de `CFG-PRV-001` (`HRP-099`, `CA-6`).
 *
 * **Le registre montre tout, l'onglet précédent montre ce qui reste à
 * faire** : ce sont deux lectures d'une même table, et non deux tables. Une
 * demande reçue et jamais traitée est précisément ce qu'un contrôle vient
 * chercher — elle doit donc rester lisible après coup, avec sa date, son
 * demandeur, ce qu'on a répondu et quand.
 *
 * **Le délai est dit par le serveur** (`HRP-046`, `HRP-091`) : l'horloge d'un
 * poste mal réglé ne décide de rien, et « en retard » est un **mot**, pas une
 * couleur (`HRP-054`, `HRP-081`).
 *
 * **Le nom du dossier peut manquer, et c'est une information** : un dossier
 * anonymisé depuis ne porte plus de nom, et la ligne du registre reste —
 * l'effacer aurait fait disparaître la preuve qu'on a répondu.
 */
export function OngletRegistre(): React.JSX.Element {
  const t = useTranslations('confidentialite');
  const demandes = useListe<DemandeAcces>('/confidentialite/demandes', 0);

  const colonnes: readonly DataTableColumn<DemandeAcces>[] = [
    { key: 'recueLe', header: t('registre.colonnes.recueLe'), cell: (ligne) => ligne.recueLe },
    {
      key: 'employe',
      header: t('registre.colonnes.employe'),
      cell: (ligne) => ligne.employeNom ?? t('demandes.ligne.dossierAnonymise'),
    },
    {
      key: 'type',
      header: t('registre.colonnes.type'),
      cell: (ligne) => t(`demandes.types.${ligne.type.toLowerCase()}`),
    },
    {
      key: 'demandeur',
      header: t('registre.colonnes.demandeur'),
      cell: (ligne) => ligne.demandeur,
    },
    {
      key: 'statut',
      header: t('registre.colonnes.statut'),
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`demandes.statuts.${ligne.statut.toLowerCase()}`)}
        </BadgeStatut>
      ),
    },
    {
      key: 'repondueLe',
      header: t('registre.colonnes.repondueLe'),
      cell: (ligne) => ligne.repondueLe ?? '—',
    },
    {
      key: 'delai',
      header: t('registre.colonnes.delai'),
      align: 'right',
      cell: (ligne) =>
        ligne.enRetard
          ? t('registre.enRetard', { jours: ligne.delaiJours })
          : t('registre.delai', { jours: ligne.delaiJours }),
    },
    {
      key: 'traitement',
      header: t('registre.colonnes.traitement'),
      cell: (ligne) => ligne.traitement ?? '—',
    },
  ];

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm">
        {t('registre.delaiVise', { jours: DELAI_REPONSE_JOURS })}
      </p>

      <DataTable
        columns={colonnes}
        rows={demandes.items}
        rowKey={(ligne) => ligne.id}
        caption={t('registre.legende')}
        loading={demandes.chargement}
        errorCode={demandes.erreur === 'RESEAU' ? undefined : demandes.erreur}
        emptyDescription={t('registre.aucune')}
      />
    </div>
  );
}

'use client';

import {
  PAGE_SIZE_DEFAULT,
  PERMISSIONS,
  SEUIL_POSTE_SANS_OUVERTURE_JOURS,
  STATUTS_DEMANDE_POSTE,
  type ReferentielDemandePoste,
  type Paginated,
  type PostePilotageLigne,
  type StatutDemandePoste,
} from '@hrp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { FormField } from '@/components/common/form-field';
import { useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { BadgeStatut } from '@/components/ui/badge';

/**
 * Liste des postes — écran `POS-LST-001` (`HRP-108`).
 *
 * **L'écran ne calcule rien** : ancienneté, signalement et délai viennent du
 * serveur, calculés une fois pour tout le tableau (`HRP-096`). Les rejouer au
 * navigateur aurait fait la seconde vérité, celle qu'on lit au moment de
 * décider de relancer quelqu'un — et l'horloge d'un poste mal réglé n'a pas à
 * décider qu'un recrutement est en retard (`HRP-046`, `HRP-081`, `HRP-091`).
 *
 * **L'état vit dans l'URL** (`CA-7`, `HRP-041`) : filtres restaurés au retour,
 * vue partageable, touche « précédent » fonctionnelle. Il n'y a pas d'autre
 * état, donc pas de second à tenir à jour.
 *
 * **Le périmètre vient de la portée** (`CA-4`) : l'écran n'envoie aucun filtre
 * « mon équipe », et le serveur ne lui rend que ce que sa permission ouvre.
 */

/** Filtres portés par l'URL. Les noms sont ceux de l'API : une seule nomenclature. */
interface Filtres {
  statut: string;
  departementId: string;
  managerRecruteurId: string;
  creeeDu: string;
  creeeAu: string;
  page: number;
}

function lireFiltres(parametres: URLSearchParams): Filtres {
  const statut = parametres.get('statut') ?? '';

  return {
    statut: (STATUTS_DEMANDE_POSTE as readonly string[]).includes(statut) ? statut : '',
    departementId: parametres.get('departementId') ?? '',
    // Jamais proposé en liste déroulante — mille personnes n'en font pas une
    // (`HRP-041`, même arbitrage) — mais honoré depuis l'URL : c'est ainsi
    // qu'un lien « les postes de ce manager » ouvre l'écran déjà filtré.
    managerRecruteurId: parametres.get('managerRecruteurId') ?? '',
    creeeDu: parametres.get('creeeDu') ?? '',
    creeeAu: parametres.get('creeeAu') ?? '',
    page: Math.max(1, Number(parametres.get('page') ?? '1') || 1),
  };
}

function versChemin(filtres: Filtres): string {
  const parametres = new URLSearchParams();
  if (filtres.statut) parametres.set('statut', filtres.statut);
  if (filtres.departementId) parametres.set('departementId', filtres.departementId);
  if (filtres.managerRecruteurId) parametres.set('managerRecruteurId', filtres.managerRecruteurId);
  if (filtres.creeeDu) parametres.set('creeeDu', filtres.creeeDu);
  if (filtres.creeeAu) parametres.set('creeeAu', filtres.creeeAu);
  parametres.set('page', String(filtres.page));
  return parametres.toString();
}

export function ListePostes(): React.JSX.Element {
  const t = useTranslations('postes');
  const router = useRouter();
  const parametres = useSearchParams();

  const permissions = usePermissions();
  const filtres = lireFiltres(parametres);
  const referentiel = useRessource<ReferentielDemandePoste>('/postes/demandes/referentiel', 0);
  const departements = referentiel.valeur?.departements ?? [];
  const page = useRessource<Paginated<PostePilotageLigne>>(
    `/postes/demandes?${versChemin(filtres)}`,
    0,
  );

  /** Toute modification passe par l'URL — il n'y a pas d'autre état. */
  const poser = React.useCallback(
    (modification: Partial<Filtres>): void => {
      const suivant = { ...filtres, ...modification };
      // Tout changement de filtre ramène à la première page : rester sur la
      // page 7 d'une liste qui n'en compte plus que deux affiche un vide qui
      // se lit comme une panne (`HRP-041`).
      if (modification.page === undefined) suivant.page = 1;
      router.replace(`?${versChemin(suivant)}`, { scroll: false });
    },
    [filtres, router],
  );

  /*
   * `CA-6` — la colonne budgétaire n'est pas masquée, elle est **absente** :
   * le serveur n'écrit pas la clé sans le droit (`HRP-040`), et l'écran lit
   * `budgetLisible` plutôt que de deviner d'une valeur nulle, qui aurait dit
   * « il n'y en a pas » là où il faut lire « vous ne le voyez pas ».
   */
  const budgetLisible = page.valeur?.items[0]?.budgetLisible ?? false;

  const colonnes: DataTableColumn<PostePilotageLigne>[] = [
    {
      key: 'intitule',
      header: t('colonnes.intitule'),
      cell: (ligne) => (
        <Link href={`/postes/demandes/${ligne.id}`} className="font-medium underline">
          {ligne.intitule}
        </Link>
      ),
    },
    {
      key: 'departement',
      header: t('colonnes.departement'),
      cell: (ligne) => ligne.departement.libelle,
    },
    {
      key: 'manager',
      header: t('colonnes.managerRecruteur'),
      cell: (ligne) => ligne.managerRecruteur.nom,
    },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`statuts.${ligne.statut.toLowerCase()}`)}
        </BadgeStatut>
      ),
    },
    {
      key: 'anciennete',
      header: t('colonnes.anciennete'),
      align: 'right',
      cell: (ligne) => (
        <span>
          {t('jours', { jours: ligne.ancienneteDansLEtatJours })}
          {/*
            `CA-3` — le signalement est **un mot**, pas une couleur
            (`HRP-054`, `HRP-081`, `HRP-091`) : un point rouge ne se lit ni
            au lecteur d'écran ni en noir et blanc.
          */}
          {ligne.sansOuvertureSignalee ? (
            <span className="text-destructive-on-surface block text-xs font-medium">
              {t('sansOuverture', { seuil: SEUIL_POSTE_SANS_OUVERTURE_JOURS })}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'candidatures',
      header: t('colonnes.candidatures'),
      align: 'right',
      cell: (ligne) => String(ligne.candidaturesInternesCount),
    },
    {
      key: 'delai',
      header: t('colonnes.delai'),
      align: 'right',
      // **Rien de pourvu n'est pas zéro** (`HRP-083`, `HRP-092`) : « — » et
      // non « 0 », qui ferait du poste que personne n'a pourvu le plus
      // rapide du tableau.
      cell: (ligne) =>
        ligne.delaiRecrutementCentiemesDeJour === null
          ? '—'
          : t('delaiJours', { jours: enJours(ligne.delaiRecrutementCentiemesDeJour) }),
    },
    ...(budgetLisible
      ? [
          {
            key: 'budget',
            header: t('colonnes.budget'),
            align: 'right' as const,
            cell: (ligne: PostePilotageLigne) =>
              ligne.budget?.min == null || ligne.budget.max == null
                ? '—'
                : `${ligne.budget.min} – ${ligne.budget.max} ${ligne.budget.devise}`,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      {/* Le dépôt n'a pas d'entrée de menu propre : il s'atteint d'ici, et le
          bouton s'adosse à `postes.demande.creer` — un manager dépose, les RH
          pilotent, et l'écran ne promet pas une porte qu'on ne peut pas
          ouvrir (`HRP-031`, `HRP-069`). */}
      {permissions.has(PERMISSIONS.POSTES_DEMANDE_CREER) ? (
        <Button asChild>
          <Link href="/postes/demandes/nouvelle">{t('nouvelle')}</Link>
        </Button>
      ) : null}

      <div className="grid gap-4 md:grid-cols-4">
        <FormField id="postes-statut" label={t('filtres.statut')}>
          <Select
            value={filtres.statut}
            onChange={(evenement) => poser({ statut: evenement.target.value })}
          >
            <option value="">{t('filtres.tousStatuts')}</option>
            {STATUTS_DEMANDE_POSTE.map((statut: StatutDemandePoste) => (
              <option key={statut} value={statut}>
                {t(`statuts.${statut.toLowerCase()}`)}
              </option>
            ))}
          </Select>
        </FormField>

        <FormField id="postes-departement" label={t('filtres.departement')}>
          <Select
            value={filtres.departementId}
            onChange={(evenement) => poser({ departementId: evenement.target.value })}
          >
            <option value="">{t('filtres.tousDepartements')}</option>
            {departements.map((departement) => (
              <option key={departement.id} value={departement.id}>
                {departement.nom}
              </option>
            ))}
          </Select>
        </FormField>

        <FormField id="postes-du" label={t('filtres.creeeDu')}>
          <Input
            type="date"
            value={filtres.creeeDu}
            onChange={(evenement) => poser({ creeeDu: evenement.target.value })}
          />
        </FormField>

        <FormField id="postes-au" label={t('filtres.creeeAu')}>
          <Input
            type="date"
            value={filtres.creeeAu}
            onChange={(evenement) => poser({ creeeAu: evenement.target.value })}
          />
        </FormField>
      </div>

      <DataTable
        columns={colonnes}
        rows={page.valeur?.items ?? []}
        rowKey={(ligne) => ligne.id}
        caption={t('legende')}
        total={page.valeur?.total ?? 0}
        page={filtres.page}
        pageSize={page.valeur?.pageSize ?? PAGE_SIZE_DEFAULT}
        onPageChange={(suivante) => poser({ page: suivante })}
        loading={page.chargement}
        errorCode={page.erreur === 'RESEAU' ? 'INTERNAL_ERROR' : page.erreur}
        emptyDescription={t('aucunPoste')}
      />
    </div>
  );
}

/**
 * Des centièmes de jour, dits en jours.
 *
 * La conversion est faite **une fois, ici** : le serveur compte en entiers
 * pour ne jamais toucher à un flottant (ADR 0001, `HRP-083`), l'écran parle
 * la langue de son lecteur, qui compte en jours.
 */
function enJours(centiemes: number): string {
  const jours = Math.round(centiemes / 100);
  return String(jours);
}

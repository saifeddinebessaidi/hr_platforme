'use client';

import {
  EMPLOYE_STATUTS,
  PAGE_SIZE_DEFAULT,
  TRIS_ORGANIGRAMME,
  lireFiltres,
  parametresPourVue,
  type DepartementFiche,
  type EmployeStatut,
  type FicheAnnuaire,
  type FicheOrganigramme,
  type FiltresOrganigramme,
  type Paginated,
  type SiteFiche,
  type TriOrganigramme,
} from '@hrp/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn, type SortState } from '@/components/common/data-table';
import { useListe, useRessource } from '@/components/common/ressources';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Écran `EMP-ORG-001` — organigramme, vue tableau (HRP-049).
 *
 * **L'état vit dans l'URL** (`CA-1`, `CA-4`) : les filtres et le tri
 * survivent au rafraîchissement, et une vue se partage par un lien. Un état
 * local passerait les mêmes tests d'affichage et perdrait les deux.
 *
 * L'écran ne filtre rien lui-même : la projection est faite au serveur
 * (`CA-6`), et il n'a donc aucun champ confidentiel à cacher — il n'en reçoit
 * aucun.
 */

const DEBOUNCE_MS = 300;

/**
 * L'état de l'écran : les **filtres partagés avec la vue arbre** (`HRP-052`,
 * définis une seule fois dans `@hrp/shared`), plus ce qui n'appartient qu'à
 * un tableau — un tri et une page, qui n'ont pas de sens dans un arbre et ne
 * traversent donc pas la bascule.
 */
interface Filtres extends FiltresOrganigramme {
  tri: TriOrganigramme;
  sens: 'asc' | 'desc';
  page: number;
}

function lireEtat(parametres: URLSearchParams): Filtres {
  const tri = parametres.get('tri');
  return {
    ...lireFiltres(parametres, 'tableau'),
    tri: (TRIS_ORGANIGRAMME as readonly string[]).includes(tri ?? '')
      ? (tri as TriOrganigramme)
      : 'nom',
    sens: parametres.get('sens') === 'desc' ? 'desc' : 'asc',
    page: Math.max(1, Number(parametres.get('page') ?? '1') || 1),
  };
}

function versChemin(filtres: Filtres): string {
  // Les noms de paramètres viennent de la table de correspondance : l'URL que
  // le tableau écrit est exactement celle que la bascule sait relire.
  const parametres = parametresPourVue(filtres, 'tableau').parametres;
  parametres.set('tri', filtres.tri);
  parametres.set('sens', filtres.sens);
  parametres.set('page', String(filtres.page));
  return parametres.toString();
}

export function Organigramme(): React.JSX.Element {
  const t = useTranslations('organigramme');
  const tEmployes = useTranslations('employes');
  const router = useRouter();
  const parametres = useSearchParams();

  const filtres = lireEtat(parametres);

  const [terme, setTerme] = React.useState(filtres.recherche);
  const [poste, setPoste] = React.useState(filtres.poste);
  const minuteur = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const sites = useListe<SiteFiche>('/sites', 0);
  const departements = useListe<DepartementFiche>('/departements', 0);
  /**
   * Les managers proposés viennent de l'annuaire : même source, même droit.
   *
   * `useRessource` et non `useListe` : l'annuaire est **paginé** et rend une
   * enveloppe, pas un tableau.
   */
  const collegues = useRessource<Paginated<FicheAnnuaire>>('/annuaire?pageSize=100', 0);
  const page = useRessource<Paginated<FicheOrganigramme>>(
    `/organigramme/tableau?${versChemin(filtres)}`,
    0,
  );

  const poser = React.useCallback(
    (modification: Partial<Filtres>): void => {
      const suivant = { ...filtres, ...modification };
      // Tout changement de filtre ramène à la première page : rester sur la
      // page 7 d'une liste qui n'en compte plus que deux affiche un vide qui
      // se lit comme une panne.
      if (modification.page === undefined) suivant.page = 1;
      // L'URL est réécrite **entière** : le signalement de la bascule
      // (`HRP-052`, CA-4) décrit le geste qui vient d'avoir lieu, pas la
      // sélection, et n'a plus d'objet dès qu'on retouche un filtre.
      router.replace(`?${versChemin(suivant)}`, { scroll: false });
    },
    [filtres, router],
  );

  const differer = (appliquer: () => void): void => {
    clearTimeout(minuteur.current);
    minuteur.current = setTimeout(appliquer, DEBOUNCE_MS);
  };

  const nommer = (liste: readonly { id: string; nom: string }[], id: string): string =>
    liste.find((item) => item.id === id)?.nom ?? '—';

  const colonnes: readonly DataTableColumn<FicheOrganigramme>[] = [
    {
      key: 'nom',
      header: t('colonnes.nom'),
      sortable: true,
      cell: (ligne) => (
        <Link href={`/employes/${ligne.id}`} className="text-primary underline">
          {ligne.prenom} {ligne.nom}
        </Link>
      ),
    },
    { key: 'poste', header: t('colonnes.poste'), sortable: true, cell: (ligne) => ligne.poste },
    {
      key: 'departement',
      header: t('colonnes.departement'),
      cell: (ligne) => nommer(departements.items, ligne.departementId),
    },
    {
      key: 'manager',
      header: t('colonnes.manager'),
      cell: (ligne) => ligne.managerNom ?? '—',
    },
    {
      key: 'site',
      header: t('colonnes.site'),
      cell: (ligne) => nommer(sites.items, ligne.siteId),
    },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      sortable: true,
      cell: (ligne) => tEmployes(`statuts.${ligne.statut.toLowerCase()}`),
    },
  ];

  const tri: SortState = { column: filtres.tri, direction: filtres.sens };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="org-recherche">{t('filtres.recherche')}</Label>
          <Input
            id="org-recherche"
            type="search"
            value={terme}
            onChange={(evenement) => {
              const valeur = evenement.target.value;
              setTerme(valeur);
              differer(() => poser({ recherche: valeur }));
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="org-poste">{t('filtres.poste')}</Label>
          <Input
            id="org-poste"
            value={poste}
            onChange={(evenement) => {
              const valeur = evenement.target.value;
              setPoste(valeur);
              differer(() => poser({ poste: valeur }));
            }}
          />
        </div>

        <Choix
          id="org-departement"
          label={t('filtres.departement')}
          valeur={filtres.departementId}
          options={departements.items.map((item) => ({ id: item.id, nom: item.nom }))}
          vide={t('filtres.tous')}
          onChange={(valeur) => poser({ departementId: valeur })}
        />
        <Choix
          id="org-site"
          label={t('filtres.site')}
          valeur={filtres.siteId}
          options={sites.items.map((item) => ({ id: item.id, nom: item.nom }))}
          vide={t('filtres.tous')}
          onChange={(valeur) => poser({ siteId: valeur })}
        />
        <Choix
          id="org-manager"
          label={t('filtres.manager')}
          valeur={filtres.managerId}
          options={(collegues.valeur?.items ?? []).map((item) => ({
            id: item.id,
            nom: `${item.prenom} ${item.nom}`,
          }))}
          vide={t('filtres.tous')}
          onChange={(valeur) => poser({ managerId: valeur })}
        />
        <Choix
          id="org-statut"
          label={t('filtres.statut')}
          valeur={filtres.statut}
          options={EMPLOYE_STATUTS.map((statut: EmployeStatut) => ({
            id: statut,
            nom: tEmployes(`statuts.${statut.toLowerCase()}`),
          }))}
          // `CA-3` — « en poste » est le défaut, et il exclut les partis.
          vide={t('filtres.enPoste')}
          onChange={(valeur) => poser({ statut: valeur })}
        />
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
        sort={tri}
        onSortChange={(suivant) =>
          poser({ tri: suivant.column as TriOrganigramme, sens: suivant.direction })
        }
        loading={page.chargement}
        errorCode={page.erreur === 'RESEAU' ? 'INTERNAL_ERROR' : page.erreur}
        emptyDescription={t('aucunResultat')}
      />
    </div>
  );
}

function Choix({
  id,
  label,
  valeur,
  options,
  vide,
  onChange,
}: {
  id: string;
  label: string;
  valeur: string;
  options: readonly { id: string; nom: string }[];
  vide: string;
  onChange: (valeur: string) => void;
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className="border-input bg-background h-10 w-full rounded-md border px-3 text-sm"
        value={valeur}
        onChange={(evenement) => onChange(evenement.target.value)}
      >
        <option value="">{vide}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.nom}
          </option>
        ))}
      </select>
    </div>
  );
}

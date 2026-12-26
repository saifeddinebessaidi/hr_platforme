'use client';

import {
  PAGE_SIZE_DEFAULT,
  TENANT_STATUSES,
  type EntrepriseConsole,
  type Paginated,
  type SyntheseConsole,
  type TenantStatus,
} from '@hrp/shared';
import { Building2, Database } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import * as React from 'react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { useRessource } from '@/components/common/ressources';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { apiFetch, ApiError, type ClientErrorCode } from '@/lib/api';
import { formatDateTime, formatNumber } from '@/lib/format';
import { BadgeStatut } from '@/components/ui/badge';

/**
 * Écran `OPS-CMP-001` — liste des entreprises clientes (HRP-019).
 *
 * Deux choix portent l'écran :
 *
 *  • **aucun filtrage côté navigateur** (`CA-3`). La recherche et le filtre
 *    d'état partent à l'API, qui seule compte juste : filtrer ici supposerait
 *    d'avoir d'abord téléchargé toutes les entreprises, et le compteur
 *    affiché mentirait dès la deuxième page ;
 *  • **aucune donnée RH n'est affichée** (`CA-4`), parce qu'il n'y en a
 *    aucune à afficher : le contrat `EntrepriseConsole` n'en porte pas, et
 *    c'est le serveur qui le garantit, pas cet écran.
 */

interface Filtres {
  recherche: string;
  statut: TenantStatus | '';
}

const FILTRES_VIDES: Filtres = { recherche: '', statut: '' };

/** Clé de traduction d'un état. */
function libelleStatut(statut: TenantStatus): string {
  return statut.toLowerCase();
}

function versRequete(filtres: Filtres, page: number): string {
  const parametres = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE_DEFAULT),
  });

  if (filtres.recherche.trim().length > 0) parametres.set('recherche', filtres.recherche.trim());
  if (filtres.statut) parametres.set('statut', filtres.statut);

  return `/console/entreprises?${parametres.toString()}`;
}

export function ListeEntreprises(): React.JSX.Element {
  const t = useTranslations('console.entreprises');
  const tCreation = useTranslations('console.creation');

  const [filtres, setFiltres] = React.useState<Filtres>(FILTRES_VIDES);
  const [saisie, setSaisie] = React.useState<Filtres>(FILTRES_VIDES);
  const [page, setPage] = React.useState(1);
  const [rechargement, setRechargement] = React.useState(0);

  /**
   * Requête en cours, identifiée par son URL : l'état de chargement s'en
   * **déduit** au lieu d'être posé dans l'effet. Une réponse en retard
   * n'écrase donc pas l'affichage d'un filtre déjà changé.
   */
  const requete = `${versRequete(filtres, page)}#${rechargement}`;

  const [reponse, setReponse] = React.useState<{
    requete: string;
    page?: Paginated<EntrepriseConsole>;
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    const controleur = new AbortController();

    apiFetch<Paginated<EntrepriseConsole>>(versRequete(filtres, page), {
      signal: controleur.signal,
    })
      .then((resultat) => setReponse({ requete, page: resultat }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setReponse({
          requete,
          erreur: cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR',
        });
      });

    return () => controleur.abort();
  }, [filtres, page, requete]);

  const synthese = useRessource<SyntheseConsole>('/console/entreprises/synthese', rechargement);

  const chargement = reponse?.requete !== requete;
  const resultat = reponse?.requete === requete ? (reponse.page ?? null) : null;
  const erreur = reponse?.requete === requete ? reponse.erreur : undefined;

  const colonnes: readonly DataTableColumn<EntrepriseConsole>[] = [
    {
      key: 'nom',
      header: t('colonnes.nom'),
      // Le nom est le lien vers la fiche (`HRP-021`) : c'est par lui qu'un
      // opérateur désigne une entreprise, et donc là qu'il clique.
      cell: (ligne) => (
        <Link href={`/console/entreprises/${ligne.id}`} className="underline">
          {ligne.nom}
        </Link>
      ),
    },
    {
      key: 'identifiantLegal',
      header: t('colonnes.identifiantLegal'),
      cell: (ligne) => ligne.identifiantLegal,
    },
    { key: 'pays', header: t('colonnes.pays'), cell: (ligne) => ligne.pays },
    {
      key: 'statut',
      header: t('colonnes.statut'),
      // Clé en minuscules : les clés de traduction suivent la convention du
      // catalogue de messages, l'énumération vient de PostgreSQL. Les deux
      // n'ont pas à se ressembler, seulement à se correspondre.
      cell: (ligne) => (
        <BadgeStatut statut={ligne.statut}>
          {t(`statuts.${libelleStatut(ligne.statut)}`)}
        </BadgeStatut>
      ),
    },
    {
      key: 'utilisateursActifs',
      header: t('colonnes.utilisateursActifs'),
      align: 'right',
      cell: (ligne) => formatNumber(ligne.utilisateursActifs),
    },
    {
      key: 'creeLe',
      header: t('colonnes.creeLe'),
      cell: (ligne) => formatDateTime(ligne.creeLe),
    },
    {
      key: 'derniereConnexionAdmin',
      header: t('colonnes.derniereConnexionAdmin'),
      cell: (ligne) =>
        ligne.derniereConnexionAdmin ? formatDateTime(ligne.derniereConnexionAdmin) : t('jamais'),
    },
    {
      // `HRP-136`, `CA-7`.
      key: 'hebergement',
      header: t('colonnes.hebergement'),
      cell: (ligne) => t(`modesHebergement.${ligne.hebergement.toLowerCase()}`),
    },
  ];

  function appliquer(evenement: React.FormEvent): void {
    evenement.preventDefault();
    setPage(1);
    setFiltres(saisie);
  }

  function reinitialiser(): void {
    setPage(1);
    setSaisie(FILTRES_VIDES);
    setFiltres(FILTRES_VIDES);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-end gap-2">
        <Link
          href="/console/bases"
          className="border-border hover:bg-muted inline-flex h-10 items-center gap-2 rounded-md border px-4 text-sm font-medium"
        >
          <Database aria-hidden="true" className="size-4" />
          {t('voirBases')}
        </Link>
        <Link
          href="/console/entreprises/nouvelle"
          className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex h-10 items-center gap-2 rounded-md px-4 text-sm font-medium"
        >
          <Building2 aria-hidden="true" className="size-4" />
          {tCreation('ouvrir')}
        </Link>
      </div>

      {synthese.valeur ? (
        <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {(['total', 'actives', 'suspendues', 'creeesCeMois'] as const).map((cle) => (
            <div
              key={cle}
              className="border-border-soft bg-card shadow-card flex flex-col-reverse rounded-xl border p-4"
            >
              <dt className="text-muted-foreground text-sm">{t(`synthese.${cle}`)}</dt>
              <dd className="text-2xl font-semibold">
                {formatNumber(synthese.valeur?.[cle] ?? 0)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <form
        aria-label={t('filtres.titre')}
        onSubmit={appliquer}
        className="border-border-soft bg-card shadow-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div className="space-y-1">
          <Label htmlFor="filtre-recherche">{t('filtres.recherche')}</Label>
          <Input
            id="filtre-recherche"
            type="search"
            value={saisie.recherche}
            onChange={(evenement) => setSaisie({ ...saisie, recherche: evenement.target.value })}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="filtre-statut">{t('filtres.statut')}</Label>
          <Select
            id="filtre-statut"
            value={saisie.statut}
            onChange={(evenement) =>
              setSaisie({ ...saisie, statut: evenement.target.value as TenantStatus | '' })
            }
          >
            <option value="">{t('filtres.tousStatuts')}</option>
            {TENANT_STATUSES.map((statut) => (
              <option key={statut} value={statut}>
                {t(`statuts.${libelleStatut(statut)}`)}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-end gap-2">
          <Button type="submit">{t('filtres.appliquer')}</Button>
          <Button type="button" variant="ghost" onClick={reinitialiser}>
            {t('filtres.reinitialiser')}
          </Button>
        </div>
      </form>

      <p aria-live="polite" className="text-muted-foreground text-sm">
        {t('filtres.resultats', { total: resultat?.total ?? 0 })}
      </p>

      <DataTable
        columns={colonnes}
        rows={resultat?.items ?? []}
        rowKey={(ligne) => ligne.id}
        caption={t('legende')}
        total={resultat?.total ?? 0}
        page={page}
        pageSize={resultat?.pageSize ?? PAGE_SIZE_DEFAULT}
        onPageChange={setPage}
        loading={chargement}
        errorCode={erreur === 'RESEAU' ? 'INTERNAL_ERROR' : erreur}
        onRetry={() => setRechargement((valeur) => valeur + 1)}
        emptyDescription={t('vide')}
      />
    </div>
  );
}

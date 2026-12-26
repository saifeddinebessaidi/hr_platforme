'use client';

import {
  NOM_FICHIER_EXPORT,
  PAGE_SIZE_DEFAULT,
  PERMISSIONS,
  TRIS_ANNUAIRE,
  type DepartementFiche,
  type FicheAnnuaire,
  type Paginated,
  type SiteFiche,
  type TriAnnuaire,
} from '@hrp/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, FileUp, UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { DataTable, type DataTableColumn, type SortState } from '@/components/common/data-table';
import { useListe, useRessource } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ApiError, RESEAU, apiTelecharger } from '@/lib/api';

/**
 * Écran `EMP-DIR-001` — annuaire des employés (HRP-041).
 *
 * **L'état de l'écran vit dans l'URL**, pas dans le composant (`CA-6`). Ce
 * n'est pas qu'une façon de restaurer des filtres au retour : c'est ce qui
 * rend une recherche *partageable* — un lien collé dans une conversation
 * rouvre exactement la même liste. Un état local obligerait à tout refaire, et
 * la touche « précédent » du navigateur ne ramènerait rien.
 *
 * L'écran ne filtre rien lui-même : la projection est appliquée au serveur
 * (`CA-2`), et il n'a donc aucun champ confidentiel à cacher — il n'en reçoit
 * aucun.
 */

const DEBOUNCE_MS = 300;

/** Filtres portés par l'URL. Les noms sont ceux de l'API : une seule nomenclature. */
interface Filtres {
  recherche: string;
  departementId: string;
  siteId: string;
  managerId: string;
  tri: TriAnnuaire;
  sens: 'asc' | 'desc';
  page: number;
}

function lireFiltres(parametres: URLSearchParams): Filtres {
  const tri = parametres.get('tri');
  const sens = parametres.get('sens');

  return {
    recherche: parametres.get('recherche') ?? '',
    departementId: parametres.get('departementId') ?? '',
    siteId: parametres.get('siteId') ?? '',
    // Jamais proposé à l'écran — une liste déroulante de mille personnes ne
    // sert personne — mais honoré depuis l'URL : c'est ainsi qu'un lien
    // « voir l'équipe de… » ouvre l'annuaire déjà filtré.
    managerId: parametres.get('managerId') ?? '',
    tri: (TRIS_ANNUAIRE as readonly string[]).includes(tri ?? '') ? (tri as TriAnnuaire) : 'nom',
    sens: sens === 'desc' ? 'desc' : 'asc',
    page: Math.max(1, Number(parametres.get('page') ?? '1') || 1),
  };
}

function versChemin(filtres: Filtres): string {
  const parametres = new URLSearchParams();
  if (filtres.recherche) parametres.set('recherche', filtres.recherche);
  if (filtres.departementId) parametres.set('departementId', filtres.departementId);
  if (filtres.siteId) parametres.set('siteId', filtres.siteId);
  if (filtres.managerId) parametres.set('managerId', filtres.managerId);
  parametres.set('tri', filtres.tri);
  parametres.set('sens', filtres.sens);
  parametres.set('page', String(filtres.page));
  return parametres.toString();
}

export function Annuaire(): React.JSX.Element {
  const t = useTranslations('annuaire');
  const tErreurs = useTranslations('erreurs');
  const router = useRouter();
  const parametres = useSearchParams();
  const permissions = usePermissions();
  const peutCreer = permissions.has(PERMISSIONS.EMPLOYES_FICHE_CREER);
  const peutExporter = permissions.has(PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER);

  const filtres = lireFiltres(parametres);

  /** Le champ de recherche se tape plus vite qu'il ne s'interroge. */
  const [terme, setTerme] = React.useState(filtres.recherche);
  const minuteur = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [exportEnCours, setExportEnCours] = React.useState(false);
  const [erreurExport, setErreurExport] = React.useState<string | null>(null);

  const sites = useListe<SiteFiche>('/sites', 0);
  const departements = useListe<DepartementFiche>('/departements', 0);
  const page = useRessource<Paginated<FicheAnnuaire>>(`/annuaire?${versChemin(filtres)}`, 0);

  /** Toute modification passe par l'URL — il n'y a pas d'autre état. */
  const poser = React.useCallback(
    (modification: Partial<Filtres>): void => {
      const suivant = { ...filtres, ...modification };
      // Tout changement de filtre ramène à la première page : rester sur la
      // page 7 d'une liste qui n'en compte plus que deux affiche un vide qui
      // se lit comme une panne.
      if (modification.page === undefined) suivant.page = 1;
      router.replace(`?${versChemin(suivant)}`, { scroll: false });
    },
    [filtres, router],
  );

  const changerRecherche = (valeur: string): void => {
    setTerme(valeur);
    clearTimeout(minuteur.current);
    minuteur.current = setTimeout(() => poser({ recherche: valeur }), DEBOUNCE_MS);
  };

  /** L'export reprend **les filtres de l'écran**, jamais la page en cours. */
  async function exporter(): Promise<void> {
    setExportEnCours(true);
    setErreurExport(null);
    try {
      await apiTelecharger(`/annuaire/export?${versChemin(filtres)}`, NOM_FICHIER_EXPORT);
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR';
      setErreurExport(tErreurs(code === RESEAU ? 'RESEAU' : code));
    } finally {
      setExportEnCours(false);
    }
  }

  const nommer = (liste: readonly { id: string; nom: string }[], id: string): string =>
    liste.find((item) => item.id === id)?.nom ?? '—';

  const colonnes: readonly DataTableColumn<FicheAnnuaire>[] = [
    {
      key: 'nom',
      header: t('colonnes.nom'),
      sortable: true,
      cell: (ligne) => (
        <span className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="bg-primary-surface text-primary-on-surface flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
          >
            {initiales(ligne)}
          </span>
          <Link href={`/employes/${ligne.id}`} className="font-medium hover:underline">
            {ligne.prenom} {ligne.nom}
          </Link>
        </span>
      ),
    },
    { key: 'poste', header: t('colonnes.poste'), sortable: true, cell: (ligne) => ligne.poste },
    {
      key: 'departement',
      header: t('colonnes.departement'),
      cell: (ligne) => nommer(departements.items, ligne.departementId),
    },
    {
      key: 'site',
      header: t('colonnes.site'),
      cell: (ligne) => nommer(sites.items, ligne.siteId),
    },
    {
      key: 'emailPro',
      header: t('colonnes.emailPro'),
      cell: (ligne) => (
        <a href={`mailto:${ligne.emailPro}`} className="text-primary underline">
          {ligne.emailPro}
        </a>
      ),
    },
  ];

  const tri: SortState = { column: filtres.tri, direction: filtres.sens };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
          <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
        </div>

        {/*
          Affiché selon la permission — pour ne pas proposer un geste qui sera
          refusé —, mais masquer n'est pas protéger : le serveur refuse et
          **journalise** la tentative (`TST-027`).
        */}
        <div className="flex flex-wrap gap-2">
          {peutExporter ? (
            <Button type="button" variant="outline" disabled={exportEnCours} onClick={exporter}>
              <Download aria-hidden="true" />
              {t('exporter')}
            </Button>
          ) : null}
          {peutCreer ? (
            <>
              <Button asChild variant="outline">
                <Link href="/employes/import">
                  <FileUp aria-hidden="true" />
                  {t('importer')}
                </Link>
              </Button>
              <Button asChild>
                <Link href="/employes/nouveau">
                  <UserPlus aria-hidden="true" />
                  {t('ajouter')}
                </Link>
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {erreurExport ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {erreurExport}
        </p>
      ) : null}

      <div className="border-border-soft bg-card shadow-card grid gap-4 rounded-xl border p-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="annuaire-recherche">{t('filtres.recherche')}</Label>
          <Input
            id="annuaire-recherche"
            type="search"
            value={terme}
            placeholder={t('filtres.recherchePlaceholder')}
            onChange={(evenement) => changerRecherche(evenement.target.value)}
          />
        </div>

        <Choix
          id="annuaire-departement"
          label={t('filtres.departement')}
          valeur={filtres.departementId}
          options={departements.items}
          vide={t('filtres.tous')}
          onChange={(valeur) => poser({ departementId: valeur })}
        />
        <Choix
          id="annuaire-site"
          label={t('filtres.site')}
          valeur={filtres.siteId}
          options={sites.items}
          vide={t('filtres.tous')}
          onChange={(valeur) => poser({ siteId: valeur })}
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
          poser({ tri: suivant.column as TriAnnuaire, sens: suivant.direction })
        }
        loading={page.chargement}
        errorCode={page.erreur === 'RESEAU' ? 'INTERNAL_ERROR' : page.erreur}
        emptyDescription={t('aucunResultat')}
      />
    </div>
  );
}

function initiales({ prenom, nom }: { prenom: string; nom: string }): string {
  return `${prenom.charAt(0)}${nom.charAt(0)}`.toUpperCase();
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
      <Select id={id} value={valeur} onChange={(evenement) => onChange(evenement.target.value)}>
        <option value="">{vide}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.nom}
          </option>
        ))}
      </Select>
    </div>
  );
}

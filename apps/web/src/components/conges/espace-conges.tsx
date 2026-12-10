'use client';

import {
  DEPARTEMENTS_PAR_CALENDRIER,
  PERMISSIONS,
  SCOPES,
  type AbsenceCalendrier,
  type AbsencePresence,
  type CalendrierEquipe,
  type CalendrierPresences,
  type DemandeDetail,
  type DemandeEnAttente,
  type DemandeFiche,
  type DepartementFiche,
  type MonCalendrier,
  type SoldeConge,
  type StatutDemande,
} from '@hrp/shared';
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Inbox,
  Plus,
  Send,
  UserRound,
  Users,
  Wallet,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource } from '@/components/common/ressources';
import { useContexteUtilisateur, usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/utils';
import { enJours, messageDErreur } from './commun';
import { SelecteurDepartements } from './selecteur-departements';
import {
  couvre,
  decalerMois,
  jourDuJour,
  moisDuJour,
  moisValide,
  semainesDuMois,
  type CaseJour,
} from './mois';

/**
 * Écran des congés : **mon calendrier** par défaut, et le calendrier d'un
 * périmètre pour qui valide.
 *
 * Deux sources et non une, parce que ce sont deux projections (`HRP-065`,
 * `HRP-072`) : mes demandes viennent de `/conges/demandes`, qui les rend
 * **toutes** — refusées comprises, que l'écran peint en rouge —, et le
 * calendrier d'un périmètre vient de `/conges/calendrier`, qui déclare
 * `conges.demande.valider` et porte le type. La portée de cette permission
 * fait le périmètre (`HRP-017`) : le sélecteur ne fait que le **resserrer**
 * à un département, et il n'en propose que si la portée couvre l'entreprise.
 *
 * L'état de l'écran — vue et mois — vit dans l'**URL** (`HRP-041`, `HRP-052`).
 *
 * Le statut n'est jamais porté par la seule couleur : chaque pastille dit
 * son statut dans son nom accessible, et la légende l'écrit.
 */

const VUE_MOI = 'moi';
const VUE_PERIMETRE = 'perimetre';
const PREFIXE_DEPARTEMENT = 'departement:';

/** Les statuts peints dans les calendriers ; une annulation n'occupe plus rien. */
const STATUTS_AFFICHES: readonly StatutDemande[] = ['EN_ATTENTE', 'VALIDEE', 'REFUSEE'];

const STYLE_STATUT: Readonly<Record<StatutDemande, { pastille: string; point: string }>> = {
  EN_ATTENTE: {
    pastille: 'bg-pending-surface text-pending-on-surface border-pending/40',
    point: 'bg-pending',
  },
  VALIDEE: {
    pastille: 'bg-success-surface text-success-on-surface border-success/40',
    point: 'bg-success',
  },
  REFUSEE: {
    pastille: 'bg-destructive-surface text-destructive-on-surface border-destructive/40',
    point: 'bg-destructive',
  },
  ANNULEE: {
    pastille: 'bg-muted text-muted-foreground border-border line-through',
    point: 'bg-muted-foreground',
  },
  BROUILLON: {
    pastille: 'bg-muted text-muted-foreground border-border',
    point: 'bg-muted-foreground',
  },
};

export function EspaceConges(): React.JSX.Element {
  const t = useTranslations('conges');
  const parametres = useSearchParams();
  const router = useRouter();
  const chemin = usePathname();
  const droits = usePermissions();
  const { contexte } = useContexteUtilisateur();

  const [version, setVersion] = React.useState(0);
  const recharger = React.useCallback(() => setVersion((v) => v + 1), []);

  const valide = droits.has(PERMISSIONS.CONGES_DEMANDE_VALIDER);
  // L'administration lit qui est absent sans valider : une autre porte, qui
  // ne porte ni le type ni la demande (`conges.calendrier.superviser`).
  // Qui détient les deux emprunte celle qui en dit le plus.
  const supervise = !valide && droits.has(PERMISSIONS.CONGES_CALENDRIER_SUPERVISER);
  const voitUnPerimetre = valide || supervise;
  const porteePerimetre =
    contexte?.permissions[
      valide ? PERMISSIONS.CONGES_DEMANDE_VALIDER : PERMISSIONS.CONGES_CALENDRIER_SUPERVISER
    ];
  // Les départements ne se proposent que si la portée les couvre tous :
  // proposer celui d'à côté pour y répondre 404 serait une porte peinte.
  const departementsOuverts =
    voitUnPerimetre &&
    porteePerimetre === SCOPES.ENTREPRISE &&
    droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);

  const mois = moisValide(parametres.get('mois'))
    ? (parametres.get('mois') as string)
    : moisDuJour();
  const demandes = useListe<DemandeFiche>('/conges/demandes', version);
  // Un compte sans dossier — l'administrateur, souvent — n'a pas de
  // calendrier à lui : il arrive sur le périmètre plutôt que sur un message.
  const sansDossier = demandes.erreur === 'NOT_FOUND';
  const vueParDefaut = sansDossier && voitUnPerimetre ? VUE_PERIMETRE : VUE_MOI;
  const departementsChoisis = departementsOuverts ? lireDepartements(parametres) : [];
  const vueDemandee =
    departementsChoisis.length > 0 ? VUE_PERIMETRE : (parametres.get('vue') ?? vueParDefaut);
  const vue = voitUnPerimetre && vueDemandee !== VUE_MOI ? VUE_PERIMETRE : VUE_MOI;
  const personnel = vue === VUE_MOI;

  const soldes = useListe<SoldeConge>('/moi/soldes', version);
  const aValider = useListe<DemandeEnAttente>(
    valide ? '/conges/demandes/a-valider' : null,
    version,
  );
  const departements = useListe<DepartementFiche>(departementsOuverts ? '/departements' : null, 0);

  function naviguer(modifications: Record<string, string | null>): void {
    const suivants = new URLSearchParams(parametres.toString());
    suivants.delete('envoyee');
    for (const [cle, valeur] of Object.entries(modifications)) {
      if (valeur === null) suivants.delete(cle);
      else suivants.set(cle, valeur);
    }
    const requete = suivants.toString();
    router.replace(requete ? `${chemin}?${requete}` : chemin, { scroll: false });
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t('espace.titre')}</h1>
          <p className="text-muted-foreground text-sm">{t('espace.sousTitre')}</p>
        </div>
        {droits.has(PERMISSIONS.CONGES_DEMANDE_SOUMETTRE) ? (
          <Button asChild>
            <Link href="/conges/nouvelle">
              <Plus aria-hidden="true" />
              {t('mesDemandes.nouvelle')}
            </Link>
          </Button>
        ) : null}
      </header>

      {parametres.get('envoyee') ? (
        <p
          role="status"
          className="bg-success-surface text-success-on-surface border-success/30 rounded-xl border px-4 py-3 text-sm"
        >
          {t('mesDemandes.envoyee')}
        </p>
      ) : null}

      <Cartes
        demandes={sansDossier ? undefined : demandes.chargement ? null : demandes.items}
        soldes={soldes.erreur ? [] : soldes.chargement ? null : soldes.items}
        aValider={valide ? (aValider.chargement ? null : aValider.items.length) : undefined}
      />

      <section
        aria-labelledby="calendrier-titre"
        className={cn(
          'bg-card shadow-card space-y-4 rounded-xl border p-4 sm:p-5',
          personnel ? 'border-primary/30 ring-primary/10 ring-4' : 'border-border-soft',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <EnteteCalendrier
            personnel={personnel}
            titre={
              personnel
                ? t('espace.calendrier.titreMoi')
                : titreDuPerimetre(
                    departementsChoisis,
                    departements.items,
                    libellePerimetre(porteePerimetre, t),
                    t,
                  )
            }
            sousTitre={
              personnel
                ? t('espace.calendrier.sousTitreMoi')
                : supervise
                  ? t('espace.calendrier.sousTitrePresences')
                  : t('espace.calendrier.sousTitreEquipe')
            }
          />
          <NavigationMois mois={mois} changer={(m) => naviguer({ mois: m })} />
        </div>

        {voitUnPerimetre ? (
          <div className="flex flex-wrap items-center gap-2">
            {sansDossier ? null : (
              <fieldset className="bg-muted/70 inline-flex rounded-lg p-1">
                <legend className="sr-only">{t('espace.vue.libelle')}</legend>
                {[
                  { valeur: VUE_MOI, libelle: t('espace.vue.moi'), icone: UserRound },
                  {
                    valeur: VUE_PERIMETRE,
                    libelle: libellePerimetre(porteePerimetre, t),
                    icone: Users,
                  },
                ].map(({ valeur, libelle, icone: Icone }) => (
                  <label
                    key={valeur}
                    className={cn(
                      'has-[:focus-visible]:ring-ring inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium has-[:focus-visible]:ring-2',
                      vue === valeur
                        ? 'bg-card text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <input
                      type="radio"
                      name="conges-vue"
                      value={valeur}
                      checked={vue === valeur}
                      onChange={() =>
                        naviguer({
                          vue: valeur === VUE_MOI ? null : VUE_PERIMETRE,
                          departements: null,
                        })
                      }
                      className="sr-only"
                    />
                    <Icone aria-hidden="true" className="size-4" />
                    {libelle}
                  </label>
                ))}
              </fieldset>
            )}
            {departementsOuverts && departements.items.length > 0 ? (
              <SelecteurDepartements
                departements={departements.items}
                choisis={departementsChoisis}
                changer={(ids) =>
                  naviguer({
                    vue: ids.length > 0 || sansDossier ? VUE_PERIMETRE : parametres.get('vue'),
                    departements: ids.length > 0 ? ids.join(',') : null,
                  })
                }
              />
            ) : null}
          </div>
        ) : null}

        {supervise && !personnel ? <LegendePresences /> : <Legende />}

        {personnel ? (
          <CalendrierPersonnel
            mois={mois}
            demandes={demandes.items}
            chargement={demandes.chargement}
            erreur={demandes.erreur ?? null}
            recharger={recharger}
          />
        ) : supervise ? (
          <CalendrierPresencesVue mois={mois} departementIds={departementsChoisis} />
        ) : (
          <CalendrierPerimetre mois={mois} departementIds={departementsChoisis} version={version} />
        )}
      </section>

      {sansDossier ? null : (
        <Historique demandes={demandes.items} chargement={demandes.chargement} />
      )}
    </div>
  );
}

/**
 * Les départements choisis, lus dans l'URL : `departements=a,b`. L'ancienne
 * forme `vue=departement:<id>` — un lien partagé avant le choix multiple —
 * reste lue, pour qu'un favori ne se transforme pas en vue d'entreprise.
 */
function lireDepartements(parametres: URLSearchParams): string[] {
  const ids = (parametres.get('departements') ?? '').split(',').filter(Boolean);
  const ancienne = parametres.get('vue');
  if (ancienne?.startsWith(PREFIXE_DEPARTEMENT))
    ids.push(ancienne.slice(PREFIXE_DEPARTEMENT.length));
  return [...new Set(ids)].slice(0, DEPARTEMENTS_PAR_CALENDRIER);
}

function titreDuPerimetre(
  choisis: readonly string[],
  departements: readonly DepartementFiche[],
  parDefaut: string,
  t: (cle: string, valeurs?: Record<string, string | number>) => string,
): string {
  const noms = choisis
    .map((id) => departements.find((d) => d.id === id)?.nom)
    .filter((nom): nom is string => nom !== undefined);
  if (noms.length === 0) return parDefaut;
  if (noms.length <= 3) return noms.join(', ');
  return t('espace.calendrier.selectionPlus', {
    noms: noms.slice(0, 2).join(', '),
    nombre: noms.length - 2,
  });
}

/**
 * L'en-tête du calendrier dit **à qui** il appartient avant d'en montrer les
 * jours : mon calendrier porte ma couleur et une icône de personne, celui
 * d'un périmètre une icône d'équipe et un ton neutre. Se tromper de vue
 * ferait annuler sa demande en croyant regarder celle d'un collègue.
 */
function EnteteCalendrier({
  personnel,
  titre,
  sousTitre,
}: {
  personnel: boolean;
  titre: string;
  sousTitre: string;
}): React.JSX.Element {
  const Icone = personnel ? UserRound : Users;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden="true"
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-xl',
          personnel ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
        )}
      >
        <Icone className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 id="calendrier-titre" className="truncate text-base font-semibold">
          {titre}
        </h2>
        <p className="text-muted-foreground truncate text-xs">{sousTitre}</p>
      </div>
    </div>
  );
}

function libellePerimetre(portee: string | undefined, t: (cle: string) => string): string {
  switch (portee) {
    case SCOPES.ENTREPRISE:
      return t('espace.vue.entreprise');
    case SCOPES.DEPARTEMENT:
      return t('espace.vue.monDepartement');
    case SCOPES.SITE:
      return t('espace.vue.monSite');
    default:
      return t('espace.vue.equipe');
  }
}

// ---------------------------------------------------------------------------
// Les cartes
// ---------------------------------------------------------------------------

function Cartes({
  demandes,
  soldes,
  aValider,
}: {
  /** `undefined` : pas de dossier, donc pas de demandes à compter. */
  demandes: readonly DemandeFiche[] | null | undefined;
  soldes: readonly SoldeConge[] | null;
  /** `undefined` : la carte n'existe pas pour cet utilisateur. */
  aValider: number | null | undefined;
}): React.JSX.Element {
  const t = useTranslations('conges.espace.cartes');
  const compte = (statut: StatutDemande): number =>
    (demandes ?? []).filter((d) => d.statut === statut).length;
  const principal = soldes?.[0];

  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {soldes === null || soldes.length > 0 ? (
        <li>
          <Carte icone={Wallet} titre={t('solde.titre')} chargement={soldes === null}>
            {principal ? (
              <>
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {t('solde.jours', { jours: enJours(principal.disponibleDemiJournees) })}
                </p>
                <p className="text-muted-foreground text-xs">{principal.typeCongeLibelle}</p>
                {(soldes ?? []).length > 1 ? (
                  <dl className="border-border-soft mt-3 space-y-1 border-t pt-3 text-sm">
                    {(soldes ?? []).slice(1).map((solde) => (
                      <div key={solde.typeCongeId} className="flex justify-between gap-3">
                        <dt className="text-muted-foreground truncate">{solde.typeCongeLibelle}</dt>
                        <dd className="font-medium tabular-nums">
                          {t('solde.jours', { jours: enJours(solde.disponibleDemiJournees) })}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </>
            ) : null}
          </Carte>
        </li>
      ) : null}

      {demandes === undefined ? null : (
        <li>
          <Carte icone={Send} titre={t('demandes.titre')} chargement={demandes === null}>
            <dl className="grid grid-cols-3 gap-2">
              {(['EN_ATTENTE', 'VALIDEE', 'REFUSEE'] as const).map((statut) => (
                <div key={statut} className="space-y-1">
                  <dt className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 rounded-full', STYLE_STATUT[statut].point)}
                    />
                    {t(`demandes.${statut.toLowerCase()}`)}
                  </dt>
                  <dd className="text-2xl font-semibold tabular-nums">{compte(statut)}</dd>
                </div>
              ))}
            </dl>
          </Carte>
        </li>
      )}

      {aValider !== undefined ? (
        <li>
          <Carte icone={Inbox} titre={t('aValider.titre')} chargement={aValider === null}>
            <p className="text-3xl font-semibold tracking-tight tabular-nums">{aValider ?? 0}</p>
            <Link
              href="/conges/equipe"
              className="text-primary mt-2 inline-block text-sm font-medium hover:underline"
            >
              {t('aValider.lien')}
            </Link>
          </Carte>
        </li>
      ) : null}
    </ul>
  );
}

function Carte({
  icone: Icone,
  titre,
  chargement,
  children,
}: {
  icone: LucideIcon;
  titre: string;
  chargement: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="bg-card shadow-card border-border-soft flex h-full flex-col gap-2 rounded-xl border p-5">
      <h2 className="text-muted-foreground flex items-center gap-2 text-sm font-medium">
        <span
          aria-hidden="true"
          className="bg-primary-surface text-primary-on-surface grid size-8 place-items-center rounded-lg"
        >
          <Icone className="size-4" />
        </span>
        {titre}
      </h2>
      {chargement ? <Skeleton className="h-10 w-24" /> : children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Mois, légende, grille
// ---------------------------------------------------------------------------

const LIBELLE_MOIS = new Intl.DateTimeFormat('fr-FR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const DATE_COURTE = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const dateLisible = (iso: string): string => DATE_COURTE.format(new Date(`${iso}T00:00:00Z`));

function NavigationMois({
  mois,
  changer,
}: {
  mois: string;
  changer: (mois: string) => void;
}): React.JSX.Element {
  const t = useTranslations('conges.espace.calendrier');
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="outline"
        size="icon"
        className="size-9"
        aria-label={t('precedent')}
        onClick={() => changer(decalerMois(mois, -1))}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <p
        aria-live="polite"
        className="min-w-36 text-center text-sm font-semibold capitalize tabular-nums"
      >
        {LIBELLE_MOIS.format(new Date(`${mois}-01T00:00:00Z`))}
      </p>
      <Button
        variant="outline"
        size="icon"
        className="size-9"
        aria-label={t('suivant')}
        onClick={() => changer(decalerMois(mois, 1))}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="sm" onClick={() => changer(moisDuJour())}>
        {t('aujourdhui')}
      </Button>
    </div>
  );
}

function Legende(): React.JSX.Element {
  const t = useTranslations('conges');
  return (
    <ul className="text-muted-foreground flex flex-wrap gap-4 text-xs">
      {STATUTS_AFFICHES.map((statut) => (
        <li key={statut} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn('size-2.5 rounded-full', STYLE_STATUT[statut].point)}
          />
          {t(`mesDemandes.statuts.${statut.toLowerCase()}`)}
        </li>
      ))}
    </ul>
  );
}

/**
 * La grille d'un mois : sept colonnes du lundi au dimanche. Chaque case
 * reçoit son contenu de l'appelant ; la grille ne sait rien des congés.
 */
function GrilleMois({
  mois,
  contenu,
  ferie,
  marque,
  teinte,
}: {
  mois: string;
  contenu: (jour: CaseJour) => React.ReactNode;
  ferie?: (date: string) => string | null;
  marque?: (date: string) => string | null;
  /** Classes du fond d'une case — mon calendrier peint le jour entier. */
  teinte?: (date: string) => string | null;
}): React.JSX.Element {
  const t = useTranslations('conges.espace.calendrier');
  const aujourdhui = jourDuJour();
  const jours = t.raw('joursCourts') as string[];

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[42rem] table-fixed border-separate border-spacing-1">
        <caption className="sr-only">
          {t('legende', { mois: LIBELLE_MOIS.format(new Date(`${mois}-01T00:00:00Z`)) })}
        </caption>
        <thead>
          <tr>
            {jours.map((jour) => (
              <th
                key={jour}
                scope="col"
                className="text-muted-foreground pb-1 text-left text-xs font-medium"
              >
                {jour}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {semainesDuMois(mois).map((semaine) => (
            <tr key={semaine[0]?.date}>
              {semaine.map((jour, rang) => {
                const libelleFerie = ferie?.(jour.date) ?? null;
                const mention = marque?.(jour.date) ?? null;
                const weekEnd = rang >= 5;
                return (
                  <td
                    key={jour.date}
                    className={cn(
                      'border-border-soft h-28 rounded-lg border p-1.5 align-top',
                      !jour.dansLeMois && 'opacity-45',
                      (weekEnd || libelleFerie) && 'bg-muted/50',
                      jour.dansLeMois && teinte?.(jour.date),
                    )}
                  >
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span
                        className={cn(
                          'grid size-6 place-items-center rounded-full text-xs tabular-nums',
                          jour.date === aujourdhui
                            ? 'bg-primary text-primary-foreground font-semibold'
                            : 'text-muted-foreground',
                        )}
                        {...(jour.date === aujourdhui ? { 'aria-current': 'date' as const } : {})}
                      >
                        {Number(jour.date.slice(8))}
                      </span>
                      {mention ? (
                        <span className="bg-warning-surface text-warning-on-surface truncate rounded px-1 text-[0.625rem] font-medium">
                          {mention}
                        </span>
                      ) : null}
                    </div>
                    {libelleFerie ? (
                      <p className="text-muted-foreground mb-1 truncate text-[0.6875rem] italic">
                        {libelleFerie}
                      </p>
                    ) : null}
                    <div className="space-y-1">{contenu(jour)}</div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pastille({
  statut,
  libelle,
  nomAccessible,
  onClick,
  icone: Icone,
}: {
  statut: StatutDemande;
  libelle: string;
  nomAccessible: string;
  onClick: () => void;
  icone?: LucideIcon | undefined;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={nomAccessible}
      title={nomAccessible}
      className={cn(
        'block w-full truncate rounded-md border px-1.5 py-0.5 text-left text-[0.6875rem] font-medium transition-opacity hover:opacity-80',
        STYLE_STATUT[statut].pastille,
        Icone && 'flex items-center gap-1 py-1 shadow-sm',
      )}
    >
      {Icone ? <Icone aria-hidden="true" className="size-3 shrink-0" /> : null}
      <span className="truncate">{libelle}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Mon calendrier
// ---------------------------------------------------------------------------

/**
 * Mon calendrier peint **le jour entier** de la couleur de son statut, là où
 * celui d'un périmètre ne pose que des pastilles nominatives : on reconnaît
 * le sien au premier coup d'œil. Un jour couvert par deux demandes prend la
 * couleur de la plus engageante — une absence accordée prime sur une
 * demande en attente, qui prime sur un refus.
 */
const PRIORITE_TEINTE: readonly StatutDemande[] = ['VALIDEE', 'EN_ATTENTE', 'REFUSEE'];

const TEINTE_STATUT: Readonly<Partial<Record<StatutDemande, string>>> = {
  VALIDEE: 'bg-success-surface/70 border-success/30',
  EN_ATTENTE: 'bg-pending-surface/70 border-pending/30',
  REFUSEE: 'bg-destructive-surface/50 border-destructive/25',
};

/** Le statut se dit aussi par une forme, pas seulement par une couleur. */
const ICONE_STATUT: Readonly<Partial<Record<StatutDemande, LucideIcon>>> = {
  VALIDEE: CheckCircle2,
  EN_ATTENTE: Clock,
  REFUSEE: XCircle,
};

function CalendrierPersonnel({
  mois,
  demandes,
  chargement,
  erreur,
  recharger,
}: {
  mois: string;
  demandes: readonly DemandeFiche[];
  chargement: boolean;
  erreur: string | null;
  recharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const droits = usePermissions();
  const [ouverte, setOuverte] = React.useState<string | null>(null);
  // Les jours fériés viennent de mon calendrier (`HRP-072`) ; sans ce droit,
  // la grille s'en passe plutôt que d'échouer.
  const calendrier = useRessource<MonCalendrier>(
    droits.has(PERMISSIONS.CONGES_CALENDRIER_CONSULTER) ? `/moi/calendrier?mois=${mois}` : null,
    0,
  );

  if (chargement) return <Skeleton className="h-96 rounded-xl" />;
  if (erreur) {
    return (
      <p className="text-muted-foreground text-sm">
        {erreur === 'NOT_FOUND' ? t('espace.calendrier.sansDossier') : tErreurs(erreur)}
      </p>
    );
  }

  const affichees = demandes.filter((d) => STATUTS_AFFICHES.includes(d.statut));
  const feries = new Map((calendrier.valeur?.joursFeries ?? []).map((f) => [f.date, f.libelle]));

  return (
    <>
      <GrilleMois
        mois={mois}
        ferie={(date) => feries.get(date) ?? null}
        teinte={(date) => {
          const statut = PRIORITE_TEINTE.find((s) =>
            affichees.some((d) => d.statut === s && couvre(d, date)),
          );
          return statut ? (TEINTE_STATUT[statut] ?? null) : null;
        }}
        contenu={(jour) =>
          affichees
            .filter((d) => couvre(d, jour.date))
            .map((d) => (
              <Pastille
                key={d.id}
                icone={ICONE_STATUT[d.statut]}
                statut={d.statut}
                libelle={d.typeLibelle}
                nomAccessible={t('espace.calendrier.pastille', {
                  type: d.typeLibelle,
                  statut: t(`mesDemandes.statuts.${d.statut.toLowerCase()}`),
                  debut: dateLisible(d.debut),
                  fin: dateLisible(d.fin),
                })}
                onClick={() => setOuverte(d.id)}
              />
            ))
        }
      />
      {ouverte ? (
        <DialogueMaDemande
          demandeId={ouverte}
          fermer={() => setOuverte(null)}
          apresAnnulation={() => {
            setOuverte(null);
            recharger();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Le détail d'une de mes demandes, en surimpression.
 *
 * **Le serveur dit si l'annulation est ouverte** (`annulation.autorise`,
 * `HRP-064`) : l'écran ne rejoue pas la règle. Le bouton n'est proposé que
 * sur une demande **en attente** — une absence accordée s'annule auprès des
 * RH, et la fiche complète l'explique.
 */
function DialogueMaDemande({
  demandeId,
  fermer,
  apresAnnulation,
}: {
  demandeId: string;
  fermer: () => void;
  apresAnnulation: () => void;
}): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const detail = useRessource<DemandeDetail>(`/conges/demandes/${demandeId}`, 0);
  const [confirmer, setConfirmer] = React.useState(false);
  const [enCours, setEnCours] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);

  async function annuler(): Promise<void> {
    setEnCours(true);
    setErreur(null);
    try {
      await apiFetch(`/conges/demandes/${demandeId}/annuler`, { method: 'POST', body: {} });
      apresAnnulation();
    } catch (cause) {
      setErreur(messageDErreur(cause, t, tErreurs));
    } finally {
      setEnCours(false);
    }
  }

  const d = detail.valeur;
  const annulable = d !== undefined && d.statut === 'EN_ATTENTE' && d.annulation.autorise;

  return (
    <Dialog open onOpenChange={(ouvert) => (ouvert ? undefined : fermer())}>
      <DialogContent closeLabel={t('espace.dialogue.fermer')}>
        <DialogHeader>
          <DialogTitle>{d ? d.typeLibelle : t('espace.dialogue.titre')}</DialogTitle>
          <DialogDescription>
            {d
              ? t('espace.dialogue.periode', {
                  debut: dateLisible(d.debut),
                  fin: dateLisible(d.fin),
                })
              : null}
          </DialogDescription>
        </DialogHeader>

        {detail.erreur ? <p role="alert">{tErreurs(detail.erreur)}</p> : null}
        {!d && !detail.erreur ? <Skeleton className="h-32" /> : null}

        {d ? (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <Ligne terme={t('mesDemandes.colonnes.statut')}>
              <Statut statut={d.statut} />
            </Ligne>
            <Ligne terme={t('mesDemandes.colonnes.jours')}>{enJours(d.demiJournees)}</Ligne>
            <Ligne terme={t('espace.dialogue.soumiseLe')}>
              {dateLisible(d.soumiseLe.slice(0, 10))}
            </Ligne>
            {d.decision ? (
              <Ligne terme={t('espace.dialogue.decision')}>
                {d.decision.parNom
                  ? t('espace.dialogue.decidePar', {
                      nom: d.decision.parNom,
                      le: dateLisible(d.decision.le.slice(0, 10)),
                    })
                  : dateLisible(d.decision.le.slice(0, 10))}
              </Ligne>
            ) : null}
            {d.motif ? (
              <Ligne terme={t('espace.dialogue.commentaire')} large>
                {d.motif}
              </Ligne>
            ) : null}
            {d.decision?.motif ? (
              <Ligne terme={t('espace.dialogue.motifDecision')} large>
                {d.decision.motif}
              </Ligne>
            ) : null}
          </dl>
        ) : null}

        {erreur ? (
          <p role="alert" className="text-destructive-on-surface mt-4 text-sm">
            {erreur}
          </p>
        ) : null}

        <DialogFooter>
          <Button asChild variant="ghost">
            <Link href={`/conges/${demandeId}`}>{t('espace.dialogue.ficheComplete')}</Link>
          </Button>
          {annulable && !confirmer ? (
            <Button variant="outline" onClick={() => setConfirmer(true)}>
              {t('espace.dialogue.annuler')}
            </Button>
          ) : null}
          {annulable && confirmer ? (
            <Button variant="destructive" disabled={enCours} onClick={() => void annuler()}>
              {t('espace.dialogue.confirmerAnnulation')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Ligne({
  terme,
  large = false,
  children,
}: {
  terme: string;
  large?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={cn('space-y-0.5', large && 'col-span-2')}>
      <dt className="text-muted-foreground text-xs">{terme}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </div>
  );
}

function Statut({ statut }: { statut: StatutDemande }): React.JSX.Element {
  const t = useTranslations('conges');
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
        STYLE_STATUT[statut].pastille,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('size-1.5 rounded-full', STYLE_STATUT[statut].point)}
      />
      {t(`mesDemandes.statuts.${statut.toLowerCase()}`)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Le calendrier d'un périmètre
// ---------------------------------------------------------------------------

function CalendrierPerimetre({
  mois,
  departementIds,
  version,
}: {
  mois: string;
  departementIds: readonly string[];
  version: number;
}): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const [ouverte, setOuverte] = React.useState<AbsenceCalendrier | null>(null);

  const requete = new URLSearchParams({ mois });
  for (const id of departementIds) requete.append('departementId', id);
  const calendrier = useRessource<CalendrierEquipe>(
    `/conges/calendrier?${requete.toString()}`,
    version,
  );

  if (calendrier.erreur) {
    return (
      <p role="alert" className="text-muted-foreground text-sm">
        {calendrier.erreur === 'NOT_FOUND'
          ? t('espace.calendrier.horsPerimetre')
          : tErreurs(calendrier.erreur)}
      </p>
    );
  }
  if (!calendrier.valeur) return <Skeleton className="h-96 rounded-xl" />;

  const vue = calendrier.valeur;
  const parJour = new Map(vue.jours.map((j) => [j.date, j]));
  const absences = vue.absences.filter((a) => STATUTS_AFFICHES.includes(a.statut));
  const MAX_PAR_CASE = 3;

  return (
    <>
      <p className="text-muted-foreground text-xs">
        {t('espace.calendrier.effectif', { effectif: vue.effectif, absences: absences.length })}
      </p>
      <GrilleMois
        mois={mois}
        ferie={(date) => parJour.get(date)?.ferie ?? null}
        marque={(date) => (parJour.get(date)?.tendu ? t('espace.calendrier.tendu') : null)}
        contenu={(jour) => {
          const du = absences.filter((a) => couvre(a, jour.date));
          return (
            <>
              {du.slice(0, MAX_PAR_CASE).map((a) => (
                <Pastille
                  key={a.demandeId}
                  statut={a.statut}
                  libelle={a.nom}
                  nomAccessible={t('espace.calendrier.pastilleEquipe', {
                    nom: a.nom,
                    type: a.typeLibelle,
                    statut: t(`mesDemandes.statuts.${a.statut.toLowerCase()}`),
                    debut: dateLisible(a.debut),
                    fin: dateLisible(a.fin),
                  })}
                  onClick={() => setOuverte(a)}
                />
              ))}
              {du.length > MAX_PAR_CASE ? (
                <p className="text-muted-foreground px-1 text-[0.6875rem]">
                  {t('espace.calendrier.autres', { nombre: du.length - MAX_PAR_CASE })}
                </p>
              ) : null}
            </>
          );
        }}
      />
      {vue.absences.length === 0 ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <CalendarDays aria-hidden="true" className="size-4" />
          {t('espace.calendrier.aucuneAbsence')}
        </p>
      ) : null}
      {ouverte ? (
        <Dialog open onOpenChange={(o) => (o ? undefined : setOuverte(null))}>
          <DialogContent closeLabel={t('espace.dialogue.fermer')}>
            <DialogHeader>
              <DialogTitle>{ouverte.nom}</DialogTitle>
              <DialogDescription>
                {t('espace.dialogue.periode', {
                  debut: dateLisible(ouverte.debut),
                  fin: dateLisible(ouverte.fin),
                })}
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <Ligne terme={t('mesDemandes.colonnes.type')}>{ouverte.typeLibelle}</Ligne>
              <Ligne terme={t('mesDemandes.colonnes.statut')}>
                <Statut statut={ouverte.statut} />
              </Ligne>
            </dl>
            <DialogFooter>
              <Button asChild>
                <Link href={`/conges/${ouverte.demandeId}`}>
                  {ouverte.statut === 'EN_ATTENTE'
                    ? t('espace.dialogue.traiter')
                    : t('espace.dialogue.ficheComplete')}
                </Link>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Le calendrier de l'administration — qui est absent, sans la demande
// ---------------------------------------------------------------------------

function LegendePresences(): React.JSX.Element {
  const t = useTranslations('conges.espace.presences');
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
      <span
        aria-hidden="true"
        className={cn('size-2.5 rounded-full', STYLE_STATUT.VALIDEE.point)}
      />
      {t('legende')}
    </p>
  );
}

/**
 * La même grille que celle des valideurs, alimentée par
 * `/conges/calendrier/presences` : seules les absences accordées, sans type
 * ni lien vers la demande — il n'y a rien à décider ici.
 */
function CalendrierPresencesVue({
  mois,
  departementIds,
}: {
  mois: string;
  departementIds: readonly string[];
}): React.JSX.Element {
  const t = useTranslations('conges');
  const tErreurs = useTranslations('erreurs');
  const [ouverte, setOuverte] = React.useState<AbsencePresence | null>(null);

  const requete = new URLSearchParams({ mois });
  for (const id of departementIds) requete.append('departementId', id);
  const calendrier = useRessource<CalendrierPresences>(
    `/conges/calendrier/presences?${requete.toString()}`,
    0,
  );

  if (calendrier.erreur) {
    return (
      <p role="alert" className="text-muted-foreground text-sm">
        {calendrier.erreur === 'NOT_FOUND'
          ? t('espace.calendrier.horsPerimetre')
          : tErreurs(calendrier.erreur)}
      </p>
    );
  }
  if (!calendrier.valeur) return <Skeleton className="h-96 rounded-xl" />;

  const vue = calendrier.valeur;
  const parJour = new Map(vue.jours.map((j) => [j.date, j]));
  const MAX_PAR_CASE = 3;

  return (
    <>
      <p className="text-muted-foreground text-xs">
        {t('espace.calendrier.effectif', { effectif: vue.effectif, absences: vue.absences.length })}
      </p>
      <GrilleMois
        mois={mois}
        ferie={(date) => parJour.get(date)?.ferie ?? null}
        marque={(date) => (parJour.get(date)?.tendu ? t('espace.calendrier.tendu') : null)}
        contenu={(jour) => {
          const du = vue.absences.filter((a) => couvre(a, jour.date));
          return (
            <>
              {du.slice(0, MAX_PAR_CASE).map((a) => (
                <Pastille
                  key={`${a.employeId}-${a.debut}`}
                  statut="VALIDEE"
                  libelle={a.nom}
                  nomAccessible={t('espace.presences.pastille', {
                    nom: a.nom,
                    debut: dateLisible(a.debut),
                    fin: dateLisible(a.fin),
                  })}
                  onClick={() => setOuverte(a)}
                />
              ))}
              {du.length > MAX_PAR_CASE ? (
                <p className="text-muted-foreground px-1 text-[0.6875rem]">
                  {t('espace.calendrier.autres', { nombre: du.length - MAX_PAR_CASE })}
                </p>
              ) : null}
            </>
          );
        }}
      />
      {vue.absences.length === 0 ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <CalendarDays aria-hidden="true" className="size-4" />
          {t('espace.calendrier.aucuneAbsence')}
        </p>
      ) : null}
      {ouverte ? (
        <Dialog open onOpenChange={(o) => (o ? undefined : setOuverte(null))}>
          <DialogContent closeLabel={t('espace.dialogue.fermer')}>
            <DialogHeader>
              <DialogTitle>{ouverte.nom}</DialogTitle>
              <DialogDescription>
                {t('espace.dialogue.periode', {
                  debut: dateLisible(ouverte.debut),
                  fin: dateLisible(ouverte.fin),
                })}
              </DialogDescription>
            </DialogHeader>
            <p className="text-muted-foreground text-sm">{t('espace.presences.detail')}</p>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Historique
// ---------------------------------------------------------------------------

function Historique({
  demandes,
  chargement,
}: {
  demandes: readonly DemandeFiche[];
  chargement: boolean;
}): React.JSX.Element | null {
  const t = useTranslations('conges');
  if (chargement) return null;

  return (
    <section
      aria-labelledby="historique-titre"
      className="bg-card shadow-card border-border-soft rounded-xl border p-4 sm:p-5"
    >
      <h2 id="historique-titre" className="mb-3 text-base font-semibold">
        {t('mesDemandes.titre')}
      </h2>
      {demandes.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('mesDemandes.aucune')}</p>
      ) : (
        <ul className="divide-border-soft divide-y">
          {demandes.map((demande) => (
            <li key={demande.id}>
              <Link
                href={`/conges/${demande.id}`}
                className="hover:bg-muted/60 -mx-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-2 py-2.5"
              >
                <span className="min-w-40 flex-1 text-sm font-medium">{demande.typeLibelle}</span>
                <span className="text-muted-foreground text-sm">
                  {t('mesDemandes.periode', {
                    debut: dateLisible(demande.debut),
                    fin: dateLisible(demande.fin),
                  })}
                </span>
                <span className="text-muted-foreground w-16 text-sm tabular-nums">
                  {t('espace.jours', { jours: enJours(demande.demiJournees) })}
                </span>
                <Statut statut={demande.statut} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

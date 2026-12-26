'use client';

import {
  PERMISSIONS,
  type AbsencePresence,
  type CalendrierEquipe,
  type CalendrierPresences,
  type CodeIndicateur,
  type LigneIndicateur,
  type ResultatIndicateur,
  type TableauDeBord,
  type UniteIndicateur,
} from '@hrp/shared';
import {
  AlarmClock,
  ArrowUpRight,
  Building2,
  CalendarClock,
  CalendarDays,
  FileWarning,
  Hourglass,
  Inbox,
  Plane,
  Repeat,
  UserMinus,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { couvre, decalerMois, jourDuJour } from '@/components/conges/mois';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * Vue d'ensemble de l'entreprise sur le tableau de bord `PLT-DSH-001`.
 *
 * **Elle ne calcule rien** : tous les chiffres viennent du moteur de
 * reporting (`HRP-095`) par l'endpoint du tableau de bord analytique
 * (`HRP-096`), en **un appel**. Le registre d'indicateurs est la seule
 * définition d'un effectif ou d'un turnover (`RG-REP-01`) ; un chiffre
 * recomposé ici en aurait été une seconde.
 *
 * **La porte est choisie par les droits**, comme `REP-DSH-001` : les RH lisent
 * l'entreprise, un manager son équipe — la portée de la permission déclarée
 * par la route fait le reste (`HRP-017`). Sans aucune des deux, la vue n'est
 * pas rendue du tout.
 *
 * **Ce qui n'est pas rendu par le serveur ne s'affiche pas** : une carte dont
 * l'indicateur manque (permission supplémentaire absente) disparaît, une
 * carte masquée par le seuil de ré-identification le dit. Le mode de travail
 * (bureau / télétravail) n'existe pas dans le modèle et n'est donc pas montré.
 *
 * Les dessins sont `aria-hidden` : le libellé et la valeur, écrits à côté,
 * portent l'information (`HRP-054`, `HRP-096`, `CA-8`).
 */
export function VueEnsemble(): React.JSX.Element | null {
  const droits = usePermissions();
  const porte = droits.has(PERMISSIONS.RAPPORTS_RH_CONSULTER)
    ? '/rapports'
    : droits.has(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
      ? '/rapports/equipe'
      : null;

  if (porte === null) return null;
  return <VueEnsembleChargee porte={porte} equipe={porte === '/rapports/equipe'} />;
}

/** Du premier jour du mois — ou de l'année — à aujourd'hui. */
function jusquAujourdhui(depuis: 'mois' | 'annee'): string {
  const fin = jourDuJour();
  const debut = depuis === 'mois' ? `${fin.slice(0, 7)}-01` : `${fin.slice(0, 4)}-01-01`;
  return new URLSearchParams({ debut, fin }).toString();
}

function VueEnsembleChargee({
  porte,
  equipe,
}: {
  porte: string;
  equipe: boolean;
}): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const tErreurs = useTranslations('erreurs');
  const requete = React.useMemo(() => jusquAujourdhui('mois'), []);
  const bord = useRessource<TableauDeBord>(`${porte}/tableau-de-bord?${requete}`, 0);

  if (bord.erreur) {
    return (
      <p
        role="alert"
        className="border-destructive/30 bg-destructive-surface text-destructive-on-surface rounded-xl border px-4 py-3 text-sm"
      >
        {tErreurs(bord.erreur)}
      </p>
    );
  }

  if (!bord.valeur) {
    return (
      <div aria-busy="true" className="space-y-4">
        <p role="status" className="sr-only">
          {t('chargement')}
        </p>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((rang) => (
            <Skeleton key={rang} className="h-32 rounded-xl" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-72 rounded-xl lg:col-span-2" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      </div>
    );
  }

  return <Contenu bord={bord.valeur} porte={porte} equipe={equipe} requete={requete} />;
}

type Index = Partial<Record<CodeIndicateur, ResultatIndicateur>>;

function Contenu({
  bord,
  porte,
  equipe,
  requete,
}: {
  bord: TableauDeBord;
  porte: string;
  equipe: boolean;
  requete: string;
}): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const index: Index = Object.fromEntries(
    bord.sections.flatMap((s) => s.indicateurs).map((i) => [i.code, i]),
  );
  // `depuis=accueil` : le détail ramène ici et non vers `/rapports`.
  const lien = (code: CodeIndicateur): string => `/rapports/${code}?${requete}&depuis=accueil`;

  const kpis: { code: CodeIndicateur; icone: LucideIcon; ton: Ton; legende: string }[] = [
    { code: 'effectif', icone: Users, ton: 'chart-1', legende: t('aCeJour') },
    { code: 'absents_aujourdhui', icone: Plane, ton: 'chart-2', legende: t('aujourdhui') },
    { code: 'entrees', icone: UserPlus, ton: 'chart-3', legende: t('ceMois') },
    { code: 'sorties', icone: UserMinus, ton: 'chart-5', legende: t('ceMois') },
    { code: 'turnover', icone: Repeat, ton: 'chart-4', legende: t('ceMois') },
  ];
  const kpisPresents = kpis.filter((k) => index[k.code]);

  const alertes: { code: CodeIndicateur; icone: LucideIcon }[] = [
    { code: 'demandes_en_attente', icone: Inbox },
    { code: 'absences_a_venir', icone: CalendarClock },
    { code: 'documents_expirant', icone: FileWarning },
    { code: 'evaluations_en_retard', icone: AlarmClock },
  ];
  const alertesPresentes = alertes.filter((a) => index[a.code]);

  const repartition = index.repartition_departement;
  const presence =
    index.effectif && index.absents_aujourdhui
      ? { effectif: index.effectif, absents: index.absents_aujourdhui }
      : null;

  return (
    <div className="space-y-6">
      <h2 className="sr-only">{equipe ? t('titreEquipe') : t('titre')}</h2>

      {kpisPresents.length > 0 ? (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          {kpisPresents.map(({ code, icone, ton, legende }) => (
            <li key={code}>
              <TuileKpi
                indicateur={index[code] as ResultatIndicateur}
                icone={icone}
                ton={ton}
                legende={legende}
                href={lien(code)}
              />
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {repartition ? (
          <Panneau
            titre={t('parDepartement')}
            sousTitre={t('parDepartementDetail', { population: bord.population })}
            href={lien('repartition_departement')}
            className="lg:col-span-2"
            icone={Building2}
          >
            <BarresDepartements indicateur={repartition} />
          </Panneau>
        ) : null}

        {presence ? (
          <Panneau
            titre={t('presence')}
            sousTitre={t('presenceDetail')}
            href={lien('absents_aujourdhui')}
          >
            <AnneauPresence effectif={presence.effectif} absents={presence.absents} />
          </Panneau>
        ) : null}

        {alertesPresentes.length > 0 ? (
          <Panneau titre={t('aSurveiller')} sousTitre={t('aSurveillerDetail')}>
            <ul className="divide-border-soft -my-2 divide-y">
              {alertesPresentes.map(({ code, icone }) => (
                <li key={code}>
                  <LigneAlerte
                    indicateur={index[code] as ResultatIndicateur}
                    icone={icone}
                    href={lien(code)}
                  />
                </li>
              ))}
            </ul>
          </Panneau>
        ) : null}

        <AbsencesDeLaSemaine />

        {index.completion_evaluations || index.distribution_scores ? (
          <Performance porte={porte} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Les évaluations se lisent sur l'année : une campagne porte sur un trimestre
 * ou un exercice, et le mois en cours n'en montrerait presque jamais.
 */
function Performance({ porte }: { porte: string }): React.JSX.Element | null {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const requete = React.useMemo(() => jusquAujourdhui('annee'), []);
  const bord = useRessource<TableauDeBord>(`${porte}/tableau-de-bord?${requete}`, 0);
  const lire = (code: CodeIndicateur): ResultatIndicateur | undefined =>
    bord.valeur?.sections.flatMap((s) => s.indicateurs).find((i) => i.code === code);
  const completion = lire('completion_evaluations');
  const distribution = lire('distribution_scores');

  if (!completion && !distribution) return null;
  return (
    <Panneau
      titre={t('performance')}
      sousTitre={t('depuisJanvier')}
      href={`/rapports/${completion ? 'completion_evaluations' : 'distribution_scores'}?${requete}&depuis=accueil`}
    >
      <div className="space-y-5">
        {completion ? <JaugeCompletion indicateur={completion} /> : null}
        {distribution ? <Colonnes indicateur={distribution} /> : null}
      </div>
    </Panneau>
  );
}

// ---------------------------------------------------------------------------
// Mise en forme des valeurs
// ---------------------------------------------------------------------------

const NOMBRE = new Intl.NumberFormat('fr-FR');
const DECIMAL = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

/** L'unité dit comment lire l'entier — même table que `rapports/commun`. */
function formaterValeur(
  valeur: number,
  unite: UniteIndicateur,
  t: (cle: string, params?: Record<string, string>) => string,
): string {
  switch (unite) {
    case 'CENTIEMES_POURCENT':
      return t('unites.pourcent', { valeur: DECIMAL.format(valeur / 100) });
    case 'CENTIEMES_JOUR':
      return t('unites.jours', { valeur: DECIMAL.format(valeur / 100) });
    case 'CENTIEMES_DEMI_JOURNEE':
      return t('unites.jours', { valeur: DECIMAL.format(valeur / 200) });
    case 'PERSONNES':
    case 'ABSENCES':
    case 'DOCUMENTS':
    case 'EVALUATIONS':
    case 'DEMANDES':
      return NOMBRE.format(valeur);
  }
}

function Valeur({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  if (indicateur.masque || indicateur.valeur === null) {
    return (
      <span className="text-muted-foreground text-sm font-normal" title={t('masqueDetail')}>
        {indicateur.masque ? t('masque') : t('nonDisponible')}
      </span>
    );
  }
  return <>{formaterValeur(indicateur.valeur, indicateur.unite, t)}</>;
}

// ---------------------------------------------------------------------------
// Briques
// ---------------------------------------------------------------------------

type Ton = 'chart-1' | 'chart-2' | 'chart-3' | 'chart-4' | 'chart-5';

/** Classes complètes et non composées : Tailwind ne voit que le texte littéral. */
const TONS: Readonly<Record<Ton, { fond: string; texte: string; barre: string }>> = {
  'chart-1': { fond: 'bg-chart-1/12', texte: 'text-chart-1', barre: 'bg-chart-1' },
  'chart-2': { fond: 'bg-chart-2/12', texte: 'text-chart-2', barre: 'bg-chart-2' },
  'chart-3': { fond: 'bg-chart-3/12', texte: 'text-chart-3', barre: 'bg-chart-3' },
  'chart-4': { fond: 'bg-chart-4/12', texte: 'text-chart-4', barre: 'bg-chart-4' },
  'chart-5': { fond: 'bg-chart-5/12', texte: 'text-chart-5', barre: 'bg-chart-5' },
};

function TuileKpi({
  indicateur,
  icone: Icone,
  ton,
  legende,
  href,
}: {
  indicateur: ResultatIndicateur;
  icone: LucideIcon;
  ton: Ton;
  legende: string;
  href: string;
}): React.JSX.Element {
  return (
    <Link
      href={href}
      className="bg-card shadow-card border-border-soft hover:border-border group flex h-full flex-col gap-3 rounded-xl border p-5 transition-colors"
    >
      <span className="flex items-center justify-between">
        <span
          aria-hidden="true"
          className={cn('grid size-9 place-items-center rounded-lg', TONS[ton].fond)}
        >
          <Icone className={cn('size-[1.125rem]', TONS[ton].texte)} />
        </span>
        <ArrowUpRight
          aria-hidden="true"
          className="text-muted-foreground size-4 opacity-0 transition-opacity group-hover:opacity-100"
        />
      </span>
      <span className="text-muted-foreground text-sm">{indicateur.libelle}</span>
      <span className="text-3xl font-semibold tracking-tight tabular-nums">
        <Valeur indicateur={indicateur} />
      </span>
      <span className="text-muted-foreground mt-auto text-xs">{legende}</span>
    </Link>
  );
}

function Panneau({
  titre,
  sousTitre,
  href,
  icone: Icone,
  className,
  children,
}: {
  titre: string;
  sousTitre?: string;
  href?: string;
  icone?: LucideIcon;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const id = React.useId();

  return (
    <section
      aria-labelledby={id}
      className={cn(
        'bg-card shadow-card border-border-soft flex flex-col gap-5 rounded-xl border p-5',
        className,
      )}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {Icone ? (
            <span
              aria-hidden="true"
              className="bg-primary-surface text-primary-on-surface grid size-9 place-items-center rounded-lg"
            >
              <Icone className="size-[1.125rem]" />
            </span>
          ) : null}
          <div>
            <h3 id={id} className="text-base font-semibold">
              {titre}
            </h3>
            {sousTitre ? <p className="text-muted-foreground text-xs">{sousTitre}</p> : null}
          </div>
        </div>
        {href ? (
          <Link
            href={href}
            className="text-primary inline-flex shrink-0 items-center gap-1 text-xs font-medium hover:underline"
          >
            <span aria-hidden="true">{t('detail')}</span>
            <span className="sr-only">{t('detailDe', { titre })}</span>
            <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/**
 * Effectif par département : des barres horizontales triées, chaque ligne
 * portant son libellé et sa valeur en texte. Une ligne masquée par le seuil
 * de ré-identification va en queue et le dit — afficher zéro apprendrait
 * qu'elle vaut une à quatre personnes (`HRP-095`).
 */
function BarresDepartements({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const lignes = [...indicateur.series].sort(
    (a, b) => (b.valeur ?? -1) - (a.valeur ?? -1) || a.libelle.localeCompare(b.libelle, 'fr'),
  );
  const maximum = Math.max(1, ...lignes.map((l) => l.valeur ?? 0));

  if (indicateur.masque) {
    return <p className="text-muted-foreground text-sm">{t('masqueDetail')}</p>;
  }
  if (lignes.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('aucunDepartement')}</p>;
  }

  return (
    <ul className="max-h-80 space-y-3 overflow-y-auto pr-1">
      {lignes.map((ligne, rang) => (
        <li key={ligne.cle} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate">{ligne.libelle}</span>
            <span className="shrink-0 font-medium tabular-nums">
              <ValeurLigne ligne={ligne} />
            </span>
          </div>
          <div aria-hidden="true" className="bg-chart-track h-2 overflow-hidden rounded-full">
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-500',
                TONS[TONS_CYCLE[rang % TONS_CYCLE.length] ?? 'chart-1'].barre,
              )}
              style={{ width: `${String(((ligne.valeur ?? 0) / maximum) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

const TONS_CYCLE: readonly Ton[] = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'];

function ValeurLigne({ ligne }: { ligne: LigneIndicateur }): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  if (ligne.masque || ligne.valeur === null) {
    return <span className="text-muted-foreground text-xs font-normal">{t('masque')}</span>;
  }
  return <>{NOMBRE.format(ligne.valeur)}</>;
}

/**
 * Présence du jour : un anneau dont l'arc est la part de l'effectif en
 * congé. Le dessin est un appoint ; les deux chiffres, écrits, viennent tels
 * quels du serveur.
 */
function AnneauPresence({
  effectif,
  absents,
}: {
  effectif: ResultatIndicateur;
  absents: ResultatIndicateur;
}): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const lisible =
    !effectif.masque && !absents.masque && effectif.valeur !== null && absents.valeur !== null;

  if (!lisible) {
    return <p className="text-muted-foreground text-sm">{t('masqueDetail')}</p>;
  }

  const total = effectif.valeur ?? 0;
  const conge = absents.valeur ?? 0;
  const part = total > 0 ? Math.min(1, conge / total) : 0;
  const rayon = 52;
  const circonference = 2 * Math.PI * rayon;

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5">
      <div className="relative size-40">
        <svg aria-hidden="true" viewBox="0 0 120 120" className="size-full -rotate-90">
          <circle
            cx="60"
            cy="60"
            r={rayon}
            fill="none"
            strokeWidth="12"
            className="stroke-chart-1"
          />
          {/* À zéro, le bout arrondi dessinerait un point : rien n'est tracé. */}
          {conge > 0 ? (
            <circle
              cx="60"
              cy="60"
              r={rayon}
              fill="none"
              strokeWidth="12"
              strokeLinecap="round"
              className="stroke-chart-2 transition-[stroke-dasharray] duration-500"
              strokeDasharray={`${String(part * circonference)} ${String(circonference)}`}
            />
          ) : null}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-3xl font-semibold tabular-nums">{NOMBRE.format(conge)}</span>
          <span className="text-muted-foreground text-xs">{t('enConge')}</span>
        </div>
      </div>
      <dl className="grid w-full grid-cols-2 gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="bg-chart-2 size-2.5 rounded-full" />
          <dt className="text-muted-foreground">{absents.libelle}</dt>
          <dd className="ml-auto font-medium tabular-nums">{NOMBRE.format(conge)}</dd>
        </div>
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="bg-chart-1 size-2.5 rounded-full" />
          <dt className="text-muted-foreground">{effectif.libelle}</dt>
          <dd className="ml-auto font-medium tabular-nums">{NOMBRE.format(total)}</dd>
        </div>
      </dl>
    </div>
  );
}

function LigneAlerte({
  indicateur,
  icone: Icone,
  href,
}: {
  indicateur: ResultatIndicateur;
  icone: LucideIcon;
  href: string;
}): React.JSX.Element {
  const actif = !indicateur.masque && (indicateur.valeur ?? 0) > 0;
  return (
    <Link
      href={href}
      className="hover:bg-muted/60 -mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5"
    >
      <span
        aria-hidden="true"
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-lg',
          actif ? 'bg-warning-surface text-warning-on-surface' : 'bg-muted text-muted-foreground',
        )}
      >
        <Icone className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm">{indicateur.libelle}</span>
      <span
        className={cn(
          'rounded-full px-2.5 py-0.5 text-sm font-semibold tabular-nums',
          actif ? 'bg-warning-surface text-warning-on-surface' : 'text-muted-foreground',
        )}
      >
        <Valeur indicateur={indicateur} />
      </span>
    </Link>
  );
}

function JaugeCompletion({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const part =
    indicateur.masque || indicateur.valeur === null ? 0 : Math.min(10000, indicateur.valeur);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground text-sm">{indicateur.libelle}</span>
        <span className="text-xl font-semibold tabular-nums">
          <Valeur indicateur={indicateur} />
        </span>
      </div>
      <div aria-hidden="true" className="bg-chart-track h-2.5 overflow-hidden rounded-full">
        <div
          className="from-chart-1 to-chart-3 h-full rounded-full bg-gradient-to-r"
          style={{ width: `${String(part / 100)}%` }}
        />
      </div>
    </div>
  );
}

/** Distribution des scores : colonnes dessinées, table pour les lecteurs d'écran. */
function Colonnes({ indicateur }: { indicateur: ResultatIndicateur }): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble');
  const maximum = Math.max(1, ...indicateur.series.map((l) => l.valeur ?? 0));

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
        <Hourglass aria-hidden="true" className="size-3.5" />
        {indicateur.libelle}
      </p>
      {indicateur.masque ? (
        <p className="text-muted-foreground text-sm">{t('masqueDetail')}</p>
      ) : (
        <>
          <div aria-hidden="true" className="flex h-24 items-end gap-1">
            {indicateur.series.map((ligne) => (
              <span
                key={ligne.cle}
                className="bg-chart-1/80 block w-full rounded-t-sm"
                style={{
                  height: `${String(Math.max(2, ((ligne.valeur ?? 0) / maximum) * 100))}%`,
                }}
              />
            ))}
          </div>
          <table className="sr-only">
            <caption>{indicateur.libelle}</caption>
            <tbody>
              {indicateur.series.map((ligne) => (
                <tr key={ligne.cle}>
                  <th scope="row">{ligne.libelle}</th>
                  <td>
                    <ValeurLigne ligne={ligne} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Absents des sept prochains jours
// ---------------------------------------------------------------------------

/** Au-delà, la liste renvoie au calendrier plutôt que de s'allonger. */
const ABSENCES_AFFICHEES = 6;

const DATE_JOUR = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const dateCourte = (iso: string): string => DATE_JOUR.format(new Date(`${iso}T00:00:00Z`));

function ajouterJours(iso: string, jours: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + jours);
  return date.toISOString().slice(0, 10);
}

/**
 * Qui est absent aujourd'hui et dans les six jours qui suivent.
 *
 * Remplace deux moyennes (jours d'absence par personne, solde moyen) qui ne
 * servaient aucune décision : ce qu'on vient chercher ici est **qui manque
 * cette semaine**. Les chiffres restent dans les rapports, où ils ont une
 * définition et un détail (`HRP-095`).
 *
 * **Rien n'est recalculé** : la liste lit les calendriers déjà servis, sous
 * leur propre permission — `/conges/calendrier` pour qui valide (sa portée
 * fait la population, `HRP-065`), `/conges/calendrier/presences` pour qui
 * supervise sans valider, qui ne porte ni type ni demande (`RG-CON-05`).
 * Seules les absences **accordées** comptent : une demande encore refusable
 * n'est pas une absence (`HRP-072`). Sans l'une des deux permissions, le
 * panneau n'existe pas.
 */
function AbsencesDeLaSemaine(): React.JSX.Element | null {
  const droits = usePermissions();
  const source = droits.has(PERMISSIONS.CONGES_DEMANDE_VALIDER)
    ? '/conges/calendrier'
    : droits.has(PERMISSIONS.CONGES_CALENDRIER_SUPERVISER)
      ? '/conges/calendrier/presences'
      : null;
  if (source === null) return null;
  return <AbsencesChargees source={source} />;
}

function AbsencesChargees({ source }: { source: string }): React.JSX.Element {
  const t = useTranslations('tableauDeBord.vueEnsemble.absences');
  const tErreurs = useTranslations('erreurs');
  const aujourdhui = React.useMemo(() => jourDuJour(), []);
  const fin = ajouterJours(aujourdhui, 6);
  const mois = aujourdhui.slice(0, 7);
  const moisSuivant = fin.slice(0, 7) !== mois ? decalerMois(mois, 1) : null;

  const premier = useRessource<CalendrierEquipe | CalendrierPresences>(`${source}?mois=${mois}`, 0);
  const second = useRessource<CalendrierEquipe | CalendrierPresences>(
    moisSuivant ? `${source}?mois=${moisSuivant}` : null,
    0,
  );

  const erreur = premier.erreur ?? second.erreur;
  const charge = premier.valeur && (moisSuivant === null || second.valeur);

  let contenu: React.ReactNode;
  if (erreur) {
    contenu = (
      <p role="alert" className="text-muted-foreground text-sm">
        {tErreurs(erreur)}
      </p>
    );
  } else if (!charge) {
    contenu = <Skeleton className="h-40 rounded-lg" />;
  } else {
    const vues = new Map<string, AbsencePresence>();
    for (const calendrier of [premier.valeur, second.valeur]) {
      for (const absence of calendrier?.absences ?? []) {
        if ('statut' in absence && absence.statut !== 'VALIDEE') continue;
        if (absence.fin < aujourdhui || absence.debut > fin) continue;
        const cle = `${absence.employeId}|${absence.debut}|${absence.fin}`;
        vues.set(cle, {
          employeId: absence.employeId,
          nom: absence.nom,
          debut: absence.debut,
          fin: absence.fin,
        });
      }
    }
    const absences = [...vues.values()].sort(
      (a, b) => a.debut.localeCompare(b.debut) || a.nom.localeCompare(b.nom, 'fr'),
    );
    const affichees = absences.slice(0, ABSENCES_AFFICHEES);
    const restantes = absences.length - affichees.length;

    contenu =
      absences.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <div className="space-y-3">
          <ul className="divide-border-soft -my-2 divide-y">
            {affichees.map((absence) => {
              const enCours = couvre(absence, aujourdhui);
              return (
                <li
                  key={`${absence.employeId}|${absence.debut}`}
                  className="flex items-center gap-3 py-2.5"
                >
                  <span
                    aria-hidden="true"
                    className="bg-primary-surface text-primary-on-surface grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold"
                  >
                    {initiales(absence.nom)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{absence.nom}</span>
                    <span className="text-muted-foreground block text-xs">
                      {absence.debut === absence.fin
                        ? t('le', { date: dateCourte(absence.debut) })
                        : t('periode', {
                            debut: dateCourte(absence.debut),
                            fin: dateCourte(absence.fin),
                          })}
                    </span>
                  </span>
                  {enCours ? (
                    <span className="bg-success-surface text-success-on-surface shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium">
                      {t('enCours')}
                    </span>
                  ) : (
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {t('aPartirDu', { date: dateCourte(absence.debut) })}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {restantes > 0 ? (
            <p className="text-muted-foreground text-xs">{t('autres', { nombre: restantes })}</p>
          ) : null}
        </div>
      );
  }

  return (
    <Panneau
      titre={t('titre')}
      sousTitre={t('sousTitre')}
      href="/conges?vue=perimetre"
      icone={CalendarDays}
    >
      {contenu}
    </Panneau>
  );
}

function initiales(nom: string): string {
  return nom
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((mot) => mot.charAt(0).toUpperCase())
    .join('');
}

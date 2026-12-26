'use client';

import {
  DIMENSIONS_PAR_RAPPORT_MAX,
  GRANULARITES_PERIODE,
  INDICATEURS_PAR_RAPPORT_MAX,
  NOM_RAPPORT_MAX,
  PERMISSIONS,
  REFUS_GENERATEUR,
  confirmationRequise,
  dimensionsCompatibles,
  verifierDefinition,
  visualisationsCompatibles,
  type CodeIndicateur,
  type DefinitionRapport,
  type DepartementFiche,
  type DestinatairePartage,
  type DimensionRapport,
  type DomaineCatalogue,
  type DomaineRapport,
  type EstimationRapport,
  type ExecutionRapportVue,
  type GradeFiche,
  type GranularitePeriode,
  type RapportCalcule,
  type RapportComposeVue,
  type RapportsComposes,
  type RefusGenerateur,
  type ReponseCalculRapport,
  type SiteFiche,
  type VisualisationRapport,
} from '@hrp/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { useListe, useRessource, type Traduire } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { Button } from '@/components/ui/button';
import { ApiError, apiFetch, apiTelecharger } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Champ, Selecteur, anneeCourante } from '../commun';
import { RenduRapport } from './rendu-rapport';
import { Input } from '@/components/ui/input';

/**
 * Générateur de rapports configurable (`HRP-132`, `EXI-REP-04`).
 *
 * **Aucune saisie libre** (`CA-7`) : des listes, des cases et des dates —
 * pas un champ où une formule ou une requête pourrait être tapée. Le nom du
 * rapport est le seul texte, et il n'est jamais interprété.
 *
 * **Seul le compatible est proposé** (`CA-1`) : le catalogue vient du
 * serveur, filtré par les droits, et l'écran ne fait que croiser indicateurs
 * et dimensions par les fonctions **partagées** — celles que le schéma
 * applique au serveur (`HRP-076`, `HRP-082`). Une case offerte est une case
 * que le serveur accepte.
 *
 * **Le coût est annoncé avant le calcul** (`CA-6`) par le serveur, qui
 * connaît la taille des axes sous la portée de l'appelant ; la confirmation
 * est exigée là-bas aussi.
 *
 * **La porte est choisie par les droits** (`HRP-096`) : le même rapport,
 * ouvert par un manager, part de `/rapports/equipe/composes` et rend son
 * équipe (`CA-3`).
 */
export function usePorte(): string {
  const droits = usePermissions();
  return droits.has(PERMISSIONS.RAPPORTS_RH_CONSULTER)
    ? '/rapports/composes'
    : '/rapports/equipe/composes';
}

// ---------------------------------------------------------------------------
// La liste
// ---------------------------------------------------------------------------

export function ListeRapportsComposes(): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const porte = usePorte();
  const [version, setVersion] = React.useState(0);
  const donnees = useRessource<RapportsComposes>(porte, version);
  const [executionOuverte, setExecutionOuverte] = React.useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <Link href="/rapports/composes/nouveau" className="text-sm underline">
          {t('nouveau')}
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">{t('explication')}</p>

      {donnees.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {t('chargementEchoue')}
        </p>
      ) : !donnees.valeur ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('chargement')}
        </p>
      ) : (
        <>
          <section aria-labelledby="rapports-composes-liste" className="space-y-2">
            <h2 id="rapports-composes-liste" className="text-base font-semibold">
              {t('enregistres')}
            </h2>
            {donnees.valeur.rapports.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t('aucun')}</p>
            ) : (
              <ul className="space-y-2">
                {donnees.valeur.rapports.map((rapport) => (
                  <li
                    key={rapport.id}
                    className="border-border-soft bg-card shadow-card rounded-xl border p-4 text-sm"
                  >
                    <Link
                      href={`/rapports/composes/${rapport.id}`}
                      className="font-semibold underline"
                    >
                      {rapport.nom}
                    </Link>
                    <p className="text-muted-foreground">
                      {t('auteur', { nom: rapport.createur.nom })}
                      {rapport.createurActif ? '' : ` · ${t('auteurParti')}`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {donnees.valeur.executions.length > 0 ? (
            <section aria-labelledby="rapports-composes-executions" className="space-y-2">
              <h2 id="rapports-composes-executions" className="text-base font-semibold">
                {t('executions.titre')}
              </h2>
              <ul className="space-y-2">
                {donnees.valeur.executions.map((execution) => (
                  <li
                    key={execution.id}
                    className="border-border-soft bg-card shadow-card space-y-1 rounded-xl border p-4 text-sm"
                  >
                    <p>
                      {execution.nom ?? t('executions.sansNom')}
                      {' · '}
                      {/* L'état est un mot, pas une couleur (`HRP-054`). */}
                      <span className="font-medium">
                        {t(`executions.statuts.${execution.statut.toLowerCase()}`)}
                      </span>
                    </p>
                    <p className="text-muted-foreground">
                      {t('executions.demandee', { date: formatDateTime(execution.demandeeLe) })}
                    </p>
                    {execution.statut === 'TERMINEE' ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setExecutionOuverte(execution.id)}
                      >
                        {t('executions.voir')}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <Button type="button" variant="outline" onClick={() => setVersion((v) => v + 1)}>
                {t('executions.actualiser')}
              </Button>
            </section>
          ) : null}

          {executionOuverte ? <ExecutionOuverte id={executionOuverte} /> : null}
        </>
      )}
    </div>
  );
}

function ExecutionOuverte({ id }: { id: string }): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const porte = usePorte();
  const droits = usePermissions();
  const execution = useRessource<ExecutionRapportVue>(`${porte}/executions/${id}`, 0);
  const [refus, setRefus] = React.useState<string | null>(null);

  const exporter = async (): Promise<void> => {
    setRefus(null);
    try {
      await apiTelecharger(`/rapports/composes/executions/${id}/export`, `rapport-compose.csv`);
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  if (!execution.valeur?.rapport) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t('chargement')}
      </p>
    );
  }
  return (
    <section aria-label={t('executions.resultat')} className="space-y-3">
      {porte === '/rapports/composes' && droits.has(PERMISSIONS.RAPPORTS_RH_EXPORTER) ? (
        <Button type="button" variant="outline" onClick={() => void exporter()}>
          {t('exporter')}
        </Button>
      ) : null}
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
      <RenduRapport rapport={execution.valeur.rapport} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Le compositeur
// ---------------------------------------------------------------------------

function definitionVide(domaine: DomaineRapport): DefinitionRapport {
  return {
    version: 1,
    domaine,
    indicateurs: [],
    dimensions: [],
    granularite: null,
    periode: anneeCourante(),
    filtres: {},
    visualisation: 'TABLEAU',
  };
}

export function Compositeur({
  initial,
}: {
  initial?: { id: string; nom: string; definition: DefinitionRapport } | undefined;
}): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const porte = usePorte();
  const droits = usePermissions();
  const router = useRouter();
  const catalogue = useListe<DomaineCatalogue>(`${porte}/catalogue`, 0);

  const [definition, setDefinition] = React.useState<DefinitionRapport | null>(
    initial?.definition ?? null,
  );
  const [nom, setNom] = React.useState(initial?.nom ?? '');
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  // Le premier domaine proposé, une fois le catalogue arrivé.
  const premier = catalogue.items[0]?.code;
  const courante = definition ?? (premier ? definitionVide(premier) : null);

  const litLaStructure = droits.has(PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER);
  const departements = useListe<DepartementFiche>(litLaStructure ? '/departements' : null, 0);
  const sites = useListe<SiteFiche>(litLaStructure ? '/sites' : null, 0);
  const grades = useListe<GradeFiche>(litLaStructure ? '/grades' : null, 0);

  if (catalogue.chargement || !courante) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {catalogue.erreur ? t('aucunDomaine') : t('chargement')}
      </p>
    );
  }

  const changer = (modification: Partial<DefinitionRapport>): void =>
    setDefinition({ ...courante, ...modification });

  const domaine = catalogue.items.find((d) => d.code === courante.domaine);
  const choisis = courante.indicateurs;
  // `CA-1` — les indicateurs qui acceptent les dimensions déjà choisies, et
  // les dimensions communes aux indicateurs déjà choisis.
  const indicateursProposes = (domaine?.indicateurs ?? []).filter(
    (i) => choisis.includes(i.code) || courante.dimensions.every((d) => i.dimensions.includes(d)),
  );
  const dimensionsProposees =
    choisis.length > 0
      ? dimensionsCompatibles(choisis)
      : [...new Set((domaine?.indicateurs ?? []).flatMap((i) => i.dimensions))];
  const visualisations = visualisationsCompatibles(choisis, courante.dimensions);
  const refusLocaux = choisis.length > 0 ? verifierDefinition(courante) : [];
  const valide = choisis.length > 0 && refusLocaux.length === 0;

  const basculerIndicateur = (code: CodeIndicateur): void => {
    const indicateurs = choisis.includes(code)
      ? choisis.filter((c) => c !== code)
      : [...choisis, code].slice(0, INDICATEURS_PAR_RAPPORT_MAX);
    const vis = visualisationsCompatibles(indicateurs, courante.dimensions);
    changer({
      indicateurs,
      visualisation: vis.includes(courante.visualisation) ? courante.visualisation : 'TABLEAU',
    });
  };

  const basculerDimension = (dimension: DimensionRapport): void => {
    const dimensions = courante.dimensions.includes(dimension)
      ? courante.dimensions.filter((d) => d !== dimension)
      : [...courante.dimensions, dimension].slice(0, DIMENSIONS_PAR_RAPPORT_MAX);
    const parPeriode = dimensions.includes('PERIODE');
    const vis = visualisationsCompatibles(choisis, dimensions);
    changer({
      dimensions,
      granularite: parPeriode ? (courante.granularite ?? 'MOIS') : null,
      visualisation: vis.includes(courante.visualisation) ? courante.visualisation : 'TABLEAU',
    });
  };

  const enregistrer = async (): Promise<void> => {
    setRefus(null);
    setEnCours(true);
    try {
      const corps = { nom, definition: courante };
      const vue = initial
        ? await apiFetch<RapportComposeVue>(`/rapports/composes/${initial.id}`, {
            method: 'PUT',
            body: corps,
          })
        : await apiFetch<RapportComposeVue>('/rapports/composes', { method: 'POST', body: corps });
      router.push(`/rapports/composes/${vue.id}`);
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    } finally {
      setEnCours(false);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">
        {initial ? t('titreModifier') : t('titreNouveau')}
      </h1>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t('etapes.domaine')}</legend>
        <div className="flex flex-wrap gap-3">
          {catalogue.items.map((d) => (
            <label key={d.code} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="rapport-domaine"
                checked={courante.domaine === d.code}
                onChange={() =>
                  setDefinition({ ...definitionVide(d.code), periode: courante.periode })
                }
              />
              {t(`domaines.${d.code.toLowerCase()}`)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">
          {t('etapes.indicateurs', { maximum: INDICATEURS_PAR_RAPPORT_MAX })}
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {indicateursProposes.map((i) => (
            <label key={i.code} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={choisis.includes(i.code)}
                onChange={() => basculerIndicateur(i.code)}
              />
              <span>
                {i.libelle}
                <span className="text-muted-foreground block text-xs">{i.definition}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">
          {t('etapes.dimensions', { maximum: DIMENSIONS_PAR_RAPPORT_MAX })}
        </legend>
        <div className="flex flex-wrap gap-3">
          {dimensionsProposees.map((dimension) => (
            <label key={dimension} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={courante.dimensions.includes(dimension)}
                onChange={() => basculerDimension(dimension)}
              />
              {t(`dimensions.${dimension.toLowerCase()}`)}
            </label>
          ))}
        </div>
        {courante.dimensions.includes('PERIODE') ? (
          <Selecteur
            id="rapport-granularite"
            label={t('granularite')}
            valeur={courante.granularite ?? 'MOIS'}
            options={GRANULARITES_PERIODE.map((g) => ({
              id: g,
              nom: t(`granularites.${g.toLowerCase()}`),
            }))}
            tous={t('granularites.mois')}
            changer={(valeur) => changer({ granularite: (valeur || 'MOIS') as GranularitePeriode })}
          />
        ) : null}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t('etapes.filtres')}</legend>
        <div className="flex flex-wrap gap-4">
          <Champ
            id="rapport-debut"
            label={t('debut')}
            type="date"
            valeur={courante.periode.debut}
            changer={(valeur) => changer({ periode: { ...courante.periode, debut: valeur } })}
          />
          <Champ
            id="rapport-fin"
            label={t('fin')}
            type="date"
            valeur={courante.periode.fin}
            changer={(valeur) => changer({ periode: { ...courante.periode, fin: valeur } })}
          />
          {litLaStructure ? (
            <>
              <Selecteur
                id="rapport-departement"
                label={t('dimensions.departement')}
                valeur={courante.filtres.departementId ?? ''}
                options={departements.items.map((d) => ({ id: d.id, nom: d.nom }))}
                tous={t('tous')}
                changer={(valeur) =>
                  changer({ filtres: avecFiltre(courante, 'departementId', valeur || undefined) })
                }
              />
              <Selecteur
                id="rapport-site"
                label={t('dimensions.site')}
                valeur={courante.filtres.siteId ?? ''}
                options={sites.items.map((s) => ({ id: s.id, nom: s.nom }))}
                tous={t('tous')}
                changer={(valeur) =>
                  changer({ filtres: avecFiltre(courante, 'siteId', valeur || undefined) })
                }
              />
              <Selecteur
                id="rapport-grade"
                label={t('dimensions.grade')}
                valeur={
                  courante.filtres.gradeId === null ? SANS_GRADE : (courante.filtres.gradeId ?? '')
                }
                options={[
                  ...grades.items.map((g) => ({ id: g.id, nom: g.nom })),
                  { id: SANS_GRADE, nom: t('sansGrade') },
                ]}
                tous={t('tous')}
                changer={(valeur) =>
                  changer({
                    filtres: avecFiltre(
                      courante,
                      'gradeId',
                      valeur === SANS_GRADE ? null : valeur || undefined,
                    ),
                  })
                }
              />
            </>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t('etapes.visualisation')}</legend>
        <div className="flex flex-wrap gap-3">
          {visualisations.map((v) => (
            <label key={v} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="rapport-visualisation"
                checked={courante.visualisation === v}
                onChange={() => changer({ visualisation: v as VisualisationRapport })}
              />
              {t(`visualisations.${v.toLowerCase()}`)}
            </label>
          ))}
        </div>
      </fieldset>

      {refusLocaux.length > 0 ? (
        <ul role="alert" className="text-destructive list-disc pl-5 text-sm">
          {refusLocaux.map((r) => (
            <li key={`${r.rule}-${JSON.stringify(r.params ?? {})}`}>{t(CLES_REFUS[r.rule])}</li>
          ))}
        </ul>
      ) : null}

      {droits.has(PERMISSIONS.RAPPORTS_COMPOSE_GERER) ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label className="block text-sm font-semibold" htmlFor="rapport-nom">
              {t('nom')}
            </label>
            <Input
              id="rapport-nom"
              maxLength={NOM_RAPPORT_MAX}
              value={nom}
              onChange={(e) => setNom(e.target.value)}
            />
          </div>
          <Button
            type="button"
            disabled={!valide || nom.trim().length === 0 || enCours}
            onClick={() => void enregistrer()}
          >
            {t('enregistrer')}
          </Button>
        </div>
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      {valide ? (
        <Execution
          key={JSON.stringify(courante)}
          estimer={() =>
            apiFetch<EstimationRapport>(`${porte}/estimer`, {
              method: 'POST',
              body: { definition: courante },
            })
          }
          calculer={(confirmation) =>
            apiFetch<ReponseCalculRapport>(`${porte}/calculer`, {
              method: 'POST',
              body: { definition: courante, confirmation },
            })
          }
          automatique={false}
        />
      ) : null}
    </div>
  );
}

const SANS_GRADE = '__sans_grade__';

function avecFiltre(
  definition: DefinitionRapport,
  cle: 'departementId' | 'siteId' | 'gradeId',
  valeur: string | null | undefined,
): DefinitionRapport['filtres'] {
  const filtres = { ...definition.filtres };
  if (valeur === undefined) delete filtres[cle];
  else if (cle === 'gradeId') filtres.gradeId = valeur;
  else if (valeur !== null) filtres[cle] = valeur;
  return filtres;
}

// ---------------------------------------------------------------------------
// L'exécution : estimer, confirmer, calculer ou différer (`CA-6`)
// ---------------------------------------------------------------------------

function Execution({
  estimer,
  calculer,
  automatique,
}: {
  estimer: () => Promise<EstimationRapport>;
  calculer: (confirmation: boolean) => Promise<ReponseCalculRapport>;
  /** À l'ouverture d'un rapport enregistré : calculer tout de suite si c'est immédiat. */
  automatique: boolean;
}): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const porte = usePorte();
  const [estimation, setEstimation] = React.useState<EstimationRapport | null>(null);
  const [rapport, setRapport] = React.useState<RapportCalcule | null>(null);
  const [differee, setDifferee] = React.useState<ExecutionRapportVue | null>(null);
  const [refus, setRefus] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);

  const lancer = React.useCallback(
    async (confirmation: boolean): Promise<void> => {
      setRefus(null);
      setEnCours(true);
      try {
        const reponse = await calculer(confirmation);
        if (reponse.statut === 'CALCULE') setRapport(reponse.rapport);
        else setDifferee(reponse.execution);
      } catch (cause: unknown) {
        setRefus(messageDeRefus(cause, t));
      } finally {
        setEnCours(false);
      }
    },
    [calculer, t],
  );

  const appliquer = React.useCallback(
    async (lue: EstimationRapport): Promise<void> => {
      setRefus(null);
      setRapport(null);
      setEstimation(lue);
      if (!confirmationRequise(lue.cout.niveau) && lue.cout.niveau !== 'REFUSE') {
        await lancer(false);
      }
    },
    [lancer],
  );

  const evaluer = (): void => {
    estimer()
      .then(appliquer)
      .catch((cause: unknown) => setRefus(messageDeRefus(cause, t)));
  };

  React.useEffect(() => {
    if (!automatique) return;
    // L'estimation est demandée au montage ; l'état n'est posé qu'à la
    // réponse. Une seule fois : la clé du composant change avec la définition.
    estimer()
      .then(appliquer)
      .catch((cause: unknown) => setRefus(messageDeRefus(cause, t)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // L'exécution différée se relit toutes les cinq secondes jusqu'à son terme.
  React.useEffect(() => {
    if (!differee || differee.statut === 'TERMINEE' || differee.statut === 'ECHEC') return;
    const minuterie = setInterval(() => {
      void apiFetch<ExecutionRapportVue>(`${porte}/executions/${differee.id}`).then((lue) => {
        setDifferee(lue);
        if (lue.rapport) setRapport(lue.rapport);
      });
    }, 5000);
    return () => clearInterval(minuterie);
  }, [differee, porte]);

  return (
    <section aria-label={t('resultat')} className="space-y-4">
      {!automatique ? (
        <Button type="button" onClick={evaluer} disabled={enCours}>
          {t('calculer')}
        </Button>
      ) : null}

      {estimation && estimation.cout.niveau === 'REFUSE' ? (
        <p role="alert" className="text-destructive text-sm">
          {t('cout.refuse', { calculs: estimation.cout.calculs })}
        </p>
      ) : null}

      {estimation && confirmationRequise(estimation.cout.niveau) && !rapport && !differee ? (
        <div role="alert" className="bg-warning-surface space-y-2 rounded-md p-3 text-sm">
          <p>
            {t(`cout.${estimation.cout.niveau.toLowerCase()}`, {
              cellules: estimation.cout.cellules,
              calculs: estimation.cout.calculs,
            })}
          </p>
          <Button type="button" onClick={() => void lancer(true)} disabled={enCours}>
            {t('cout.confirmer')}
          </Button>
        </div>
      ) : null}

      {enCours ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t('calculEnCours')}
        </p>
      ) : null}

      {differee && !rapport ? (
        <p role="status" className="text-sm">
          {differee.statut === 'ECHEC'
            ? t('executions.echec')
            : t('executions.enFond', { date: formatDateTime(differee.demandeeLe) })}
        </p>
      ) : null}

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      {rapport ? <RenduRapport rapport={rapport} /> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Un rapport enregistré
// ---------------------------------------------------------------------------

export function RapportEnregistre({ id }: { id: string }): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const porte = usePorte();
  const [version, setVersion] = React.useState(0);
  const lu = useRessource<RapportComposeVue>(`${porte}/${id}`, version);
  const [edition, setEdition] = React.useState(false);
  const [partage, setPartage] = React.useState(false);
  const [refus, setRefus] = React.useState<string | null>(null);
  const recharger = (): void => setVersion((v) => v + 1);

  const geste = async (chemin: 'archiver' | 'reprendre'): Promise<void> => {
    setRefus(null);
    try {
      await apiFetch(`/rapports/composes/${id}/${chemin}`, { method: 'POST' });
      recharger();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  const exporter = async (): Promise<void> => {
    setRefus(null);
    try {
      // La confirmation est portée explicitement : le coût a été annoncé à
      // l'ouverture, et l'export la redemande au serveur (`CA-6`).
      await apiTelecharger(
        `/rapports/composes/${id}/export?confirmation=true`,
        'rapport-compose.csv',
      );
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  if (lu.erreur) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {t('introuvable')}
      </p>
    );
  }
  if (!lu.valeur) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t('chargement')}
      </p>
    );
  }
  const rapport = lu.valeur;

  if (edition) {
    return <Compositeur initial={{ id, nom: rapport.nom, definition: rapport.definition }} />;
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{rapport.nom}</h1>
        <p className="text-muted-foreground text-sm">
          {t('auteur', { nom: rapport.createur.nom })}
          {rapport.createurActif ? '' : ` · ${t('auteurParti')}`}
          {rapport.archive ? ` · ${t('archive')}` : ''}
        </p>
        {/* `CA-3` — dit une fois, avant les chiffres. */}
        <p className="text-muted-foreground text-sm">{t('recalcule')}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {rapport.actions.modifier ? (
          <Button type="button" variant="outline" onClick={() => setEdition(true)}>
            {t('modifier')}
          </Button>
        ) : null}
        {rapport.actions.partager ? (
          <Button type="button" variant="outline" onClick={() => setPartage((p) => !p)}>
            {t('partager')}
          </Button>
        ) : null}
        {rapport.actions.exporter && porte === '/rapports/composes' ? (
          <Button type="button" variant="outline" onClick={() => void exporter()}>
            {t('exporter')}
          </Button>
        ) : null}
        {rapport.actions.reprendre ? (
          <Button type="button" variant="outline" onClick={() => void geste('reprendre')}>
            {t('reprendre')}
          </Button>
        ) : null}
        {rapport.actions.archiver ? (
          <Button type="button" variant="outline" onClick={() => void geste('archiver')}>
            {t('archiver')}
          </Button>
        ) : null}
      </div>

      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}

      {partage ? (
        <Partage
          rapport={rapport}
          onTermine={() => {
            setPartage(false);
            recharger();
          }}
        />
      ) : null}

      {rapport.archive ? null : (
        <Execution
          key={rapport.modifieLe}
          estimer={() =>
            apiFetch<EstimationRapport>(`${porte}/estimer`, {
              method: 'POST',
              body: { definition: rapport.definition },
            })
          }
          calculer={(confirmation) =>
            apiFetch<ReponseCalculRapport>(`${porte}/${id}/calculer`, {
              method: 'POST',
              body: { confirmation },
            })
          }
          automatique
        />
      )}
    </div>
  );
}

function Partage({
  rapport,
  onTermine,
}: {
  rapport: RapportComposeVue;
  onTermine: () => void;
}): React.JSX.Element {
  const t = useTranslations('rapports.generateur');
  const eligibles = useListe<DestinatairePartage>(
    `/rapports/composes/${rapport.id}/destinataires`,
    0,
  );
  const [choisis, setChoisis] = React.useState<readonly string[]>(
    rapport.partages.map((p) => p.userId),
  );
  const [refus, setRefus] = React.useState<string | null>(null);

  const enregistrer = async (): Promise<void> => {
    setRefus(null);
    try {
      await apiFetch(`/rapports/composes/${rapport.id}/partages`, {
        method: 'PUT',
        body: { destinataires: choisis },
      });
      onTermine();
    } catch (cause: unknown) {
      setRefus(messageDeRefus(cause, t));
    }
  };

  return (
    <fieldset className="border-border-soft bg-card shadow-card space-y-2 rounded-xl border p-4">
      <legend className="text-sm font-semibold">{t('partage.titre')}</legend>
      <p className="text-muted-foreground text-xs">{t('partage.explication')}</p>
      {eligibles.items.length === 0 && !eligibles.chargement ? (
        <p className="text-muted-foreground text-sm">{t('partage.aucun')}</p>
      ) : null}
      {eligibles.items.map((compte) => (
        <label key={compte.userId} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={choisis.includes(compte.userId)}
            onChange={() =>
              setChoisis((liste) =>
                liste.includes(compte.userId)
                  ? liste.filter((u) => u !== compte.userId)
                  : [...liste, compte.userId],
              )
            }
          />
          {/* Le périmètre de chacun se dit à côté de son nom (`HRP-129`). */}
          {t('partage.compte', {
            nom: compte.nom,
            perimetre: t(`perimetre.${compte.porte.toLowerCase()}`),
          })}
        </label>
      ))}
      {refus ? (
        <p role="alert" className="text-destructive text-sm">
          {refus}
        </p>
      ) : null}
      <Button type="button" onClick={() => void enregistrer()}>
        {t('enregistrer')}
      </Button>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Les refus
// ---------------------------------------------------------------------------

/**
 * Une clé de texte par règle — un `Record` total : une règle ajoutée sans
 * texte ne compile pas (`HRP-080`).
 */
const CLES_REFUS: Readonly<Record<RefusGenerateur, string>> = {
  [REFUS_GENERATEUR.INDICATEUR_HORS_DOMAINE]: 'refus.horsDomaine',
  [REFUS_GENERATEUR.INDICATEURS_EN_DOUBLE]: 'refus.indicateursEnDouble',
  [REFUS_GENERATEUR.DIMENSIONS_EN_DOUBLE]: 'refus.dimensionsEnDouble',
  [REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE]: 'refus.dimensionIncompatible',
  [REFUS_GENERATEUR.GRANULARITE_REQUISE]: 'refus.granulariteRequise',
  [REFUS_GENERATEUR.GRANULARITE_SANS_PERIODE]: 'refus.granulariteSansPeriode',
  [REFUS_GENERATEUR.FILTRE_ET_DIMENSION]: 'refus.filtreEtDimension',
  [REFUS_GENERATEUR.TROP_DE_SOUS_PERIODES]: 'refus.tropDeSousPeriodes',
  [REFUS_GENERATEUR.VISUALISATION_INCOMPATIBLE]: 'refus.visualisation',
  [REFUS_GENERATEUR.TROP_COUTEUX]: 'refus.tropCouteux',
  [REFUS_GENERATEUR.CONFIRMATION_REQUISE]: 'refus.confirmation',
  [REFUS_GENERATEUR.AUCUN_INDICATEUR_LISIBLE]: 'refus.aucunLisible',
  [REFUS_GENERATEUR.EXPORT_DIFFERE]: 'refus.exportDiffere',
  [REFUS_GENERATEUR.EXECUTION_NON_TERMINEE]: 'refus.executionNonTerminee',
  [REFUS_GENERATEUR.EXPORT_PORTEE_DIFFERENTE]: 'refus.exportPortee',
  [REFUS_GENERATEUR.ARCHIVE]: 'refus.archive',
  [REFUS_GENERATEUR.REPRISE_SANS_OBJET]: 'refus.repriseSansObjet',
  [REFUS_GENERATEUR.PARTAGE_NON_ELIGIBLE]: 'refus.partageNonEligible',
  [REFUS_GENERATEUR.PARTAGES_EN_DOUBLE]: 'refus.partagesEnDouble',
  [REFUS_GENERATEUR.RESERVE_A_L_AUTEUR]: 'refus.reserveAuteur',
  [REFUS_GENERATEUR.DEFINITION_PERIMEE]: 'refus.definitionPerimee',
};

function messageDeRefus(cause: unknown, t: Traduire): string {
  if (!(cause instanceof ApiError)) return t('refus.reseau');
  const regle = cause.details?.[0]?.rule;
  if (regle && regle in CLES_REFUS) return t(CLES_REFUS[regle as RefusGenerateur]);
  if (cause.status === 404) return t('introuvable');
  return t('refus.inattendu');
}

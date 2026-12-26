'use client';

import {
  CHARGE_EVALUATION_MAX,
  PERMISSIONS,
  REFUS_CAMPAGNE,
  SEUILS_RAPPEL_DEFAUT,
  anomaliesBloquantes,
  type AnomalieCampagne,
  type ApercuCampagne,
  type CampagneFiche,
  type CriteresEligibilite,
  type ModeleFiche,
  type RepartitionDepartement,
} from '@hrp/shared';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import * as React from 'react';
import { FormField } from '@/components/common/form-field';
import { useActionsAvec, useListe } from '@/components/common/ressources';
import { usePermissions } from '@/components/layout/contexte-utilisateur';
import { BadgeStatut } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError, apiFetch } from '@/lib/api';

/**
 * Écran `PERF-CYC-001` — création de campagne (HRP-079, `EXI-PER-02`).
 *
 * Cinq décisions le portent.
 *
 * **La prévisualisation est l'écran, pas une étape de confort.** Lancer une
 * campagne est difficilement réversible : des centaines de managers voient
 * apparaître une file, et ce qu'on a saisi ne se défait pas d'un bouton. Les
 * trois premières étapes ne font que remplir le formulaire ; c'est la
 * quatrième qui justifie l'assistant, et c'est elle qui tient les chiffres.
 *
 * **Le brouillon est enregistré à chaque étape**, et c'est ce qui rend
 * l'assistant interruptible : la campagne existe en base dès la première
 * étape, `BROUILLON`, et la quitter ne perd rien. Un assistant qui n'aurait
 * écrit qu'à la fin aurait perdu quatre écrans de saisie sur un
 * rafraîchissement.
 *
 * **Les chiffres annoncés viennent du serveur**, jamais d'un recompte local
 * (`CA-1`, `CA-6`) : l'aperçu et le lancement partagent le même calcul côté
 * API, et refaire la sélection dans le navigateur aurait créé une seconde
 * vérité — celle que les RH auraient lue au moment de décider.
 *
 * **Toutes les anomalies ne bloquent pas** (`CA-2`). Un employé sans manager
 * empêche de lancer tant qu'on n'a pas tranché : l'écarter, ou lui désigner
 * son manager — ce qui se fait **sur son dossier** et non ici, parce que
 * `RG-EVA-01` dit que l'évaluateur *est* le manager direct ; inventer un
 * évaluateur propre à la campagne aurait créé une seconde définition de « qui
 * est mon responsable ». Une charge élevée et un préavis se signalent et
 * laissent passer : les faire bloquer aurait fait cocher la confirmation sans
 * la lire.
 *
 * **La lecture seule d'une campagne lancée est posée ici comme au serveur**
 * (`CA-3`) : le périmètre et la grille se ferment, les deux échéances restent
 * ouvertes. L'écran ne protège rien — le service refuse de toute façon —, il
 * évite de proposer une porte qui ne s'ouvre pas.
 */

type Traduire = (cle: string, parametres?: Record<string, string | number>) => string;

/**
 * Le vocabulaire de refus de l'écran, traduit une fois.
 *
 * Posé comme ailleurs (`HRP-057`, `HRP-034`) : une table explicite de règles
 * plutôt qu'une clé construite depuis le code renvoyé — une clé construite
 * affiche le code brut le jour où le serveur en ajoute un, et personne ne
 * s'en aperçoit avant un client.
 */
function messageDeRefus(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  const parametres = cause.details?.[0]?.params ?? {};

  if (regle === REFUS_CAMPAGNE.SANS_MANAGER) {
    return t('erreurs.sansManager', { nombre: Number(parametres['nombre'] ?? 0) });
  }
  if (regle === REFUS_CAMPAGNE.AUCUN_ELIGIBLE) return t('erreurs.aucunEligible');
  if (regle === REFUS_CAMPAGNE.MODELE_NON_PUBLIE) return t('erreurs.modeleNonPublie');
  if (regle === REFUS_CAMPAGNE.PERIODE_INVALIDE) return t('erreurs.periodeInvalide');
  if (regle === REFUS_CAMPAGNE.ECHEANCES_INVALIDES) return t('erreurs.echeancesInvalides');
  if (regle === REFUS_CAMPAGNE.CAMPAGNE_LANCEE) return t('erreurs.campagneLancee');
  if (regle === REFUS_CAMPAGNE.CAMPAGNE_CLOTUREE) return t('erreurs.campagneCloturee');
  if (regle === REFUS_CAMPAGNE.NON_SUPPRIMABLE) return t('erreurs.nonSupprimable');

  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  return tErreurs(cause.code);
}

/** Les quatre étapes, déclarées une fois : l'ordre, les titres, la garde. */
const ETAPES = ['informations', 'modele', 'criteres', 'previsualisation'] as const;

type Etape = (typeof ETAPES)[number];

interface Brouillon {
  nom: string;
  description: string;
  modeleId: string;
  periodeDebut: string;
  periodeFin: string;
  ouvertureLe: string;
  clotureLe: string;
  criteres: CriteresEligibilite;
  /** `HRP-086`, `CA-5` — la clôture finalise les évaluations soumises. */
  finalisationAutomatique: boolean;
  /** `HRP-086`, `CA-4`, `RG-EVA-08` — l'évalué voit son évaluation finalisée. */
  visibleParEmploye: boolean;
  /**
   * `HRP-093`, `CA-6` — les seuils de rappel, **tels qu'ils sont tapés**.
   *
   * Une chaîne et non un tableau : on saisit « 14, 3 », et garder la frappe
   * en l'état laisse corriger une virgule sans que le champ se réécrive
   * sous les doigts. La normalisation est au serveur, qui est de toute
   * façon le seul chemin d'écriture qui compte (`HRP-035`).
   */
  seuilsRappel: string;
}

const CRITERES_VIDES: CriteresEligibilite = {
  departementIds: [],
  siteIds: [],
  ancienneteMinMois: 0,
  statuts: ['ACTIVE'],
};

function brouillonVide(): Brouillon {
  return {
    nom: '',
    description: '',
    modeleId: '',
    periodeDebut: '',
    periodeFin: '',
    ouvertureLe: '',
    clotureLe: '',
    criteres: CRITERES_VIDES,
    // Les deux défauts sont ceux du serveur (`HRP-086`) : un écran qui
    // proposerait l'inverse ferait de la case une décision par défaut
    // contraire à celle du schéma.
    finalisationAutomatique: true,
    visibleParEmploye: true,
    seuilsRappel: SEUILS_RAPPEL_DEFAUT.join(', '),
  };
}

function brouillonDe(campagne: CampagneFiche): Brouillon {
  return {
    nom: campagne.nom,
    description: campagne.description ?? '',
    modeleId: campagne.modeleId,
    periodeDebut: campagne.periodeDebut,
    periodeFin: campagne.periodeFin,
    ouvertureLe: campagne.ouvertureLe,
    clotureLe: campagne.clotureLe,
    criteres: campagne.criteres,
    finalisationAutomatique: campagne.finalisationAutomatique,
    visibleParEmploye: campagne.visibleParEmploye,
    seuilsRappel: campagne.seuilsRappel.join(', '),
  };
}

export function AssistantCampagnes(): React.JSX.Element {
  const t = useTranslations('campagnes');
  const tErreurs = useTranslations('erreurs');
  const permissions = usePermissions();
  const peutConfigurer = permissions.has(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER);

  const [version, setVersion] = React.useState(0);
  const campagnes = useListe<CampagneFiche>('/performance/campagnes', version);
  const [ouverte, setOuverte] = React.useState<string | null>(null);
  const [nouvelle, setNouvelle] = React.useState(false);

  const recharger = React.useCallback(() => setVersion((n) => n + 1), []);

  if (campagnes.chargement) return <p role="status">{t('chargement')}</p>;
  if (campagnes.erreur) return <p role="alert">{tErreurs(campagnes.erreur)}</p>;

  const courante = campagnes.items.find((campagne) => campagne.id === ouverte) ?? null;

  if (nouvelle || courante) {
    return (
      <Assistant
        campagne={courante}
        peutConfigurer={peutConfigurer}
        onFerme={() => {
          setNouvelle(false);
          setOuverte(null);
          recharger();
        }}
        onCreee={(id) => {
          setNouvelle(false);
          setOuverte(id);
          recharger();
        }}
        recharger={recharger}
      />
    );
  }

  return (
    <div className="space-y-4">
      {peutConfigurer ? (
        <Button onClick={() => setNouvelle(true)}>{t('nouvelle')}</Button>
      ) : (
        <p className="text-muted-foreground text-sm">{t('lectureSeuleDroit')}</p>
      )}

      {campagnes.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('aucune')}</p>
      ) : (
        <ul className="space-y-2">
          {campagnes.items.map((campagne) => (
            <li
              key={campagne.id}
              className="border-border-soft bg-card shadow-card rounded-xl border p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="link"
                  className="h-auto p-0 text-base"
                  onClick={() => setOuverte(campagne.id)}
                >
                  {campagne.nom}
                </Button>
                <BadgeStatut statut={campagne.statut}>
                  {t(`statuts.${campagne.statut.toLowerCase()}`)}
                </BadgeStatut>
              </div>
              <p className="text-muted-foreground text-sm">
                {t('resumeListe', {
                  modele: campagne.modeleNom,
                  evaluations: campagne.evaluations,
                })}
              </p>
              {/* `HRP-091`, `CA-6` — le taux d'entretiens tenus. Il est
                  **dérivé de deux compteurs** et non stocké : un taux
                  enregistré se périmerait au premier entretien consigné
                  (`HRP-038`, `HRP-055`, même arbitrage). Il ne s'affiche
                  qu'une fois la campagne lancée, « 0 sur 0 » ne décrivant
                  rien. */}
              {campagne.evaluations > 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t('resumeEntretiens', {
                    entretiens: campagne.entretiens,
                    evaluations: campagne.evaluations,
                    taux: Math.round((campagne.entretiens / campagne.evaluations) * 100),
                  })}
                </p>
              ) : null}
              {/* `HRP-092` — le suivi n'existe qu'une fois la campagne
                  lancée : devant un brouillon, il ne décrirait rien. Un
                  **lien** et non un bouton — il se copie, s'ouvre dans un
                  onglet, se met en favori (`HRP-052`) — et son nom
                  accessible porte celui de la campagne, sinon vingt
                  « Suivi » se suivent sans se distinguer. */}
              {campagne.statut === 'BROUILLON' ? null : (
                <Link
                  href={`/performance/campagnes/${campagne.id}/suivi`}
                  className="mt-2 inline-block text-sm font-medium underline"
                  aria-label={t('suiviPour', { nom: campagne.nom })}
                >
                  {t('suivi')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// L'assistant lui-même
// ---------------------------------------------------------------------------

function Assistant({
  campagne,
  peutConfigurer,
  onFerme,
  onCreee,
  recharger,
}: {
  campagne: CampagneFiche | null;
  peutConfigurer: boolean;
  onFerme: () => void;
  onCreee: (id: string) => void;
  recharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('campagnes');
  const tErreurs = useTranslations('erreurs');

  const [etape, setEtape] = React.useState<Etape>('informations');
  const [saisie, setSaisie] = React.useState<Brouillon>(() =>
    campagne ? brouillonDe(campagne) : brouillonVide(),
  );

  const traduireRefus = React.useCallback(
    (cause: unknown): string => messageDeRefus(cause, t, tErreurs),
    [t, tErreurs],
  );

  const actions = useActionsAvec(recharger, traduireRefus);

  // `CA-3` — lancée, seules les échéances bougent ; clôturée, plus rien.
  const lancee = campagne !== null && campagne.statut !== 'BROUILLON';
  const figee = !peutConfigurer || campagne?.statut === 'CLOTUREE';
  const perimetreFige = figee || lancee;

  const enregistrer = React.useCallback(
    async (suivante: Etape | null): Promise<void> => {
      const corps = {
        nom: saisie.nom,
        description: saisie.description === '' ? null : saisie.description,
        modeleId: saisie.modeleId,
        periodeDebut: saisie.periodeDebut,
        periodeFin: saisie.periodeFin,
        ouvertureLe: saisie.ouvertureLe,
        clotureLe: saisie.clotureLe,
        criteres: saisie.criteres,
        finalisationAutomatique: saisie.finalisationAutomatique,
        visibleParEmploye: saisie.visibleParEmploye,
        seuilsRappel: seuilsSaisis(saisie.seuilsRappel),
      };

      // Une campagne lancée n'accepte plus que ses échéances : n'envoyer
      // qu'elles évite un refus que l'écran sait déjà prévoir (`CA-3`).
      const charge = perimetreFige
        ? {
            ouvertureLe: saisie.ouvertureLe,
            clotureLe: saisie.clotureLe,
            // `HRP-086` — la politique reste ouverte après le lancement :
            // elle décrit ce qu'on fera des évaluations, décision qui se
            // prend souvent à l'approche de la clôture.
            finalisationAutomatique: saisie.finalisationAutomatique,
            visibleParEmploye: saisie.visibleParEmploye,
            // `HRP-093`, `CA-6` — un seuil se règle quand on constate que
            // personne ne rend à J-7, donc pendant la campagne.
            seuilsRappel: seuilsSaisis(saisie.seuilsRappel),
          }
        : corps;

      const ok = await actions.agir(async () => {
        if (campagne === null) {
          const creee = await apiFetch<CampagneFiche>('/performance/campagnes', {
            method: 'POST',
            body: corps,
          });
          onCreee(creee.id);
          return creee;
        }
        return apiFetch<CampagneFiche>(`/performance/campagnes/${campagne.id}`, {
          method: 'PATCH',
          body: charge,
        });
      }, t('enregistre'));

      if (ok && suivante !== null) setEtape(suivante);
    },
    [actions, campagne, onCreee, perimetreFige, saisie, t],
  );

  const indice = ETAPES.indexOf(etape);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{campagne ? campagne.nom : t('nouvelle')}</h2>
        <Button variant="outline" onClick={onFerme}>
          {t('retourListe')}
        </Button>
      </div>

      {lancee ? (
        <p role="status" className="text-sm font-medium">
          {campagne?.statut === 'CLOTUREE' ? t('lectureSeuleCloturee') : t('lectureSeuleLancee')}
        </p>
      ) : null}
      {!peutConfigurer ? (
        <p role="status" className="text-sm font-medium">
          {t('lectureSeuleDroit')}
        </p>
      ) : null}

      <ol className="flex flex-wrap gap-2" aria-label={t('etapes')}>
        {ETAPES.map((nom, rang) => (
          <li key={nom}>
            <Button
              variant={nom === etape ? 'default' : 'outline'}
              aria-current={nom === etape ? 'step' : undefined}
              // L'étape de prévisualisation n'existe qu'une fois la campagne
              // enregistrée : elle interroge le serveur sur son identifiant.
              disabled={campagne === null && rang > indice}
              onClick={() => setEtape(nom)}
            >
              {t(`etape.${nom}`, { rang: rang + 1 })}
            </Button>
          </li>
        ))}
      </ol>

      {actions.erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {actions.erreur}
        </p>
      ) : null}
      {actions.succes ? (
        <p role="status" className="text-sm font-medium">
          {actions.succes}
        </p>
      ) : null}

      {etape === 'informations' ? (
        <EtapeInformations
          saisie={saisie}
          changer={setSaisie}
          perimetreFige={perimetreFige}
          figee={figee}
        />
      ) : null}
      {etape === 'modele' ? (
        <EtapeModele saisie={saisie} changer={setSaisie} fige={perimetreFige} />
      ) : null}
      {etape === 'criteres' ? (
        <EtapeCriteres saisie={saisie} changer={setSaisie} fige={perimetreFige} />
      ) : null}
      {etape === 'previsualisation' && campagne ? (
        <EtapePrevisualisation
          campagne={campagne}
          criteres={saisie.criteres}
          peutConfigurer={peutConfigurer}
          traduireRefus={traduireRefus}
          recharger={recharger}
        />
      ) : null}

      {etape !== 'previsualisation' && !figee ? (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={actions.enCours}
            onClick={() => void enregistrer(ETAPES[indice + 1] ?? null)}
          >
            {t('enregistrerEtContinuer')}
          </Button>
          {campagne !== null && campagne.statut === 'BROUILLON' ? (
            <SupprimerCampagne
              campagne={campagne}
              onSupprimee={onFerme}
              traduireRefus={traduireRefus}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Étape 1 — informations générales
// ---------------------------------------------------------------------------

function EtapeInformations({
  saisie,
  changer,
  perimetreFige,
  figee,
}: {
  saisie: Brouillon;
  changer: (valeur: Brouillon) => void;
  perimetreFige: boolean;
  figee: boolean;
}): React.JSX.Element {
  const t = useTranslations('campagnes');

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField id="campagne-nom" label={t('champs.nom')} required className="sm:col-span-2">
        <Input
          value={saisie.nom}
          readOnly={perimetreFige}
          onChange={(evenement) => changer({ ...saisie, nom: evenement.target.value })}
        />
      </FormField>

      <FormField
        id="campagne-description"
        label={t('champs.description')}
        className="sm:col-span-2"
      >
        <Input
          value={saisie.description}
          readOnly={perimetreFige}
          onChange={(evenement) => changer({ ...saisie, description: evenement.target.value })}
        />
      </FormField>

      <FormField id="campagne-periode-debut" label={t('champs.periodeDebut')} required>
        <Input
          type="date"
          value={saisie.periodeDebut}
          readOnly={perimetreFige}
          onChange={(evenement) => changer({ ...saisie, periodeDebut: evenement.target.value })}
        />
      </FormField>

      <FormField id="campagne-periode-fin" label={t('champs.periodeFin')} required>
        <Input
          type="date"
          value={saisie.periodeFin}
          readOnly={perimetreFige}
          onChange={(evenement) => changer({ ...saisie, periodeFin: evenement.target.value })}
        />
      </FormField>

      {/* `CA-3` — les deux échéances restent ouvertes après le lancement. */}
      <FormField
        id="campagne-ouverture"
        label={t('champs.ouvertureLe')}
        hint={t('aideEcheances')}
        required
      >
        <Input
          type="date"
          value={saisie.ouvertureLe}
          readOnly={figee}
          onChange={(evenement) => changer({ ...saisie, ouvertureLe: evenement.target.value })}
        />
      </FormField>

      <FormField id="campagne-cloture" label={t('champs.clotureLe')} required>
        <Input
          type="date"
          value={saisie.clotureLe}
          readOnly={figee}
          onChange={(evenement) => changer({ ...saisie, clotureLe: evenement.target.value })}
        />
      </FormField>

      {/*
        `HRP-086`, `CA-4`, `CA-5` — la politique de la campagne.

        Deux cases et non une : arrêter les évaluations et les montrer à
        l'évalué sont deux décisions, et une entreprise peut vouloir la
        première sans la seconde le temps d'une campagne d'essai. Elles
        restent ouvertes après le lancement — ce qu'on fera des évaluations
        se décide souvent à l'approche de la clôture.
      */}
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="text-sm font-medium">{t('politique.titre')}</legend>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={saisie.finalisationAutomatique}
            disabled={figee}
            onChange={(evenement) =>
              changer({ ...saisie, finalisationAutomatique: evenement.target.checked })
            }
          />
          <span>
            {t('politique.finalisationAutomatique')}
            <span className="text-muted-foreground block">
              {t('politique.aideFinalisationAutomatique')}
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={saisie.visibleParEmploye}
            disabled={figee}
            onChange={(evenement) =>
              changer({ ...saisie, visibleParEmploye: evenement.target.checked })
            }
          />
          <span>
            {t('politique.visibleParEmploye')}
            <span className="text-muted-foreground block">
              {t('politique.aideVisibleParEmploye')}
            </span>
          </span>
        </label>

        {/*
          `HRP-093`, `CA-6` — les seuils de rappel.

          Un champ de texte et non quatre sélecteurs : la politique se lit
          « J-14 puis J-3 », et c'est ainsi qu'on la tape. Le serveur
          normalise et borne (`packages/shared/.../rappels.ts`) ; l'écran ne
          rejoue pas la règle, il la laisse dire.
        */}
        <FormField
          id="campagne-seuils"
          label={t('politique.seuilsRappel')}
          hint={t('politique.aideSeuilsRappel')}
        >
          <Input
            inputMode="numeric"
            value={saisie.seuilsRappel}
            readOnly={figee}
            onChange={(evenement) => changer({ ...saisie, seuilsRappel: evenement.target.value })}
          />
        </FormField>
      </fieldset>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Étape 2 — la grille
// ---------------------------------------------------------------------------

function EtapeModele({
  saisie,
  changer,
  fige,
}: {
  saisie: Brouillon;
  changer: (valeur: Brouillon) => void;
  fige: boolean;
}): React.JSX.Element {
  const t = useTranslations('campagnes');
  const grilles = useListe<ModeleFiche>('/performance/modeles', 0);

  // `CA-5` — seule une grille publiée est proposée. Le serveur refuse de
  // toute façon ; la montrer grisée aurait fait chercher pourquoi.
  const publiees = grilles.items.filter((grille) => grille.statut === 'PUBLIE');

  return (
    <div className="space-y-3">
      {publiees.length === 0 ? <p className="text-sm">{t('aucuneGrillePubliee')}</p> : null}

      <FormField id="campagne-modele" label={t('champs.modele')} required>
        <Select
          value={saisie.modeleId}
          disabled={fige}
          onChange={(evenement) => changer({ ...saisie, modeleId: evenement.target.value })}
        >
          <option value="">{t('choisirGrille')}</option>
          {publiees.map((grille) => (
            <option key={grille.id} value={grille.id}>
              {grille.nom}
            </option>
          ))}
        </Select>
      </FormField>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Étape 3 — critères d'éligibilité
// ---------------------------------------------------------------------------

interface LigneStructure {
  id: string;
  nom: string;
}

function EtapeCriteres({
  saisie,
  changer,
  fige,
}: {
  saisie: Brouillon;
  changer: (valeur: Brouillon) => void;
  fige: boolean;
}): React.JSX.Element {
  const t = useTranslations('campagnes');
  const departements = useListe<LigneStructure>('/departements', 0);
  const sites = useListe<LigneStructure>('/sites', 0);

  const basculer = (champ: 'departementIds' | 'siteIds', id: string): void => {
    const courants = saisie.criteres[champ];
    const suivants = courants.includes(id)
      ? courants.filter((valeur) => valeur !== id)
      : [...courants, id];
    changer({ ...saisie, criteres: { ...saisie.criteres, [champ]: suivants } });
  };

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">{t('aideCriteres')}</p>

      <Cases
        titre={t('champs.departements')}
        lignes={departements.items}
        choisis={saisie.criteres.departementIds}
        fige={fige}
        onBascule={(id) => basculer('departementIds', id)}
      />
      <Cases
        titre={t('champs.sites')}
        lignes={sites.items}
        choisis={saisie.criteres.siteIds}
        fige={fige}
        onBascule={(id) => basculer('siteIds', id)}
      />

      <FormField id="campagne-anciennete" label={t('champs.anciennete')}>
        <Input
          type="number"
          min={0}
          max={60}
          value={String(saisie.criteres.ancienneteMinMois)}
          readOnly={fige}
          onChange={(evenement) =>
            changer({
              ...saisie,
              criteres: {
                ...saisie.criteres,
                ancienneteMinMois: Number(evenement.target.value || 0),
              },
            })
          }
        />
      </FormField>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t('champs.statuts')}</legend>
        <p className="text-muted-foreground text-sm">{t('aideStatuts')}</p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={saisie.criteres.statuts.includes('NOTICE')}
            disabled={fige}
            onChange={(evenement) =>
              changer({
                ...saisie,
                criteres: {
                  ...saisie.criteres,
                  statuts: evenement.target.checked ? ['ACTIVE', 'NOTICE'] : ['ACTIVE'],
                },
              })
            }
          />
          {t('inclurePreavis')}
        </label>
      </fieldset>
    </div>
  );
}

function Cases({
  titre,
  lignes,
  choisis,
  fige,
  onBascule,
}: {
  titre: string;
  lignes: readonly LigneStructure[];
  choisis: readonly string[];
  fige: boolean;
  onBascule: (id: string) => void;
}): React.JSX.Element {
  const t = useTranslations('campagnes');

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{titre}</legend>
      <p className="text-muted-foreground text-sm">{t('aideToutCocher')}</p>
      <div className="grid gap-1 sm:grid-cols-2">
        {lignes.map((ligne) => (
          <label key={ligne.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={choisis.includes(ligne.id)}
              disabled={fige}
              onChange={() => onBascule(ligne.id)}
            />
            {ligne.nom}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------------------
// Étape 4 — prévisualisation et lancement
// ---------------------------------------------------------------------------

function EtapePrevisualisation({
  campagne,
  criteres,
  peutConfigurer,
  traduireRefus,
  recharger,
}: {
  campagne: CampagneFiche;
  criteres: CriteresEligibilite;
  peutConfigurer: boolean;
  traduireRefus: (cause: unknown) => string;
  recharger: () => void;
}): React.JSX.Element {
  const t = useTranslations('campagnes');

  const [ecarter, setEcarter] = React.useState(false);
  const [confirmation, setConfirmation] = React.useState(false);
  const [rapport, setRapport] = React.useState<string | null>(null);
  const [enCours, setEnCours] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);

  // Les chiffres viennent du serveur, à chaque ouverture de l'étape : les
  // recalculer ici aurait créé une seconde vérité — celle qu'on lit au
  // moment de décider.
  //
  // La réponse porte **la question qui l'a produite** (`requete`), comme
  // `useRessource` : « en cours » se déduit alors d'une comparaison, et rien
  // n'est remis à zéro depuis l'effet — un `setState` synchrone y déclenche
  // une cascade de rendus, et surtout laisserait voir l'ancien chiffre le
  // temps d'un battement.
  const requete = `${campagne.id}#${JSON.stringify(criteres)}`;
  const [reponse, setReponse] = React.useState<{
    requete: string;
    valeur?: ApercuCampagne;
  } | null>(null);

  React.useEffect(() => {
    let vivant = true;
    apiFetch<ApercuCampagne>(`/performance/campagnes/${campagne.id}/apercu`, {
      method: 'POST',
      body: criteres,
    })
      .then((valeur) => {
        if (vivant) setReponse({ requete, valeur });
      })
      .catch((cause: unknown) => {
        if (!vivant) return;
        setReponse({ requete });
        setErreur(traduireRefus(cause));
      });
    return () => {
      vivant = false;
    };
  }, [campagne.id, criteres, requete, traduireRefus]);

  const apercu = reponse?.requete === requete ? (reponse.valeur ?? null) : null;

  if (erreur !== null) return <p role="alert">{erreur}</p>;
  if (apercu === null) return <p role="status">{t('calcul')}</p>;

  const bloquantes = anomaliesBloquantes(apercu.anomalies);
  const dejaLancee = campagne.statut !== 'BROUILLON';

  const lancer = async (): Promise<void> => {
    setEnCours(true);
    setErreur(null);
    try {
      const resultat = await apiFetch<{ evaluations: number; evaluateurs: number }>(
        `/performance/campagnes/${campagne.id}/lancer`,
        { method: 'POST', body: { ecarterSansManager: ecarter } },
      );
      setRapport(t('lancee', resultat));
      setConfirmation(false);
      recharger();
    } catch (cause) {
      setErreur(traduireRefus(cause));
    } finally {
      setEnCours(false);
    }
  };

  return (
    <div className="space-y-6">
      {rapport ? (
        <p role="status" className="text-sm font-medium">
          {rapport}
        </p>
      ) : null}

      <dl className="grid gap-3 sm:grid-cols-3">
        <Compteur libelle={t('evalues')} valeur={apercu.evaluations} />
        <Compteur libelle={t('evaluateurs')} valeur={apercu.evaluateurs} />
        <Compteur libelle={t('eligibles')} valeur={apercu.eligibles} />
      </dl>

      <Repartition lignes={apercu.repartition} />
      <Anomalies anomalies={apercu.anomalies} />

      {!peutConfigurer || dejaLancee ? null : (
        <div className="space-y-3">
          {bloquantes.length > 0 ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={ecarter}
                onChange={(evenement) => setEcarter(evenement.target.checked)}
              />
              <span>{t('ecarterSansManager', { nombre: bloquantes.length })}</span>
            </label>
          ) : null}

          {confirmation ? (
            // `CA-6` — la confirmation rappelle les deux chiffres qui
            // engagent : combien d'évaluations, et combien de managers vont
            // les recevoir.
            <div role="alertdialog" aria-label={t('confirmerTitre')} className="space-y-2">
              <p className="text-sm">
                {t('confirmer', {
                  evaluations: apercu.evaluations,
                  evaluateurs: apercu.evaluateurs,
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={enCours} onClick={() => void lancer()}>
                  {t('confirmerLancement')}
                </Button>
                <Button variant="outline" onClick={() => setConfirmation(false)}>
                  {t('annuler')}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              disabled={bloquantes.length > 0 && !ecarter}
              onClick={() => setConfirmation(true)}
            >
              {t('lancer')}
            </Button>
          )}

          {bloquantes.length > 0 && !ecarter ? (
            // Un bouton grisé muet se lit comme une panne (`HRP-069`).
            <p className="text-muted-foreground text-sm">{t('blocageSansManager')}</p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Compteur({ libelle, valeur }: { libelle: string; valeur: number }): React.JSX.Element {
  return (
    <div className="border-border-soft bg-card shadow-card rounded-xl border p-4">
      <dt className="text-muted-foreground text-sm">{libelle}</dt>
      <dd className="text-2xl font-semibold">{valeur}</dd>
    </div>
  );
}

function Repartition({
  lignes,
}: {
  lignes: readonly RepartitionDepartement[];
}): React.JSX.Element | null {
  const t = useTranslations('campagnes');
  if (lignes.length === 0) return null;

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t('repartition')}</h3>
      <ul className="space-y-1 text-sm">
        {lignes.map((ligne) => (
          <li key={ligne.departementId ?? 'sans'}>
            {t('ligneRepartition', {
              departement: ligne.departement ?? t('sansDepartement'),
              evaluations: ligne.evaluations,
              eligibles: ligne.eligibles,
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Anomalies({
  anomalies,
}: {
  anomalies: readonly AnomalieCampagne[];
}): React.JSX.Element | null {
  const t = useTranslations('campagnes');
  if (anomalies.length === 0) {
    return <p className="text-sm">{t('aucuneAnomalie')}</p>;
  }

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t('anomalies', { nombre: anomalies.length })}</h3>
      <ul className="space-y-1 text-sm">
        {anomalies.map((anomalie) => (
          <li key={`${anomalie.motif}-${anomalie.employeId}`}>
            {t(`motifs.${anomalie.motif.toLowerCase()}`, {
              nom: anomalie.nom,
              nombre: anomalie.nombre ?? CHARGE_EVALUATION_MAX,
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// CA-7 — suppression d'un brouillon
// ---------------------------------------------------------------------------

function SupprimerCampagne({
  campagne,
  onSupprimee,
  traduireRefus,
}: {
  campagne: CampagneFiche;
  onSupprimee: () => void;
  traduireRefus: (cause: unknown) => string;
}): React.JSX.Element {
  const t = useTranslations('campagnes');
  const [demande, setDemande] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);

  if (!demande) {
    return (
      <Button variant="outline" onClick={() => setDemande(true)}>
        {t('supprimer')}
      </Button>
    );
  }

  return (
    <div role="alertdialog" aria-label={t('supprimerTitre')} className="space-y-2">
      <p className="text-sm">{t('supprimerConfirmation', { nom: campagne.nom })}</p>
      {erreur ? (
        <p role="alert" className="text-destructive text-sm">
          {erreur}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            void apiFetch(`/performance/campagnes/${campagne.id}`, { method: 'DELETE' })
              .then(onSupprimee)
              .catch((cause: unknown) => setErreur(traduireRefus(cause)));
          }}
        >
          {t('supprimerConfirmer')}
        </Button>
        <Button variant="outline" onClick={() => setDemande(false)}>
          {t('annuler')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Les seuils tapés, en nombres (`HRP-093`, `CA-6`).
 *
 * Ce qui n'est pas un nombre est **écarté** et non traduit en zéro : « 14,
 * 3, » se termine par une virgule pendant toute la frappe, et un zéro
 * glissé là aurait ajouté un rappel que personne n'a demandé. Les bornes et
 * l'ordre sont au serveur, qui tranche de toute façon.
 */
function seuilsSaisis(valeur: string): number[] {
  return valeur
    .split(',')
    .map((morceau) => morceau.trim())
    .filter((morceau) => /^\d+$/.test(morceau))
    .map(Number);
}

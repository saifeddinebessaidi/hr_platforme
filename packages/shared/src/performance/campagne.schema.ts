/**
 * Campagnes d'évaluation et génération des évaluations (HRP-078,
 * `EXI-PER-02`, `RG-EVA-01`, `CA-EVA-05`, `TST-017`).
 *
 * Cœur du module performance. `RG-EVA-01` est sans ambiguïté : dans une
 * campagne, l'évaluateur d'un employé est **exclusivement son manager direct
 * à la date de lancement**. Tout ce fichier découle de cette phrase.
 *
 * Quatre décisions le portent.
 *
 * **Le lancement est un instantané.** La plateforme lit `manager_id` au
 * moment où la campagne est lancée et le fige sur chaque évaluation. Lire le
 * manager du jour à chaque consultation aurait réécrit l'histoire à la
 * première mobilité : l'évaluation d'avril se serait retrouvée confiée au
 * manager de septembre, qui n'a rien vu du travail évalué. La réaffectation
 * d'une évaluation **non soumise** est une décision à part (`RG-EVA-07`,
 * `HRP-088`), et c'est précisément parce que le lien est figé qu'elle peut
 * être une décision.
 *
 * **Les statuts exclus ne sont pas un critère.** `CA-6` écarte
 * `PRE_ONBOARDING` et `LEFT` quoi qu'en dise la configuration : on
 * n'évalue pas quelqu'un qui n'a pas commencé, ni quelqu'un qui est parti.
 * Le critère de statut ne peut donc porter que sur les deux autres — le
 * vocabulaire est fermé, comme la liste blanche des champs modifiables
 * (`HRP-035`), pour qu'une erreur de configuration ne puisse pas ouvrir ce
 * que la règle ferme.
 *
 * **Un employé sans manager est une anomalie, pas une exclusion
 * silencieuse** (`CA-4`). Il doit être **signalé avant** le lancement et
 * écarté **explicitement** : l'exclure sans rien dire ferait découvrir après
 * coup qu'une partie de l'entreprise n'a pas été évaluée, et c'est le genre
 * de découverte qu'on fait en comité de direction.
 *
 * **La prévisualisation n'écrit rien** et compte exactement ce que le
 * lancement créera : c'est le même filtre, appliqué deux fois. Deux filtres
 * écrits séparément auraient divergé sur l'ancienneté, et l'écran aurait
 * annoncé un chiffre que le lancement n'aurait pas tenu.
 */

import { z } from 'zod';
import { EMPLOYE_STATUTS, type EmployeStatut } from '../employes/employe.schema';
import { nomStructureSchema } from '../organisation/structure.schema';
import {
  SEUILS_RAPPEL_DEFAUT,
  SEUILS_RAPPEL_MAX,
  SEUIL_RAPPEL_MAX,
  seuilsNormalises,
} from './rappels';

// ---------------------------------------------------------------------------
// Statuts
// ---------------------------------------------------------------------------

/** Cycle de vie d'une campagne. Miroir de l'énumération PostgreSQL. */
export const STATUTS_CAMPAGNE = ['BROUILLON', 'LANCEE', 'CLOTUREE'] as const;

export type StatutCampagne = (typeof STATUTS_CAMPAGNE)[number];

export const statutCampagneSchema = z.enum(STATUTS_CAMPAGNE);

/**
 * Les statuts qui **verrouillent la grille** de la campagne (`RG-EVA-03`,
 * `HRP-080`).
 *
 * Une liste et non une négation de `BROUILLON` : « tout sauf brouillon »
 * accepterait silencieusement un statut ajouté demain — une campagne
 * « suspendue » verrouillerait ou non selon l'ordre où on y aurait pensé.
 * Ici, un statut nouveau ne verrouille pas tant que personne ne l'a inscrit,
 * et c'est le compilateur qui le rappellera.
 *
 * **`CLOTUREE` verrouille autant que `LANCEE`** (`CA-4`) : les évaluations
 * sont faites, et réécrire la grille sous elles rendrait les notes
 * ininterprétables — précisément ce qu'on vient relire des années plus tard.
 */
export const STATUTS_CAMPAGNE_VERROUILLANTS: readonly StatutCampagne[] = ['LANCEE', 'CLOTUREE'];

export function campagneVerrouilleSaGrille(statut: StatutCampagne): boolean {
  return STATUTS_CAMPAGNE_VERROUILLANTS.includes(statut);
}

/**
 * Une campagne qui empêche de modifier une grille (`CA-2`).
 *
 * Elle est **nommée** : « cette grille sert une campagne lancée » laisse
 * chercher laquelle parmi douze, et c'est la première chose qu'on demande.
 */
export interface CampagneBloquante {
  id: string;
  nom: string;
  statut: StatutCampagne;
}

/**
 * Cycle de vie d'une évaluation (`HRP-082`, `HRP-086`).
 *
 * **`NON_REALISEE` est un statut et non un vide** (`HRP-086`, `CA-6`) : une
 * campagne se clôture avec des évaluations jamais rendues, et les laisser
 * `A_FAIRE` indéfiniment aurait fait croire à un travail encore attendu
 * d'une campagne close. Le fait — « personne ne l'a faite » — se compte dans
 * les rapports, ce qu'un statut dit et qu'une absence de ligne ne dit pas.
 */
export const STATUTS_EVALUATION = [
  'A_FAIRE',
  'BROUILLON',
  'SOUMISE',
  'FINALISEE',
  'NON_REALISEE',
  /**
   * `HRP-088`, `CA-7` — l'évalué a quitté l'entreprise.
   *
   * **Un statut de plus et non `NON_REALISEE`** : les deux décrivent une
   * évaluation qui n'aboutira pas, mais l'une dit « personne ne l'a faite »
   * — un reproche — et l'autre « elle n'avait plus d'objet ». Les confondre
   * ferait porter au manager le départ de son collaborateur, et le seul
   * chiffre que les RH regardent après une campagne cesserait de se lire.
   */
  'ANNULEE',
] as const;

export type StatutEvaluation = (typeof STATUTS_EVALUATION)[number];

/**
 * Statuts d'employé **évaluables** (`CA-6`).
 *
 * `PRE_ONBOARDING` et `LEFT` n'y figurent pas, et aucune configuration ne
 * peut les y mettre : on n'évalue pas quelqu'un qui n'a pas commencé, ni
 * quelqu'un qui est parti. Un dossier en préavis, lui, a travaillé toute la
 * période — l'écarter d'office reviendrait à effacer son année.
 */
export const STATUTS_EVALUABLES: readonly EmployeStatut[] = ['ACTIVE', 'NOTICE'];

export function estEvaluable(statut: EmployeStatut): boolean {
  return STATUTS_EVALUABLES.includes(statut);
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

export const REFUS_CAMPAGNE = {
  /** La campagne est déjà lancée : seules les dates limites bougent (`CA-8`). */
  CAMPAGNE_LANCEE: 'campagne-lancee',
  /** La campagne est clôturée : plus rien ne bouge. */
  CAMPAGNE_CLOTUREE: 'campagne-cloturee',
  /** Des éligibles n'ont pas de manager et n'ont pas été écartés (`CA-4`). */
  SANS_MANAGER: 'campagne-eligibles-sans-manager',
  /** Aucun employé ne répond aux critères : lancer ne créerait rien. */
  AUCUN_ELIGIBLE: 'campagne-aucun-eligible',
  /** Le modèle choisi n'est pas publié. */
  MODELE_NON_PUBLIE: 'campagne-modele-non-publie',
  /** La période évaluée se termine avant de commencer. */
  PERIODE_INVALIDE: 'campagne-periode-invalide',
  /** La clôture des saisies précède leur ouverture. */
  ECHEANCES_INVALIDES: 'campagne-echeances-invalides',
  /** Une campagne lancée ne se supprime pas : elle se clôture (`CA-7`). */
  NON_SUPPRIMABLE: 'campagne-non-supprimable',
} as const;

// ---------------------------------------------------------------------------
// Anomalies — HRP-079, CA-1, CA-2
// ---------------------------------------------------------------------------

/**
 * Ce que la prévisualisation signale avant le lancement (`CA-1`).
 *
 * Trois familles, et une seule qui **bloque**. `SANS_MANAGER` empêche
 * littéralement de créer l'évaluation : il n'y a personne à qui la confier,
 * et la lancer quand même serait écarter quelqu'un en silence. Les deux
 * autres décrivent des situations parfaitement valides mais coûteuses à
 * découvrir après coup — un manager de vingt collaborateurs qui reçoit vingt
 * entretiens à mener, un salarié en préavis qu'on va évaluer pour une année
 * qu'il ne finira pas.
 *
 * **Les faire toutes bloquer aurait vidé le blocage de son sens** : on aurait
 * coché la case de confirmation sans la lire, parce qu'elle se serait
 * présentée à chaque campagne.
 */
export const MOTIFS_ANOMALIE = ['SANS_MANAGER', 'CHARGE_ELEVEE', 'EN_PREAVIS'] as const;

export type MotifAnomalie = (typeof MOTIFS_ANOMALIE)[number];

/**
 * Au-delà de quinze évaluations, un manager ne les mène plus, il les remplit.
 *
 * **Une constante et non un réglage par entreprise** : aucun critère n'en
 * demandait un, et une table sans écran est une promesse vide (`HRP-046`,
 * `HRP-066`, même arbitrage). Le seuil est « **plus de** quinze » — quinze
 * exactement n'est pas une anomalie.
 */
export const CHARGE_EVALUATION_MAX = 15;

/**
 * Les seules anomalies qui empêchent de lancer (`CA-2`).
 *
 * Une **liste et non un booléen sur chaque anomalie** : le caractère
 * bloquant tient au motif, pas à l'occurrence, et le mettre sur la ligne
 * aurait permis à deux anomalies du même motif de ne pas dire la même chose.
 */
export const ANOMALIES_BLOQUANTES: readonly MotifAnomalie[] = ['SANS_MANAGER'];

export function anomalieBloquante(motif: MotifAnomalie): boolean {
  return ANOMALIES_BLOQUANTES.includes(motif);
}

// ---------------------------------------------------------------------------
// Critères d'éligibilité — CA-5, CA-6
// ---------------------------------------------------------------------------

const identifiantSchema = z.uuid();
const dateCivileSchema = z.iso.date();

/** Ancienneté maximale exigible : cinq ans. Au-delà, c'est un autre outil. */
export const ANCIENNETE_MAX_MOIS = 60;

/**
 * Qui la campagne vise (`CA-5`).
 *
 * **Des listes et non un identifiant** pour le site et le département : une
 * campagne porte souvent sur deux ou trois départements, et obliger à en
 * lancer une par département multiplierait les campagnes — donc les
 * échéances, les relances et les tableaux de suivi.
 *
 * Une liste **vide signifie « tous »**, et non « aucun » : c'est le cas le
 * plus courant — une campagne annuelle vise l'entreprise entière — et il ne
 * doit pas demander de cocher quarante cases.
 */
export const criteresEligibiliteSchema = z.object({
  departementIds: z.array(identifiantSchema).max(100).default([]),
  siteIds: z.array(identifiantSchema).max(100).default([]),
  /**
   * Ancienneté minimale, en mois **révolus à la date de lancement**.
   *
   * Comptée au lancement et non sur la fin de période : c'est la date de
   * référence de toute la campagne (`RG-EVA-01`), et en choisir une autre
   * ici aurait fait coexister deux « maintenant » dans le même calcul.
   */
  ancienneteMinMois: z.int().min(0).max(ANCIENNETE_MAX_MOIS).default(0),
  /**
   * Statuts retenus. **Fermé aux seuls évaluables** (`CA-6`) : le refus de
   * `PRE_ONBOARDING` et `LEFT` n'est pas configurable.
   */
  statuts: z
    .array(z.enum(EMPLOYE_STATUTS).refine(estEvaluable))
    .min(1)
    .default([...STATUTS_EVALUABLES.filter((statut) => statut === 'ACTIVE')]),
});

export type CriteresEligibilite = z.infer<typeof criteresEligibiliteSchema>;

// ---------------------------------------------------------------------------
// La campagne
// ---------------------------------------------------------------------------

export const DESCRIPTION_CAMPAGNE_MAX = 1_000;

const champsCampagne = {
  nom: nomStructureSchema,
  description: z.string().trim().max(DESCRIPTION_CAMPAGNE_MAX).nullish(),
  /** Version de grille utilisée. Figée dès le lancement (`EXI-PER-04`). */
  modeleId: identifiantSchema,
  /** Période **évaluée** : l'année de travail dont on parle. */
  periodeDebut: dateCivileSchema,
  periodeFin: dateCivileSchema,
  /** Fenêtre de **saisie** : quand les managers remplissent. */
  ouvertureLe: dateCivileSchema,
  clotureLe: dateCivileSchema,
  criteres: criteresEligibiliteSchema,
  /**
   * `HRP-086`, `CA-5` — la clôture finalise-t-elle les évaluations soumises ?
   *
   * **Vrai par défaut**, à l'inverse du périmètre par défaut vide de
   * `HRP-035` : laisser une campagne close sur des évaluations soumises
   * mais jamais finalisées ferait attendre un geste que personne ne
   * s'attribue, et les scores n'entreraient ni dans les recommandations de
   * prime (`HRP-120`) ni dans les rapports. Le décocher est la décision
   * exceptionnelle — celle d'une entreprise qui ajoute une relecture
   * (`HRP-135`).
   */
  finalisationAutomatique: z.boolean().default(true),
  /**
   * `HRP-086`, `CA-4`, `RG-EVA-08` — l'employé voit-il son évaluation une
   * fois finalisée ?
   *
   * La règle produit dit « seulement si la politique de campagne
   * l'autorise » : la politique est **ici**, portée par la campagne et non
   * par l'entreprise, parce qu'une campagne d'essai et un entretien annuel
   * ne se partagent pas de la même façon. Elle gouverne la notification de
   * `CA-4` et la vue de l'évalué (`HRP-090`).
   */
  visibleParEmploye: z.boolean().default(true),
  /**
   * `HRP-093`, `CA-6` — les seuils de rappel, en jours **avant** la clôture
   * des saisies.
   *
   * **Portés par la campagne et non par l'entreprise** — écart assumé avec
   * la spécification du ticket : c'est la campagne qui a une échéance, et
   * une revue de période d'essai n'a pas l'urgence d'un entretien annuel.
   * Même arbitrage que la politique de finalisation ci-dessus, et même
   * conséquence : ils se règlent **après** le lancement, quand on voit ce
   * qui rentre.
   *
   * Les bornes sont ici, dans `rappels.ts` et dans un `CHECK` : l'écran
   * n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-084`).
   */
  seuilsRappel: z
    .array(z.int().min(0).max(SEUIL_RAPPEL_MAX))
    .max(SEUILS_RAPPEL_MAX)
    .default([...SEUILS_RAPPEL_DEFAUT])
    // Entiers, décroissants, sans doublon : une liste `[7, 7, 3]` décrit la
    // même politique que `[7, 3]`, et deux formes d'une même politique
    // auraient fini par ne pas se comparer (`HRP-036`, même règle sur le
    // matricule).
    .transform((seuils) => seuilsNormalises(seuils)),
};

function verifierLesDates(
  valeur: {
    periodeDebut?: string | undefined;
    periodeFin?: string | undefined;
    ouvertureLe?: string | undefined;
    clotureLe?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    valeur.periodeDebut !== undefined &&
    valeur.periodeFin !== undefined &&
    valeur.periodeFin < valeur.periodeDebut
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['periodeFin'],
      params: { rule: REFUS_CAMPAGNE.PERIODE_INVALIDE },
      message: REFUS_CAMPAGNE.PERIODE_INVALIDE,
    });
  }

  if (
    valeur.ouvertureLe !== undefined &&
    valeur.clotureLe !== undefined &&
    valeur.clotureLe < valeur.ouvertureLe
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['clotureLe'],
      params: { rule: REFUS_CAMPAGNE.ECHEANCES_INVALIDES },
      message: REFUS_CAMPAGNE.ECHEANCES_INVALIDES,
    });
  }
}

export const creerCampagneSchema = z.object(champsCampagne).superRefine(verifierLesDates);

/**
 * Ce qu'on **envoie**, et non ce qui en sort (`z.input`).
 *
 * La politique de `HRP-086` a des défauts, et un appelant qui ne s'en occupe
 * pas doit pouvoir les laisser au schéma : avec le type de sortie, ajouter
 * un champ à défaut aurait obligé tous les appelants existants à le
 * renseigner — c'est-à-dire à décider, alors que le défaut est précisément
 * la décision déjà prise.
 */
export type CreerCampagneInput = z.input<typeof creerCampagneSchema>;

/**
 * Modification (`CA-8`).
 *
 * Tout est modifiable **en brouillon** ; une fois la campagne lancée, seules
 * les **échéances** le restent. Le périmètre et la grille ne bougent plus :
 * les évaluations existent, et les déplacer sous elles rendrait illisible ce
 * que chacun a rempli. Le service applique cette restriction, et un
 * déclencheur la répète en base.
 */
export const modifierCampagneSchema = z
  .object(champsCampagne)
  .partial()
  .superRefine(verifierLesDates);

export type ModifierCampagneInput = z.input<typeof modifierCampagneSchema>;

/**
 * Les seuls champs qu'une campagne lancée accepte encore (`CA-8`).
 *
 * La **politique de `HRP-086` en fait partie** : elle ne décrit pas le
 * périmètre évalué mais ce qu'on fera des évaluations, et cette décision se
 * prend souvent à l'approche de la clôture — l'exiger au lancement aurait
 * fait cocher au hasard une case dont l'effet est trois mois plus tard.
 */
export const CHAMPS_MODIFIABLES_APRES_LANCEMENT: readonly string[] = [
  'ouvertureLe',
  'clotureLe',
  'finalisationAutomatique',
  'visibleParEmploye',
  // `HRP-093`, `CA-6` — un seuil se règle quand on constate que personne ne
  // rend à J-7, c'est-à-dire pendant la campagne.
  'seuilsRappel',
];

export interface CampagneFiche {
  id: string;
  nom: string;
  description: string | null;
  statut: StatutCampagne;
  modeleId: string;
  modeleNom: string;
  periodeDebut: string;
  periodeFin: string;
  ouvertureLe: string;
  clotureLe: string;
  criteres: CriteresEligibilite;
  /** `HRP-086`, `CA-5` — la clôture finalise les évaluations soumises. */
  finalisationAutomatique: boolean;
  /** `HRP-086`, `CA-4`, `RG-EVA-08` — l'évalué voit son évaluation finalisée. */
  visibleParEmploye: boolean;
  /** `HRP-093`, `CA-6` — seuils de rappel, en jours avant la clôture. */
  seuilsRappel: number[];
  lanceeLe: string | null;
  /** Évaluations générées. `0` tant que la campagne est en brouillon. */
  evaluations: number;
  /**
   * `HRP-091`, `CA-6` — combien d'entretiens ont été tenus.
   *
   * **Un compte, jamais un taux** : le dénominateur est déjà là
   * (`evaluations`), et stocker le quotient aurait figé un arrondi que
   * l'écran recalcule de toute façon. **Dérivé, jamais stocké**
   * (`HRP-038`) : un compteur tenu à la main se serait décalé à la première
   * évaluation annulée (`HRP-088`).
   */
  entretiens: number;
  creeLe: string;
}

// ---------------------------------------------------------------------------
// Prévisualisation — CA-4, CA-5
// ---------------------------------------------------------------------------

/** Un dossier, tel que la sélection le lit. */
export interface DossierEligible {
  id: string;
  nom: string;
  statut: EmployeStatut;
  managerId: string | null;
  dateEmbauche: string;
  /** Rattachement, pour la répartition de `CA-1`. `null` = sans département. */
  departementId: string | null;
  departement: string | null;
}

/**
 * Un signalement de la prévisualisation, et sur qui il porte.
 *
 * `employeId` désigne **l'évalué** pour `SANS_MANAGER` et `EN_PREAVIS`, et
 * **l'évaluateur** pour `CHARGE_ELEVEE` : l'anomalie porte sur celui qu'il
 * faut aller voir, et pour une surcharge ce n'est pas l'évalué.
 */
export interface AnomalieCampagne {
  employeId: string;
  nom: string;
  motif: MotifAnomalie;
  /** Évaluations à mener, pour `CHARGE_ELEVEE`. Absent sinon. */
  nombre?: number;
}

/** Une ligne de la répartition par département (`CA-1`). */
export interface RepartitionDepartement {
  departementId: string | null;
  /** Libellé. `null` pour les dossiers sans département : l'écran le nomme. */
  departement: string | null;
  /** Retenus par les critères, anomalies comprises. */
  eligibles: number;
  /** Évaluations qui en sortiront. */
  evaluations: number;
}

export interface ApercuCampagne {
  /** Évaluations qui seront créées. */
  evaluations: number;
  /** Évaluateurs distincts sollicités (`CA-5`). */
  evaluateurs: number;
  /** Employés retenus par les critères, anomalies comprises. */
  eligibles: number;
  /** Ce qui est signalé, nommément (`CA-1`, `CA-4`). */
  anomalies: readonly AnomalieCampagne[];
  /** Où ils sont (`CA-1`). */
  repartition: readonly RepartitionDepartement[];
}

/** Les anomalies qui empêchent de lancer (`CA-2`). */
export function anomaliesBloquantes(
  anomalies: readonly AnomalieCampagne[],
): readonly AnomalieCampagne[] {
  return anomalies.filter((anomalie) => anomalieBloquante(anomalie.motif));
}

/**
 * Mois révolus entre deux dates civiles.
 *
 * En **mois civils et non en jours divisés par trente** : « six mois
 * d'ancienneté » se compte du 15 mars au 15 septembre, et une division
 * aurait fait basculer la réponse selon les mois traversés.
 */
export function moisRevolus(depuis: string, jusqua: string): number {
  const [anneeA, moisA, jourA] = depuis.split('-').map(Number) as [number, number, number];
  const [anneeB, moisB, jourB] = jusqua.split('-').map(Number) as [number, number, number];

  const mois = (anneeB - anneeA) * 12 + (moisB - moisA);
  return jourB >= jourA ? mois : mois - 1;
}

/**
 * Les dossiers que la campagne retient (`CA-5`, `CA-6`).
 *
 * Le filtre par département et par site se fait **en base** — c'est une
 * colonne —, celui par statut et par ancienneté est repassé **ici** : le
 * premier est une question de volume, les deux autres sont des règles, et
 * une règle vérifiée au seul `where` n'est vérifiée que tant que personne
 * n'écrit un second `where`.
 */
export function dossiersRetenus(
  dossiers: readonly DossierEligible[],
  criteres: CriteresEligibilite,
  dateDeLancement: string,
): DossierEligible[] {
  const statuts = new Set(criteres.statuts);

  return dossiers.filter((dossier) => {
    // `CA-6` — posé **avant** la configuration : aucune case à cocher ne
    // ramène un parti dans une campagne.
    if (!estEvaluable(dossier.statut)) return false;
    if (!statuts.has(dossier.statut)) return false;
    return moisRevolus(dossier.dateEmbauche, dateDeLancement) >= criteres.ancienneteMinMois;
  });
}

/**
 * L'aperçu, depuis les dossiers retenus (`CA-4`, `CA-5`).
 *
 * **Un employé sans manager compte dans les éligibles mais pas dans les
 * évaluations** : il fait partie du périmètre, c'est bien pour cela qu'il
 * est une anomalie et non un hors-sujet. Les confondre aurait fait
 * disparaître le problème du compteur en même temps que de la liste.
 *
 * Un employé qui serait son propre manager est traité comme un employé sans
 * manager : la base l'interdit (`HRP-036`), mais une donnée importée de
 * travers ne doit pas produire une évaluation de soi-même — `RG-EVA-02` est
 * plus importante que la complétude du compteur.
 */
export function apercuDepuis(
  retenus: readonly DossierEligible[],
  nomsDesEvaluateurs: ReadonlyMap<string, string> = new Map(),
): ApercuCampagne {
  const anomalies: AnomalieCampagne[] = [];
  const charge = new Map<string, number>();
  const repartition = new Map<string, RepartitionDepartement>();
  let evaluations = 0;

  for (const dossier of retenus) {
    const cle = dossier.departementId ?? '';
    const ligne = repartition.get(cle) ?? {
      departementId: dossier.departementId,
      departement: dossier.departement,
      eligibles: 0,
      evaluations: 0,
    };
    ligne.eligibles += 1;

    if (dossier.managerId === null || dossier.managerId === dossier.id) {
      anomalies.push({ employeId: dossier.id, nom: dossier.nom, motif: 'SANS_MANAGER' });
    } else {
      evaluations += 1;
      ligne.evaluations += 1;
      charge.set(dossier.managerId, (charge.get(dossier.managerId) ?? 0) + 1);
    }

    // `EN_PREAVIS` s'ajoute **en plus** de `SANS_MANAGER` le cas échéant :
    // « il part » et « personne ne l'évalue » sont deux faits, et n'en
    // montrer qu'un ferait découvrir l'autre après le lancement.
    if (dossier.statut === 'NOTICE') {
      anomalies.push({ employeId: dossier.id, nom: dossier.nom, motif: 'EN_PREAVIS' });
    }

    repartition.set(cle, ligne);
  }

  for (const [evaluateurId, nombre] of charge) {
    if (nombre <= CHARGE_EVALUATION_MAX) continue;
    anomalies.push({
      employeId: evaluateurId,
      // Un évaluateur peut être hors du périmètre évalué — il n'est alors pas
      // dans `retenus`, et c'est l'appelant qui en connaît le nom.
      nom: nomsDesEvaluateurs.get(evaluateurId) ?? nomDansLeLot(retenus, evaluateurId),
      motif: 'CHARGE_ELEVEE',
      nombre,
    });
  }

  return {
    evaluations,
    evaluateurs: charge.size,
    eligibles: retenus.length,
    anomalies: trierLesAnomalies(anomalies),
    repartition: [...repartition.values()].sort(parDepartement),
  };
}

function nomDansLeLot(retenus: readonly DossierEligible[], id: string): string {
  return retenus.find((dossier) => dossier.id === id)?.nom ?? '';
}

/**
 * Ordre **déclaré** : bloquant d'abord, puis la charge la plus lourde, puis
 * l'alphabet. Un ordre d'insertion aurait suivi le tri SQL des dossiers, et
 * la ligne qui empêche de lancer se serait retrouvée au milieu d'une liste.
 */
function trierLesAnomalies(anomalies: readonly AnomalieCampagne[]): AnomalieCampagne[] {
  return [...anomalies].sort((a, b) => {
    const rang = MOTIFS_ANOMALIE.indexOf(a.motif) - MOTIFS_ANOMALIE.indexOf(b.motif);
    if (rang !== 0) return rang;
    if (a.nombre !== undefined && b.nombre !== undefined && a.nombre !== b.nombre) {
      return b.nombre - a.nombre;
    }
    return a.nom.localeCompare(b.nom, 'fr');
  });
}

/** Les sans-département en dernier : c'est une case à part, pas un nom vide. */
function parDepartement(a: RepartitionDepartement, b: RepartitionDepartement): number {
  if (a.departement === null) return b.departement === null ? 0 : 1;
  if (b.departement === null) return -1;
  return a.departement.localeCompare(b.departement, 'fr');
}

// ---------------------------------------------------------------------------
// Lancement
// ---------------------------------------------------------------------------

/**
 * Confirmation du lancement (`CA-4`).
 *
 * `ecarterSansManager` est **exigé** quand des anomalies existent : ce n'est
 * pas une option de confort mais la trace qu'on a vu la liste et décidé de
 * lancer quand même. Sans ce drapeau, le lancement est refusé en nommant les
 * dossiers concernés — « exclus ou traités explicitement », dit le critère,
 * et une exclusion silencieuse n'est ni l'un ni l'autre.
 */
export const lancerCampagneSchema = z.object({
  ecarterSansManager: z.boolean().default(false),
});

export type LancerCampagneInput = z.infer<typeof lancerCampagneSchema>;

/** Ce que le lancement rend : ce qu'il a fait, et ce qu'il a laissé de côté. */
export interface RapportLancement {
  evaluations: number;
  evaluateurs: number;
  ecartes: readonly AnomalieCampagne[];
}

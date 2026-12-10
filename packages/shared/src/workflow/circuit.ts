/**
 * Circuits de validation configurables — écran `CFG-WFL-001` (HRP-067,
 * `EXI-CON-01`).
 *
 * Un circuit est une **suite d'étapes séquentielles**. Chacune dit qui
 * valide, à quelle condition elle s'applique, et sous quel délai. Rien de
 * plus : pas de branche, pas de parallèle, pas d'expression libre. Un moteur
 * de workflow généraliste répondrait à des besoins que personne n'a exprimés,
 * et coûterait un langage à apprendre, à documenter et à déboguer.
 *
 * Cinq décisions portent ce fichier.
 *
 *  • **La règle absolue prime sur la configuration** (`CA-6`, `RG-CON-04`).
 *    Elle n'est pas une étape du circuit : c'est un **filtre posé sur chaque
 *    résolution**, exactement comme dans la cascade de `HRP-063`. Une
 *    configuration ne peut donc pas, même par erreur, faire valider quelqu'un
 *    par lui-même — et une étape ajoutée demain traverse le même tamis.
 *  • **Un circuit ne se modifie pas, il se versionne.** Enregistrer, c'est
 *    ajouter une version ; une demande garde celle de sa soumission (`CA-5`).
 *    C'est la décision de `HRP-056` pour les règles d'acquisition, et pour la
 *    même raison : changer le circuit en septembre ne doit pas réécrire le
 *    chemin qu'a suivi une demande de mars.
 *  • **Les conditions portent sur des champs déclarés, pas sur une
 *    expression.** Le domaine donne la liste des champs et leur **nature** ;
 *    le schéma refuse alors un « supérieur à » sur un code de congé, qui
 *    n'aurait pas de sens et se serait tu à l'exécution.
 *  • **Une étape sans condition s'applique toujours.** `null` et non « une
 *    condition toujours vraie » : la seconde forme aurait obligé l'écran à
 *    afficher une condition que personne n'a saisie.
 *  • **Un circuit sans étape n'existe pas** (`CA-7`) : il ne validerait rien
 *    et laisserait les demandes sans destinataire. Le refus est au schéma,
 *    donc opposé à tout appelant, formulaire ou non.
 *
 * Hors de ce fichier : la résolution d'un valideur en comptes réels, qui
 * demande la base, et le circuit par défaut — l'absence de configuration est
 * la cascade de `HRP-063`, et c'est voulu (`CA-1`).
 */

import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { idStructureSchema } from '../organisation/structure.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Les domaines qui peuvent porter un circuit.
 *
 * `POSTES` et `PRIMES` sont déclarés et inutilisés : `HRP-106` et `HRP-122`
 * les livreront, et la valeur existe pour que les ajouter ne soit pas une
 * migration d'énumération — même raison que `BROUILLON` en `HRP-060`.
 */
export const DOMAINES_WORKFLOW = ['CONGES', 'POSTES', 'PRIMES'] as const;

export type DomaineWorkflow = (typeof DOMAINES_WORKFLOW)[number];

/**
 * Qui valide une étape.
 *
 * `RH` est une **population** et non une personne (`HRP-063`) : elle ne
 * porte donc jamais de référence. `ROLE` désigne un rôle, `PERSONNE` un
 * compte nommé — la seule forme où quelqu'un est personnellement chargé.
 */
export const TYPES_VALIDEUR_ETAPE = ['MANAGER', 'MANAGER_N2', 'ROLE', 'PERSONNE', 'RH'] as const;

export type TypeValideurEtape = (typeof TYPES_VALIDEUR_ETAPE)[number];

/** Les types de valideur qui exigent une référence, et eux seuls. */
export const TYPES_VALIDEUR_AVEC_REFERENCE: readonly TypeValideurEtape[] = ['ROLE', 'PERSONNE'];

/** Les comparaisons admises dans une condition d'étape. */
export const OPERATEURS_CONDITION = [
  'SUP',
  'SUP_EGAL',
  'INF',
  'INF_EGAL',
  'EGAL',
  'DIFFERENT',
] as const;

export type OperateurCondition = (typeof OPERATEURS_CONDITION)[number];

/** Les opérateurs qui supposent un ordre, donc un champ numérique. */
export const OPERATEURS_ORDONNES: readonly OperateurCondition[] = [
  'SUP',
  'SUP_EGAL',
  'INF',
  'INF_EGAL',
];

/** Nature d'un champ : elle décide des opérateurs qui ont un sens. */
export type NatureChamp = 'NOMBRE' | 'TEXTE';

/**
 * Les champs disponibles en condition, **par domaine** (spécification).
 *
 * Le domaine détermine les champs : c'est ce qui permettra à `HRP-106` et
 * `HRP-122` de réutiliser l'écran sans que celui-ci connaisse les congés.
 * Chaque champ porte sa **nature**, sans quoi le schéma ne pourrait pas
 * refuser un « supérieur à » sur un code de congé.
 */
export const CHAMPS_PAR_DOMAINE: Readonly<
  Record<DomaineWorkflow, Readonly<Record<string, NatureChamp>>>
> = {
  CONGES: { dureeJours: 'NOMBRE', typeCongeCode: 'TEXTE' },
  /*
   * `HRP-106` — le budget, que la spécification nomme, et le type de contrat.
   *
   * `niveau` a disparu : c'était un champ figurant, posé avant l'entité, et
   * la demande de poste n'en porte aucun. Une condition sur un champ que les
   * faits ne contiennent jamais ne refuse rien — elle répond toujours faux
   * (`conditionRemplie`), c'est-à-dire qu'elle saute l'étape en silence.
   */
  POSTES: { budgetMax: 'NOMBRE', typeContrat: 'TEXTE' },
  // `HRP-122` — le montant **de la prime**, en centimes : une étape « au-delà
  // de 5 000 € » vise une ligne, pas le total d'un lot, qui changerait à
  // chaque renvoi de ligne et ferait changer de chemin des primes déjà parties.
  PRIMES: { montant: 'NOMBRE' },
};

/**
 * La permission qui définit la **population de recours** d'un domaine.
 *
 * Quand une étape ne désigne personne — type `RH`, rôle sans titulaire, ou
 * candidat écarté parce qu'il est le demandeur — le circuit reporte au niveau
 * supérieur, et ce niveau est une **population** et non une personne
 * (`HRP-063`). Reste à dire laquelle : « les RH » n'est pas une réponse, un
 * responsable qui approuve les congés n'approuvant pas forcément les
 * ouvertures de poste.
 *
 * Un `Record` **total** : déclarer un domaine sans nommer sa population est
 * une erreur de compilation. Sans cette table, `HRP-106` aurait hérité en
 * silence de la population des congés — le report aurait fonctionné, et aurait
 * envoyé une demande d'ouverture de poste à ceux qui valident les absences.
 */
export const PERMISSION_POPULATION_PAR_DOMAINE: Readonly<Record<DomaineWorkflow, Permission>> = {
  CONGES: PERMISSIONS.CONGES_DEMANDE_VALIDER,
  POSTES: PERMISSIONS.POSTES_DEMANDE_VALIDER,
  PRIMES: PERMISSIONS.PRIMES_PRIME_VALIDER,
};

/** Échéance maximale d'une étape, en jours civils. */
export const ECHEANCE_ETAPE_MAX = 90;

/** Nombre maximal d'étapes d'un circuit. Au-delà, ce n'est plus un circuit. */
export const ETAPES_MAX = 5;

/** Codes de refus, portés par `details[].rule`. */
export const REFUS_WORKFLOW = {
  /** `CA-7` — un circuit sans étape ne valide rien. */
  SANS_ETAPE: 'workflow-sans-etape',
  /** Le champ de la condition n'existe pas dans ce domaine. */
  CHAMP_INCONNU: 'workflow-champ-inconnu',
  /** Un « supérieur à » sur un champ qui n'a pas d'ordre. */
  OPERATEUR_INADAPTE: 'workflow-operateur-inadapte',
  /** `ROLE` ou `PERSONNE` sans référence, ou l'inverse. */
  REFERENCE_ATTENDUE: 'workflow-reference-attendue',
  /** La référence désigne une ligne qui n'existe pas. */
  REFERENCE_INCONNUE: 'workflow-reference-inconnue',
  /**
   * `HRP-122`, `EXI-PRI-04` — un circuit de primes traverse une validation
   * RH **puis** une approbation Finance : au moins deux étapes, et la
   * première comme la dernière sans condition, sans quoi un montant pourrait
   * sauter l'une des deux portes.
   */
  PRIMES_DEUX_ETAPES: 'workflow-primes-deux-etapes',
} as const;

export type CodeRefusWorkflow = (typeof REFUS_WORKFLOW)[keyof typeof REFUS_WORKFLOW];

// ---------------------------------------------------------------------------
// Les conditions
// ---------------------------------------------------------------------------

/** Une condition d'étape : un champ, une comparaison, une valeur. */
export interface ConditionEtape {
  champ: string;
  operateur: OperateurCondition;
  /** Nombre pour un champ numérique, texte sinon. */
  valeur: number | string;
}

/** Les faits d'une demande, tels qu'une condition les interroge. */
export type FaitsDemande = Readonly<Record<string, number | string | undefined>>;

/**
 * La condition est-elle remplie ?
 *
 * **Une condition absente s'applique toujours** : `null` veut dire « cette
 * étape est inconditionnelle », pas « cette étape ne s'applique jamais ».
 *
 * Un fait **absent** rend la condition fausse plutôt que de lever : un champ
 * qui n'est pas renseigné dans une demande ne peut pas satisfaire une
 * comparaison, et faire échouer la soumission pour cela mettrait l'employé
 * devant une erreur qu'il ne peut pas corriger.
 *
 * Les comparaisons de texte ne connaissent que l'égalité, et le schéma l'a
 * déjà imposé ; ici on s'en assure une seconde fois plutôt que de comparer
 * deux chaînes dans l'ordre alphabétique, qui aurait répondu « oui » sans
 * rien vouloir dire.
 */
export function conditionRemplie(
  condition: ConditionEtape | null | undefined,
  faits: FaitsDemande,
): boolean {
  if (!condition) return true;

  const fait = faits[condition.champ];
  if (fait === undefined) return false;

  if (typeof fait === 'string' || typeof condition.valeur === 'string') {
    const gauche = String(fait);
    const droite = String(condition.valeur);
    if (condition.operateur === 'EGAL') return gauche === droite;
    if (condition.operateur === 'DIFFERENT') return gauche !== droite;
    return false;
  }

  switch (condition.operateur) {
    case 'SUP':
      return fait > condition.valeur;
    case 'SUP_EGAL':
      return fait >= condition.valeur;
    case 'INF':
      return fait < condition.valeur;
    case 'INF_EGAL':
      return fait <= condition.valeur;
    case 'EGAL':
      return fait === condition.valeur;
    case 'DIFFERENT':
      return fait !== condition.valeur;
  }
}

// ---------------------------------------------------------------------------
// Le parcours
// ---------------------------------------------------------------------------

/** Une étape, telle que le parcours la lit. */
export interface EtapeWorkflow {
  position: number;
  typeValideur: TypeValideurEtape;
  /** Rôle ou compte désigné, selon le type. `null` sinon. */
  valideurRef: string | null;
  condition: ConditionEtape | null;
  /** Jours civils avant escalade. `null` : le délai général s'applique. */
  echeanceJours: number | null;
}

/**
 * La première étape applicable **après** `position`, ou `null`.
 *
 * `null` en entrée veut dire « avant la première étape », c'est-à-dire la
 * soumission ; `null` en sortie veut dire « plus rien ne suit », donc la
 * demande est finalisée (`CA-2`).
 *
 * Les étapes **non applicables sont sautées, pas refusées** : une seconde
 * étape qui ne vise que les absences longues ne doit pas bloquer une
 * demande de cinq jours, elle doit la laisser passer (`CA-2`, `CA-3`).
 *
 * Le tri est fait ici plutôt que supposé : l'ordre d'un circuit est sa
 * définition même, et s'en remettre à celui de la base aurait fait dépendre
 * un circuit d'un `ORDER BY` écrit ailleurs.
 */
export function prochaineEtape(
  etapes: readonly EtapeWorkflow[],
  faits: FaitsDemande,
  position: number | null,
): EtapeWorkflow | null {
  const suivantes = [...etapes]
    .sort((a, b) => a.position - b.position)
    .filter((etape) => position === null || etape.position > position);

  return suivantes.find((etape) => conditionRemplie(etape.condition, faits)) ?? null;
}

/**
 * Toutes les étapes qu'une demande traversera, dans l'ordre.
 *
 * Sert à l'aperçu de l'écran — « avec ces valeurs, voici le chemin » — et
 * aux tests, qui éprouvent ainsi un circuit entier plutôt qu'étape par
 * étape.
 */
export function cheminDeLaDemande(
  etapes: readonly EtapeWorkflow[],
  faits: FaitsDemande,
): EtapeWorkflow[] {
  return [...etapes]
    .sort((a, b) => a.position - b.position)
    .filter((etape) => conditionRemplie(etape.condition, faits));
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

const conditionSchema = z.object({
  champ: z.string().trim().min(1).max(64),
  operateur: z.enum(OPERATEURS_CONDITION),
  valeur: z.union([z.number().finite(), z.string().trim().min(1).max(64)]),
});

const etapeSchema = z.object({
  typeValideur: z.enum(TYPES_VALIDEUR_ETAPE),
  valideurRef: idStructureSchema.nullish(),
  condition: conditionSchema.nullish(),
  echeanceJours: z.number().int().positive().max(ECHEANCE_ETAPE_MAX).nullish(),
});

/**
 * Enregistrer un circuit, c'est **ajouter une version** (`CA-5`).
 *
 * Il n'existe donc ni `PATCH` ni `DELETE` d'étape : l'écran n'offre que
 * « nouvelle version », et c'est ce qui garantit qu'une demande en cours
 * poursuit le circuit qu'elle a commencé. Même décision qu'en `HRP-056`.
 *
 * `min(1)` tient `CA-7` au schéma, donc pour tout appelant : un circuit vide
 * ne validerait rien et laisserait les demandes sans destinataire.
 */
export const creerWorkflowSchema = z
  .object({
    domaine: z.enum(DOMAINES_WORKFLOW),
    etapes: z.array(etapeSchema).min(1).max(ETAPES_MAX),
  })
  .superRefine(verifierLesEtapes);

export type CreerWorkflowInput = z.infer<typeof creerWorkflowSchema>;

/**
 * Les contrôles qu'un schéma peut poser seul.
 *
 * Ce qui demande la base — le rôle existe-t-il, le compte est-il actif ? —
 * reste au service : un schéma qui interrogerait une table ne serait plus
 * une fonction pure, et ne pourrait plus s'éprouver sans elle.
 */
function verifierLesEtapes(valeur: CreerWorkflowInput, contexte: z.RefinementCtx): void {
  const champs = CHAMPS_PAR_DOMAINE[valeur.domaine];

  /*
   * `HRP-122` — la dernière étape traversée est l'approbation Finance, les
   * autres des validations RH. Une première ou une dernière étape
   * conditionnelle laisserait un montant n'en traverser qu'une : la Finance
   * approuverait ce que les RH n'ont jamais vu, ou l'inverse.
   */
  if (valeur.domaine === 'PRIMES') {
    const premiere = valeur.etapes[0];
    const derniere = valeur.etapes[valeur.etapes.length - 1];
    if (valeur.etapes.length < 2 || premiere?.condition || derniere?.condition) {
      contexte.addIssue({
        code: 'custom',
        path: ['etapes'],
        message: REFUS_WORKFLOW.PRIMES_DEUX_ETAPES,
      });
    }
  }

  valeur.etapes.forEach((etape, index) => {
    const attendue = TYPES_VALIDEUR_AVEC_REFERENCE.includes(etape.typeValideur);
    const fournie = etape.valideurRef != null && etape.valideurRef !== '';

    // Les deux sens : un rôle sans référence ne désigne personne, et un
    // « manager direct » avec une référence laisse croire qu'elle compte.
    if (attendue !== fournie) {
      contexte.addIssue({
        code: 'custom',
        path: ['etapes', index, 'valideurRef'],
        message: REFUS_WORKFLOW.REFERENCE_ATTENDUE,
      });
    }

    const condition = etape.condition;
    if (!condition) return;

    const nature = champs[condition.champ];
    if (!nature) {
      contexte.addIssue({
        code: 'custom',
        path: ['etapes', index, 'condition', 'champ'],
        message: REFUS_WORKFLOW.CHAMP_INCONNU,
      });
      return;
    }

    // Un « supérieur à » sur un code de congé n'a pas de sens, et se serait
    // tu à l'exécution en répondant toujours faux.
    if (nature === 'TEXTE' && OPERATEURS_ORDONNES.includes(condition.operateur)) {
      contexte.addIssue({
        code: 'custom',
        path: ['etapes', index, 'condition', 'operateur'],
        message: REFUS_WORKFLOW.OPERATEUR_INADAPTE,
      });
    }

    if (nature === 'NOMBRE' && typeof condition.valeur !== 'number') {
      contexte.addIssue({
        code: 'custom',
        path: ['etapes', index, 'condition', 'valeur'],
        message: REFUS_WORKFLOW.OPERATEUR_INADAPTE,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/** Une étape, telle que l'écran la reçoit. */
export interface EtapeWorkflowFiche extends EtapeWorkflow {
  id: string;
  /** Libellé du rôle ou nom du compte désigné, pour l'affichage. */
  valideurLibelle: string | null;
}

/** Une version de circuit, telle que l'écran la reçoit. */
export interface WorkflowFiche {
  id: string;
  domaine: DomaineWorkflow;
  version: number;
  /** Est-ce la version qui s'applique aux nouvelles demandes ? */
  enVigueur: boolean;
  creeLe: string;
  etapes: readonly EtapeWorkflowFiche[];
}

/**
 * Demande de poste : vocabulaire et machine à états (HRP-106, `RG-POS-01`).
 *
 * Tout ce qui se décide **sans la base** se décide ici, en fonctions pures —
 * c'est l'arbitrage de `HRP-061` : une règle éprouvée sur un tableau de cas
 * vaut mieux que la même règle éprouvée à travers trois couches et une
 * transaction.
 *
 * Quatre décisions portent ce fichier.
 *
 *  • **Les transitions sont une table indexée par le statut**, totale, et non
 *    une négation (`HRP-080`, `HRP-088`). « Tout sauf pourvue » aurait ouvert
 *    d'office tout statut ajouté demain, sans que personne ait décidé qu'il
 *    le devait — et `RG-POS-01` est précisément la règle qu'on ne veut pas
 *    voir s'ouvrir par inadvertance.
 *  • **`RG-POS-01` n'est pas un contrôle, c'est une absence de case.** Ouvrir
 *    ne figure que dans les lignes `VALIDEE` et `OUVERTE_INTERNE` : il
 *    n'existe aucun chemin par lequel une demande en brouillon s'ouvrirait,
 *    même appelée directement. La règle est reposée en base par un
 *    déclencheur, parce que l'écran n'est pas le seul chemin d'écriture
 *    (`HRP-035`, `HRP-084`, `HRP-091`).
 *  • **Refuser est un pas en arrière déclaré** (`HRP-087`) et non un statut
 *    de plus : `CA-3` ramène la demande en brouillon, où son auteur la
 *    corrige et la resoumet. Écart assumé avec le modèle de données, qui
 *    nommait un état « Rejetée » — un état terminal aurait obligé à
 *    recommencer une demande dont il manquait une ligne.
 *  • **Approuver une étape et approuver la demande sont deux gestes.** `CA-2`
 *    veut que le statut reflète l'étape en cours : tant qu'il reste une
 *    étape, la demande *reste* en validation, et confondre les deux aurait
 *    fait d'un circuit à deux étapes un circuit qui se franchit d'un clic.
 */

/** Les états d'une demande de poste (spécification). */
export const STATUTS_DEMANDE_POSTE = [
  'BROUILLON',
  'EN_VALIDATION',
  'VALIDEE',
  'OUVERTE_INTERNE',
  'OUVERTE_EXTERNE',
  'POURVUE',
  'CLOSE',
] as const;

export type StatutDemandePoste = (typeof STATUTS_DEMANDE_POSTE)[number];

/** Les gestes qui font changer une demande d'état. */
export const GESTES_DEMANDE_POSTE = [
  'soumettre',
  'approuver_etape',
  'approuver',
  'refuser',
  'ouvrir_interne',
  'ouvrir_externe',
  'pourvoir',
  'clore',
] as const;

export type GesteDemandePoste = (typeof GESTES_DEMANDE_POSTE)[number];

/**
 * Où mène chaque geste, depuis chaque état.
 *
 * Un `Record` **total** sur les statuts : un état ajouté demain sans sa ligne
 * ne compile pas, et c'est voulu — l'oubli serait silencieux dans une
 * négation, il est bruyant ici.
 *
 * `POURVUE` et `CLOSE` n'ouvrent sur rien : « un poste pourvu ou clos est en
 * lecture seule » (modèle de données, règles de transition).
 */
export const TRANSITIONS_DEMANDE_POSTE: Readonly<
  Record<StatutDemandePoste, Readonly<Partial<Record<GesteDemandePoste, StatutDemandePoste>>>>
> = {
  BROUILLON: { soumettre: 'EN_VALIDATION', clore: 'CLOSE' },
  EN_VALIDATION: {
    // Il reste une étape : la demande ne bouge pas d'état, elle avance
    // d'étape (`CA-2`). Le geste existe quand même, pour que le journal
    // distingue « une étape franchie » de « la demande approuvée ».
    approuver_etape: 'EN_VALIDATION',
    approuver: 'VALIDEE',
    refuser: 'BROUILLON',
    clore: 'CLOSE',
  },
  VALIDEE: {
    ouvrir_interne: 'OUVERTE_INTERNE',
    // Ouvrir directement en externe est permis : `RG-POS-02` fait de
    // « interne d'abord » une **politique configurable**, pas une loi, et
    // c'est `HRP-114` qui la portera. `RG-POS-01` est la seule règle d'ici,
    // et elle est satisfaite — la demande est validée.
    ouvrir_externe: 'OUVERTE_EXTERNE',
    clore: 'CLOSE',
  },
  OUVERTE_INTERNE: { ouvrir_externe: 'OUVERTE_EXTERNE', pourvoir: 'POURVUE', clore: 'CLOSE' },
  OUVERTE_EXTERNE: { pourvoir: 'POURVUE', clore: 'CLOSE' },
  POURVUE: {},
  CLOSE: {},
};

/** L'état d'arrivée de ce geste, ou `null` s'il n'est pas offert ici. */
export function transitionDemandePoste(
  depuis: StatutDemandePoste,
  geste: GesteDemandePoste,
): StatutDemandePoste | null {
  return TRANSITIONS_DEMANDE_POSTE[depuis][geste] ?? null;
}

/**
 * Les gestes d'**ouverture**, nommés plutôt que devinés.
 *
 * `CA-1` parle d'ouvrir « en interne ou en externe » : la liste existe pour
 * que le refus puisse le dire d'un mot, et pour que le déclencheur de la base
 * et le service parlent du même ensemble.
 */
export const GESTES_OUVERTURE: readonly GesteDemandePoste[] = ['ouvrir_interne', 'ouvrir_externe'];

/** Les états depuis lesquels une ouverture est possible (`RG-POS-01`). */
export const STATUTS_OUVRABLES: readonly StatutDemandePoste[] = STATUTS_DEMANDE_POSTE.filter(
  (statut) => GESTES_OUVERTURE.some((geste) => transitionDemandePoste(statut, geste) !== null),
);

/** Les états ouverts, où une candidature interne a un sens (`HRP-115`). */
export const STATUTS_OUVERTS: readonly StatutDemandePoste[] = [
  'OUVERTE_INTERNE',
  'OUVERTE_EXTERNE',
];

/** Une demande dans cet état est-elle encore modifiable (`CA-4`) ? */
export function modifiable(statut: StatutDemandePoste): boolean {
  return statut === 'BROUILLON';
}

/**
 * Les champs que `CA-4` ferme dès la soumission.
 *
 * Nommés un par un plutôt que « tout sauf le statut » : la liste est ce qu'on
 * relit pour savoir ce qui était figé quand la décision a été prise, et une
 * négation aurait rouvert d'office tout champ ajouté demain (`HRP-080`).
 *
 * Elle couvre le budget **et le périmètre**, que `CA-4` cite tous deux : un
 * intitulé, un département ou un type de contrat changés après validation
 * feraient du poste ouvert autre chose que le poste approuvé.
 */
export const CHAMPS_STRUCTURANTS_DEMANDE_POSTE = [
  'intitule',
  'departementId',
  'managerRecruteurId',
  'typeContrat',
  'budgetMin',
  'budgetMax',
  'motif',
  'dateSouhaitee',
  'experienceMinAnnees',
  'competences',
] as const;

export type ChampStructurantDemandePoste = (typeof CHAMPS_STRUCTURANTS_DEMANDE_POSTE)[number];

/** Motifs d'ouverture d'un poste (spécification). */
export const MOTIFS_DEMANDE_POSTE = ['CREATION', 'REMPLACEMENT', 'SURCROIT'] as const;

export type MotifDemandePoste = (typeof MOTIFS_DEMANDE_POSTE)[number];

/**
 * Types de contrat proposés à l'ouverture d'un poste.
 *
 * Déclarés **ici** et non sur le dossier employé, qui n'en porte aucun : le
 * jour où `EXI-EMP-02` en demandera un, il reprendra cette liste plutôt que
 * d'en ouvrir une seconde — deux vocabulaires auraient fini par ne pas dire
 * les mêmes mots sur le même contrat.
 */
export const TYPES_CONTRAT = [
  'CDI',
  'CDD',
  'STAGE',
  'ALTERNANCE',
  'INTERIM',
  'PRESTATION',
] as const;

export type TypeContrat = (typeof TYPES_CONTRAT)[number];

// ---------------------------------------------------------------------------
// CA-5 — le demandeur n'est jamais le valideur
// ---------------------------------------------------------------------------

/**
 * Qui ne peut en aucun cas trancher une étape de cette demande.
 *
 * **Deux comptes et non un**, à la différence des congés : là-bas le
 * demandeur *est* le sujet de la demande, ici une demande peut être déposée
 * par un chargé RH **pour** un manager recruteur. `CA-5` vise celui qui
 * soumet ; `RG-POS-01` vise celui qui recrutera. Les deux doivent sortir —
 * approuver un poste qu'on va soi-même pourvoir n'est pas une validation.
 *
 * Rendue comme une **liste**, parce que c'est sous cette forme que la
 * désignation s'en sert : le circuit saute un candidat qui y figure, il ne
 * refuse pas (`HRP-067`, `CA-6`).
 */
export function comptesEcartesDeLaDecision(demande: {
  demandeurUserId: string | null;
  managerRecruteurUserId: string | null;
}): string[] {
  return [demande.demandeurUserId, demande.managerRecruteurUserId].filter(
    (userId): userId is string => userId !== null,
  );
}

/** Les trois réponses possibles à « cette personne peut-elle trancher ? ». */
export type VerdictDecisionPoste = 'AUTORISE' | 'PARTIE_PRENANTE' | 'PAS_SON_ETAPE';

/**
 * Qui peut trancher l'étape en cours (`CA-5`).
 *
 * **Trois verdicts et non un booléen** (`HRP-085`, `HRP-091`, même forme) :
 * les deux refus n'appellent ni le même code HTTP ni la même correction.
 * « Vous êtes partie prenante » est un **403** opposable — la personne sait
 * que la demande existe, c'est la sienne —, « ce n'est pas votre étape » un
 * **403** aussi, mais qui se corrige en attendant son tour.
 *
 * La règle absolue l'emporte sur la désignation : une configuration ne peut
 * pas, même par erreur, faire approuver une demande par celui qui la dépose
 * ou par celui qui recrutera (`HRP-085`, `HRP-067`, même ordre).
 */
export function verdictDecisionPoste(contexte: {
  acteurUserId: string;
  ecartes: readonly string[];
  /** Comptes que l'étape en cours désigne. Vide : une population. */
  designes: readonly string[];
  /** Vrai quand l'étape vise une population dont l'acteur fait partie. */
  membreDeLaPopulation: boolean;
}): VerdictDecisionPoste {
  if (contexte.ecartes.includes(contexte.acteurUserId)) return 'PARTIE_PRENANTE';
  if (contexte.designes.includes(contexte.acteurUserId)) return 'AUTORISE';
  if (contexte.designes.length === 0 && contexte.membreDeLaPopulation) return 'AUTORISE';
  return 'PAS_SON_ETAPE';
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/** Longueur minimale du motif de refus d'une étape (`CA-3`). */
export const MOTIF_REFUS_POSTE_MIN = 10;

/** Codes de refus, portés par `details[].rule`. */
export const REFUS_DEMANDE_POSTE = {
  /** `CA-1`, `RG-POS-01` — ouvrir une demande qui n'est pas validée. */
  OUVERTURE_SANS_VALIDATION: 'poste-ouverture-sans-validation',
  /** Le geste n'existe pas depuis cet état. */
  TRANSITION_INTERDITE: 'poste-transition-interdite',
  /** `CA-4` — modifier une demande qui n'est plus en brouillon. */
  DEMANDE_FIGEE: 'poste-demande-figee',
  /** `CA-5` — demandeur ou manager recruteur. */
  PARTIE_PRENANTE: 'poste-partie-prenante',
  /** L'étape en cours ne désigne pas cette personne. */
  PAS_SON_ETAPE: 'poste-pas-son-etape',
  /** `CA-3` — un refus sans motif n'est pas un refus. */
  MOTIF_REQUIS: 'poste-motif-requis',
  /** La fourchette est incohérente, ou absente à la soumission. */
  BUDGET_INCOHERENT: 'poste-budget-incoherent',
  BUDGET_REQUIS: 'poste-budget-requis',
  /** Une compétence citée deux fois dans les exigences. */
  COMPETENCE_EN_DOUBLE: 'poste-competence-en-double',
  /**
   * Un niveau exigé au-delà de l'échelle de l'entreprise (`HRP-105`) : le
   * schéma borne à 10 pour tout le monde, l'échelle se lit au service.
   */
  NIVEAU_HORS_ECHELLE: 'poste-niveau-hors-echelle',
} as const;

export type CodeRefusDemandePoste = (typeof REFUS_DEMANDE_POSTE)[keyof typeof REFUS_DEMANDE_POSTE];

/**
 * La fourchette est-elle cohérente ?
 *
 * Les montants voyagent en **chaînes décimales** et se comparent en centimes
 * entiers : un budget est de l'argent, et le produit n'a jamais laissé entrer
 * un flottant dans un calcul monétaire (ADR 0001, `HRP-083`).
 */
export function fourchetteCoherente(min: string | null, max: string | null): boolean {
  if (min === null || max === null) return true;
  return centimes(min) <= centimes(max);
}

/** Une chaîne décimale en centimes entiers. `0` si elle n'en est pas une. */
export function centimes(montant: string): number {
  const trouvaille = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(montant.trim());
  if (!trouvaille) return 0;

  const [, signe, entiers, decimales = ''] = trouvaille;
  const valeur = Number(entiers) * 100 + Number(decimales.padEnd(2, '0'));
  return signe === '-' ? -valeur : valeur;
}

import {
  ecartPourCent,
  justificationRequise,
  type MotifSansSuggestion,
  type StatutRecommandationPrime,
} from './recommandation';

/**
 * Planification des primes d'une équipe (HRP-121, `REW-PLN-001`,
 * `EXI-PRI-03`).
 *
 * **Le total face au budget est ce qui rend l'arbitrage possible** — la
 * description du ticket le dit, et c'est la décision structurante : sans lui,
 * le manager découvre le dépassement à la soumission, **après** avoir
 * réparti, c'est-à-dire au moment où tout est à refaire.
 *
 * D'où une **fonction pure partagée** : `composerPlanification` est exécutée
 * par le serveur pour la réponse initiale et par l'écran à chaque frappe
 * (`HRP-082`, `HRP-107`, `HRP-118`, même engagement). Deux calculs séparés
 * auraient fini par se contredire, et c'est celui du navigateur qu'on aurait
 * cru au moment de décider.
 */

/**
 * L'enveloppe que ce manager arbitre : **la sienne, et aucune autre**.
 *
 * Elle voyage avec l'équipe plutôt que par le module des budgets, et ce n'est
 * pas un raccourci : `primes.budget.consulter` désigne une **autre
 * population** — Finance, RH, auditeur (`HRP-119`) — et l'accorder au manager
 * lui aurait ouvert les enveloppes de toute l'entreprise. Ici il lit un
 * chiffre, celui de son département, parce que `CA-3` le lui demande.
 *
 * `null` quand aucune enveloppe n'est allouée : **rien d'alloué n'est pas
 * zéro** (`HRP-083`, `HRP-092`) — un budget de zéro dirait « vous n'avez
 * droit à rien », l'absence dit « personne n'a encore voté ».
 */
export interface EnveloppePlanification {
  departementId: string;
  departement: string;
  exercice: number;
  alloueCentimes: number;
  /** `alloué + exceptions accordées` — ce qu'une approbation ne dépassera pas. */
  plafondCentimes: number;
  /** Ce qui reste après les primes **déjà approuvées**, toutes équipes confondues. */
  disponibleCentimes: number;
  /**
   * Les départements que l'enveloppe couvre — le sien seul, ou sa branche
   * quand le budget est consolidé (`HRP-119`, `CA-6`). Une ligne d'un autre
   * département puise dans une **autre** enveloppe, et l'additionner ici
   * aurait annoncé un dépassement qui n'existe pas — ou masqué celui qui
   * existe.
   */
  perimetre: readonly string[];
}

/** Une ligne du tableau : un collaborateur, un montant, un écart. */
export interface LignePlanificationPrime {
  employeId: string;
  employeNom: string;
  poste: string | null;
  departementId: string;
  departement: string;

  /** `null` tant que rien n'a été saisi : la ligne existe, pas la pièce. */
  recommandationId: string | null;
  statut: StatutRecommandationPrime | null;

  /** Centièmes de point, tel que `HRP-083` l'a figé. `null` sous `CA-6`. */
  scoreCentiemes: number | null;
  echelleMaximum: number | null;
  /** Centièmes de pour cent — la seule échelle commune (`HRP-117`). */
  scorePourCent: number | null;

  baseCentimes: number | null;
  montantSuggereCentimes: number | null;
  /**
   * `true` quand la suggestion est **figée sur la pièce**, `false` quand elle
   * vient d'être calculée pour l'affichage.
   *
   * La nuance compte : un salaire peut changer entre la lecture de l'écran et
   * la première saisie, et c'est la **réponse de l'écriture** qui fait foi
   * (`HRP-082`, l'autosauvegarde dont la réponse l'emporte). L'annoncer évite
   * qu'un chiffre provisoire passe pour un engagement.
   */
  suggestionFigee: boolean;
  /** `CA-6` — pourquoi il n'y a pas de suggestion. */
  motifSansSuggestion: MotifSansSuggestion | null;

  montantCentimes: number | null;
  justification: string | null;
  /**
   * `CA-2` — la tolérance d'écart, en centièmes de pour cent, **de la
   * politique qui couvre ce dossier**. Portée par la ligne et non par la
   * page : deux collaborateurs d'une même équipe peuvent relever de deux
   * politiques, et un seuil unique aurait exigé un mot de l'un sur la règle
   * de l'autre.
   */
  seuilJustification: number;

  modifiable: boolean;
}

/** `CA-3` — ce que le pied de tableau affiche, recalculé à chaque frappe. */
export interface TotauxPlanification {
  /** Somme des montants **saisis**. Les lignes vides ne valent pas zéro. */
  totalRecommandeCentimes: number;
  /** La part du total qui puise dans l'enveloppe affichée. */
  totalDansEnveloppeCentimes: number;
  /** Combien de lignes portent un montant, sur combien de collaborateurs. */
  lignesSaisies: number;
  lignes: number;
  /** `disponible − total`, signé. `null` sans enveloppe (`HRP-083`). */
  resteCentimes: number | null;
  /** `CA-4` — le besoin dépasse ce qui reste. Signalé, jamais bloquant. */
  horsEnveloppe: boolean;
  /** Les lignes qui exigent une justification et n'en portent pas. */
  justificationsManquantes: readonly string[];
}

export interface PlanificationPrime {
  campagneId: string;
  campagneNom: string;
  /** Exercice budgétaire, déduit de la fin de la période évaluée. */
  exercice: number;
  devise: string;
  /** `CA-8` — faux une fois la planification soumise (`planificationSoumise`). */
  modifiable: boolean;
  /** `CA-8` — vrai dès que la planification de cette équipe a été soumise. */
  soumise: boolean;
  enveloppe: EnveloppePlanification | null;
  lignes: readonly LignePlanificationPrime[];
  totaux: TotauxPlanification;
}

/**
 * `CA-3`, `CA-4` — les totaux, en **une fonction pure** partagée par le
 * serveur et l'écran.
 *
 * **Une ligne vide ne vaut pas zéro** (`HRP-083`, `HRP-092`) : elle n'entre
 * ni dans le total ni dans le compte des lignes saisies, sans quoi un
 * tableau à peine ouvert annoncerait « tout est réparti, il reste tout ».
 *
 * Le hors-enveloppe se juge sur le **disponible** et non sur l'alloué : ce
 * que ce manager peut encore engager est ce qui reste une fois les primes
 * déjà approuvées retirées, toutes équipes de son département confondues
 * (`HRP-119`).
 */
export function composerPlanification(
  lignes: readonly LignePlanificationPrime[],
  enveloppe: EnveloppePlanification | null,
): TotauxPlanification {
  let totalRecommandeCentimes = 0;
  let totalDansEnveloppeCentimes = 0;
  let lignesSaisies = 0;
  const perimetre = new Set(enveloppe?.perimetre ?? []);
  const justificationsManquantes: string[] = [];

  for (const ligne of lignes) {
    if (ligne.montantCentimes === null) continue;
    totalRecommandeCentimes += ligne.montantCentimes;
    if (perimetre.has(ligne.departementId)) totalDansEnveloppeCentimes += ligne.montantCentimes;
    lignesSaisies += 1;

    const exige = justificationRequise(
      ligne.montantCentimes,
      ligne.montantSuggereCentimes,
      ligne.seuilJustification,
    );
    if (exige && (ligne.justification ?? '').trim().length === 0) {
      justificationsManquantes.push(ligne.employeId);
    }
  }

  const resteCentimes =
    enveloppe === null ? null : enveloppe.disponibleCentimes - totalDansEnveloppeCentimes;

  return {
    totalRecommandeCentimes,
    totalDansEnveloppeCentimes,
    lignesSaisies,
    lignes: lignes.length,
    resteCentimes,
    horsEnveloppe: resteCentimes !== null && resteCentimes < 0,
    justificationsManquantes,
  };
}

/**
 * `CA-2` — l'écart d'une ligne, et s'il doit être motivé.
 *
 * Rendue **avec** la ligne plutôt que calculée à l'affichage : l'écran et le
 * serveur disent alors la même chose, et une case ouverte à l'écran est une
 * case que le serveur accepte (`HRP-070`, `HRP-082`).
 */
export function etatLigne(ligne: LignePlanificationPrime): {
  ecartPourCent: number | null;
  justificationRequise: boolean;
} {
  return {
    ecartPourCent: ecartPourCent(ligne.montantCentimes, ligne.montantSuggereCentimes),
    justificationRequise: justificationRequise(
      ligne.montantCentimes,
      ligne.montantSuggereCentimes,
      ligne.seuilJustification,
    ),
  };
}

/**
 * `CA-8` — la planification de cette équipe a-t-elle été soumise ?
 *
 * **Dérivé des statuts, jamais stocké** (`HRP-038`, `HRP-088`) : une table
 * « planification soumise » aurait été un second registre à tenir à côté des
 * recommandations, et c'est celui-là qu'on aurait oublié de rouvrir le jour
 * où `HRP-122` renverra une prime au manager.
 *
 * Soumise quand **au moins une** pièce a quitté le brouillon et **aucune**
 * n'y reste : un tableau à peine ouvert — aucune pièce — n'est pas soumis, et
 * une pièce renvoyée au brouillon par le circuit rouvre la saisie sans
 * qu'aucun drapeau ait à être rabattu (`HRP-087`, même effet).
 *
 * Exécutée par le serveur **et** par l'écran : la lecture seule qu'on voit
 * est celle que le serveur oppose (`HRP-070`, `HRP-082`).
 */
export function planificationSoumise(
  statuts: readonly (StatutRecommandationPrime | null)[],
): boolean {
  const pieces = statuts.filter((statut): statut is StatutRecommandationPrime => statut !== null);
  return pieces.length > 0 && pieces.every((statut) => statut !== 'BROUILLON');
}

/**
 * Les lignes **attendues** à la soumission.
 *
 * Un dossier qu'**aucune politique ne couvre** n'est pas éligible : il est
 * montré — le masquer ferait croire à un oubli de l'organigramme —, mais rien
 * n'est exigé pour lui. Tout autre collaborateur attend un montant, zéro
 * compris : « ne rien proposer » est une décision qui se saisit, pas une case
 * qu'on laisse vide et dont on ne sait plus si elle est oubliée (`HRP-084`,
 * « sans objet » n'est pas « non noté »).
 */
export function lignesAttendues(lignes: readonly LignePlanificationPrime[]): string[] {
  return lignes
    .filter((ligne) => ligne.motifSansSuggestion !== 'SANS_POLITIQUE')
    .filter((ligne) => ligne.montantCentimes === null)
    .map((ligne) => ligne.employeId);
}

export const REFUS_PLANIFICATION_PRIME = {
  /** `CA-8` — la planification de cette équipe est soumise. */
  SOUMISE: 'prime-planification-soumise',
  /** Des collaborateurs éligibles n'ont pas de montant. */
  INCOMPLETE: 'prime-planification-incomplete',
  /** `CA-2`, `CA-6` — des écarts ne sont pas motivés. */
  JUSTIFICATIONS_MANQUANTES: 'prime-planification-justifications-manquantes',
  /** Rien à soumettre : aucune ligne n'est au brouillon. */
  VIDE: 'prime-planification-vide',
} as const;

export type RefusPlanificationPrime =
  (typeof REFUS_PLANIFICATION_PRIME)[keyof typeof REFUS_PLANIFICATION_PRIME];

/** `GET /primes/campagnes` — les campagnes qui ont produit un score finalisé. */
export interface CampagnePlanification {
  id: string;
  nom: string;
  exercice: number;
  periodeFin: string;
}

/** `POST …/soumettre` — la réponse dit le hors-enveloppe (`CA-4`). */
export interface SoumissionPlanificationPrime {
  planification: PlanificationPrime;
  recommandationsSoumises: number;
  horsEnveloppe: boolean;
}

/**
 * `CA-9`, `RG-PRI-03` — **le manager ne figure jamais dans sa propre liste.**
 *
 * Sous une portée d'équipe le cas n'arrive pas : `equipeDirecte` exclut
 * celui qui la porte (`HRP-106`). Mais « par erreur de données » est
 * précisément ce que `CA-9` décrit — un rôle personnalisé en portée de
 * département ou d'entreprise (`HRP-098`), un rattachement saisi de travers —,
 * et « pas censé arriver » n'est pas une décision (`HRP-085`). Le retrait est
 * donc posé **sur la liste**, quelle que soit la portée qui l'a produite, et
 * la saisie le répète par un 403 (`HRP-120`).
 */
export function equipeSansSoi<T extends { id: string }>(
  dossiers: readonly T[],
  monDossierId: string | null,
): T[] {
  return monDossierId === null
    ? [...dossiers]
    : dossiers.filter((dossier) => dossier.id !== monDossierId);
}

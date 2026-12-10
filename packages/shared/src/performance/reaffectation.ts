/**
 * Réaffectation d'une évaluation en cours de campagne (HRP-088, `RG-EVA-07`,
 * `TST-018`).
 *
 * Six décisions portent ce fichier.
 *
 * **Le statut décide, et c'est une table.** `GESTES_CHANGEMENT_MANAGER` dit,
 * pour chaque statut, ce qu'un changement de manager produit — et rien
 * d'autre. Une suite de `if` dans le service aurait fait de `RG-EVA-07` une
 * règle qu'on relit dans une transaction, là où c'est exactement le genre de
 * règle qui s'éprouve sur un tableau de cas : la ligne `FINALISEE` est
 * `CA-4`, la ligne `SOUMISE` est `CA-2`, les deux premières sont `CA-1`.
 *
 * **Réaffecter n'efface rien.** La réaffectation ne touche **qu'à
 * l'évaluateur** : ni les notes, ni les commentaires, ni les synthèses. Ce
 * n'est pas une précaution, c'est la forme du geste — il n'existe aucun
 * chemin par lequel un changement d'organigramme viderait un brouillon,
 * parce que rien dans ce fichier ne nomme une réponse (`CA-3`).
 *
 * **L'auteur du brouillon ne se devine pas, il se note à l'écriture.** `CA-3`
 * demande que le brouillon repris soit attribué à son auteur. Le déduire à
 * la réaffectation — « c'était l'évaluateur sortant » — aurait menti dès la
 * deuxième mutation : A rédige, l'évaluation passe à B qui n'y touche pas,
 * puis à C, et c'est B qu'on aurait nommé. La saisie inscrit donc qui écrit
 * à **chaque** enregistrement, et la réaffectation n'a plus rien à décider.
 *
 * **La note complémentaire est le droit du successeur, pas une seconde
 * saisie** (`CA-2`, `CA-6`). Elle n'est ouverte que sur une évaluation
 * **soumise** : avant, il n'y a rien à compléter — l'évaluation lui revient
 * et il la rédige ; après la finalisation, l'acte est arrêté (`RG-EVA-06`)
 * et une note qui s'y ajouterait changerait après coup ce que l'évalué a
 * lu. La fenêtre est donc exactement celle où elle sert : entre la copie
 * rendue par le prédécesseur et la décision des RH, qu'elle éclaire.
 *
 * **Elle ne peut pas devenir une porte dérobée vers la saisie.** Le seul
 * statut qui l'ouvre est celui où la saisie est fermée pour tout le monde
 * (`etatSaisie`) : un successeur ne peut donc pas écrire une note *et*
 * modifier une note de la grille, non parce qu'on le lui refuse quelque
 * part, mais parce que les deux fenêtres sont disjointes par construction.
 *
 * **La règle absolue de `RG-EVA-02` passe devant** (`HRP-085`, même ordre).
 * Si l'acteur est l'évalué, il est refusé d'abord — avant même qu'on regarde
 * s'il serait par ailleurs le manager du jour. La situation n'est pas censée
 * exister (`HRP-037` refuse la boucle de longueur un), et « pas censé
 * exister » n'est pas une décision : une contrainte en base refuse aussi
 * qu'on signe une note sur sa propre évaluation.
 */

import { z } from 'zod';
import type { StatutEvaluation } from './campagne.schema';

// ---------------------------------------------------------------------------
// Le changement de manager — CA-1, CA-2, CA-4
// ---------------------------------------------------------------------------

/**
 * Ce qu'un changement de manager produit sur une évaluation.
 *
 * - `REAFFECTER` — le nouveau manager reprend l'évaluation, brouillon
 *   compris, et en est notifié (`CA-1`) ;
 * - `NOTE_COMPLEMENTAIRE` — la copie est rendue, elle reste celle de son
 *   auteur ; le successeur ne la reprend pas, il l'annote (`CA-2`) ;
 * - `INCHANGE` — l'évaluation est arrêtée, rien ne bouge (`CA-4`).
 */
export const GESTES_CHANGEMENT_MANAGER = ['REAFFECTER', 'NOTE_COMPLEMENTAIRE', 'INCHANGE'] as const;

export type GesteChangementManager = (typeof GESTES_CHANGEMENT_MANAGER)[number];

/**
 * `RG-EVA-07`, statut par statut.
 *
 * **Une table totale et non une négation** (`HRP-080`, `HRP-087`, même
 * règle) : « tout ce qui n'est pas soumis se réaffecte » aurait réaffecté
 * d'office un statut ajouté demain — une évaluation annulée, par exemple,
 * qui serait repartie dans la file d'un manager qui n'a personne à évaluer.
 *
 * `SOUMISE` est la décision du ticket : réaffecter effacerait le travail du
 * seul manager qui a observé la personne sur la période. `FINALISEE` et
 * `NON_REALISEE` sont arrêtées (`HRP-086`) et `ANNULEE` l'est aussi —
 * l'évalué est parti, il n'y a plus personne à évaluer.
 */
export const GESTES_CHANGEMENT_MANAGER_PAR_STATUT: Readonly<
  Record<StatutEvaluation, GesteChangementManager>
> = {
  A_FAIRE: 'REAFFECTER',
  BROUILLON: 'REAFFECTER',
  SOUMISE: 'NOTE_COMPLEMENTAIRE',
  FINALISEE: 'INCHANGE',
  NON_REALISEE: 'INCHANGE',
  ANNULEE: 'INCHANGE',
};

/** `CA-1`, `CA-2`, `CA-4` — fonction pure : un statut, un geste. */
export function gesteChangementManager(statut: StatutEvaluation): GesteChangementManager {
  return GESTES_CHANGEMENT_MANAGER_PAR_STATUT[statut];
}

/**
 * Les statuts que le changement de manager **réaffecte** (`CA-1`).
 *
 * Dérivés de la table et jamais écrits à côté (`HRP-080`, `HRP-084`, même
 * règle) : une seconde liste aurait pu dire autre chose qu'elle, et c'est
 * celle-là que le `where` du service aurait lue.
 */
export const STATUTS_REAFFECTABLES: readonly StatutEvaluation[] = (
  Object.keys(GESTES_CHANGEMENT_MANAGER_PAR_STATUT) as StatutEvaluation[]
).filter((statut) => GESTES_CHANGEMENT_MANAGER_PAR_STATUT[statut] === 'REAFFECTER');

// ---------------------------------------------------------------------------
// Le départ de l'évalué — CA-7
// ---------------------------------------------------------------------------

/**
 * Ce que le départ de l'évalué produit sur son évaluation (`CA-7`).
 *
 * `ANNULER` sur tout ce qui n'est pas arrêté, `INCHANGE` sur le reste —
 * **une évaluation finalisée reste finalisée** : c'est un acte de gestion
 * déjà rendu, sur lequel une prime a pu se fonder (`HRP-086`), et l'annuler
 * parce que la personne est partie reviendrait à défaire après coup ce
 * qu'elle a reçu. La base le refuserait d'ailleurs : une évaluation arrêtée
 * ne se modifie plus, hors réouverture (`HRP-087`).
 *
 * `SOUMISE` est annulée comme le reste, et c'est une décision : le départ
 * s'applique à sa date, les RH ont eu tout le préavis pour finaliser une
 * copie rendue, et laisser traîner une évaluation soumise d'un parti aurait
 * promis un entretien qui n'aura pas lieu.
 */
export const GESTES_DEPART_EVALUE = ['ANNULER', 'INCHANGE'] as const;

export type GesteDepartEvalue = (typeof GESTES_DEPART_EVALUE)[number];

export const GESTES_DEPART_PAR_STATUT: Readonly<Record<StatutEvaluation, GesteDepartEvalue>> = {
  A_FAIRE: 'ANNULER',
  BROUILLON: 'ANNULER',
  SOUMISE: 'ANNULER',
  FINALISEE: 'INCHANGE',
  NON_REALISEE: 'INCHANGE',
  // Idempotence : un second passage de la tâche des départs ne réécrit rien,
  // et n'a pas de drapeau à tenir pour le savoir (`HRP-038`, même forme).
  ANNULEE: 'INCHANGE',
};

/** `CA-7` — fonction pure : un statut, un geste. */
export function gesteDepartEvalue(statut: StatutEvaluation): GesteDepartEvalue {
  return GESTES_DEPART_PAR_STATUT[statut];
}

export const STATUTS_ANNULABLES: readonly StatutEvaluation[] = (
  Object.keys(GESTES_DEPART_PAR_STATUT) as StatutEvaluation[]
).filter((statut) => GESTES_DEPART_PAR_STATUT[statut] === 'ANNULER');

/**
 * Le motif d'annulation, `CA-7`.
 *
 * **Un code et non une phrase** : il voyage au journal d'audit et s'affiche
 * traduit (`HRP-028`, même règle que les notifications sans colonne de
 * texte). Il n'y en a qu'un aujourd'hui, et c'est volontaire — annuler une
 * évaluation n'est pas un geste qu'on offre aux RH, c'est une conséquence du
 * départ. Le jour où une seconde cause existera, elle s'ajoutera ici et le
 * journal dira laquelle des deux a joué.
 */
export const MOTIFS_ANNULATION = {
  /** L'évalué a quitté l'entreprise pendant la campagne. */
  EVALUE_PARTI: 'evaluation-evalue-parti',
} as const;

export type MotifAnnulation = (typeof MOTIFS_ANNULATION)[keyof typeof MOTIFS_ANNULATION];

// ---------------------------------------------------------------------------
// La note complémentaire — CA-2, CA-6
// ---------------------------------------------------------------------------

/**
 * `CA-2` — dix caractères au moins.
 *
 * La mesure d'un refus de congé (`HRP-062`) et non celle d'une réouverture
 * (`HRP-087`, vingt) : une note complémentaire **ajoute** un avis, elle ne
 * défait aucune décision déjà notifiée. Exiger vingt caractères pour « rien
 * à ajouter sur la période » aurait fait écrire des phrases pour rien.
 */
export const NOTE_COMPLEMENTAIRE_MIN = 10;
export const NOTE_COMPLEMENTAIRE_MAX = 4_000;

/**
 * Le corps d'une note complémentaire (`CA-2`).
 *
 * `.strict()` : ni auteur ni date dans la requête. Les deux viennent du
 * serveur — l'auteur de la session (`RG-SEC-02`, `HRP-060`), la date de
 * l'horloge —, et les accepter du client aurait permis de signer l'avis de
 * quelqu'un d'autre.
 */
export const noteComplementaireSchema = z
  .object({
    contenu: z.string().trim().min(NOTE_COMPLEMENTAIRE_MIN).max(NOTE_COMPLEMENTAIRE_MAX),
  })
  .strict();

export type NoteComplementaireInput = z.infer<typeof noteComplementaireSchema>;

/**
 * Une note complémentaire, telle que la fiche la rend (`CA-6`).
 *
 * L'auteur et la date voyagent **avec** le texte : une note affichée sans
 * eux se lirait comme une partie de l'évaluation, et c'est précisément ce
 * que `CA-6` interdit — « distinctement, avec son auteur et sa date ».
 */
export interface NoteComplementaire {
  id: string;
  contenu: string;
  auteur: { id: string; nom: string };
  ajouteeLe: string;
}

/**
 * Les statuts où une note complémentaire s'ajoute (`CA-2`).
 *
 * **`SOUMISE` seulement**, et la liste est dérivée de la table des gestes :
 * pouvoir annoter est exactement ce que `RG-EVA-07` accorde au successeur
 * là où il ne reprend pas la main.
 */
export const STATUTS_ANNOTABLES: readonly StatutEvaluation[] = (
  Object.keys(GESTES_CHANGEMENT_MANAGER_PAR_STATUT) as StatutEvaluation[]
).filter((statut) => GESTES_CHANGEMENT_MANAGER_PAR_STATUT[statut] === 'NOTE_COMPLEMENTAIRE');

/**
 * Qui peut ajouter une note, et pourquoi les autres ne peuvent pas.
 *
 * **Trois verdicts et non un booléen** (`HRP-085`, `HRP-086`, même forme) :
 * les refus n'ont ni le même code HTTP ni la même trace.
 *
 * - `SUCCESSEUR` — le manager **du jour**, qui n'est pas l'évaluateur figé ;
 * - `AUTO_EVALUATION` — l'évalué lui-même : **403 consigné** (`RG-EVA-02`) ;
 * - `TIERS` — quiconque d'autre, évaluateur d'origine compris : **404**,
 *   l'évaluation n'est pas lue, elle n'existe pas pour lui (`HRP-081`).
 *
 * **L'évaluateur figé est un tiers ici, et c'est le point.** S'il pouvait
 * annoter sa propre copie rendue, la note complémentaire serait devenue le
 * moyen de continuer à écrire après la soumission, sans passer par la
 * réouverture que `HRP-087` a rendue traçable et motivée.
 */
export const VERDICTS_NOTE = ['SUCCESSEUR', 'AUTO_EVALUATION', 'TIERS'] as const;

export type VerdictNote = (typeof VERDICTS_NOTE)[number];

export interface DesignationCourante {
  /** Le dossier évalué. */
  evalueId: string;
  /** L'évaluateur figé au lancement de la campagne (`HRP-078`). */
  evaluateurId: string | null;
  /** Le manager direct de l'évalué **aujourd'hui**. */
  managerActuelId: string | null;
}

/**
 * `CA-2`, `CA-6` — l'acteur peut-il annoter cette évaluation ?
 *
 * `acteurId` est le **dossier** du compte en session et jamais un
 * identifiant reçu du client (`HRP-060`, `HRP-068`, même règle).
 */
export function verdictNote(
  acteurId: string,
  designation: DesignationCourante,
  statut: StatutEvaluation,
): VerdictNote {
  // `RG-EVA-02` passe devant tout le reste (`HRP-085`, même ordre).
  if (acteurId === designation.evalueId) return 'AUTO_EVALUATION';
  if (!STATUTS_ANNOTABLES.includes(statut)) return 'TIERS';
  if (acteurId !== designation.managerActuelId) return 'TIERS';
  // L'évaluateur figé n'annote pas sa propre copie : il demande une
  // réouverture (`HRP-087`), qui laisse un motif.
  if (acteurId === designation.evaluateurId) return 'TIERS';
  return 'SUCCESSEUR';
}

// ---------------------------------------------------------------------------
// L'évaluation sans évaluateur — CA-5
// ---------------------------------------------------------------------------

/**
 * Une évaluation que plus personne ne porte (`CA-5`).
 *
 * **Signalée, jamais supprimée ni réattribuée d'office** : la hiérarchie est
 * une décision humaine (`HRP-025`, `HRP-038`, même arbitrage), et désigner
 * au hasard un évaluateur parmi les RH chargerait quelqu'un sans qu'il l'ait
 * su tout en dédouanant les autres (`HRP-063`).
 *
 * Le rapport est **dérivé, jamais stocké** : il se lit de la base au moment
 * où on le regarde, et un rapport enregistré se périmerait à la première
 * réaffectation (`HRP-038`, `HRP-087`, même règle).
 */
export interface EvaluationSansEvaluateur {
  id: string;
  campagneId: string;
  campagne: string;
  employeId: string;
  employe: string;
  statut: StatutEvaluation;
  /** L'évaluateur qui portait l'évaluation avant d'être retiré. */
  ancienEvaluateur: string | null;
}

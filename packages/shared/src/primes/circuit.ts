import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { cheminDeLaDemande, type EtapeWorkflow, type FaitsDemande } from '../workflow/circuit';
import { arrondirDivision } from '../calculs/arrondi';
import { CENTIEMES_DE_POUR_CENT } from './politique';
import {
  SEUIL_JUSTIFICATION_PAR_DEFAUT,
  justificationRequise,
  type StatutRecommandationPrime,
} from './recommandation';

/**
 * Circuit RH → Finance → autorisation des primes (HRP-122, `EXI-PRI-04`).
 *
 * **Le moteur est celui de `HRP-067`, pour la troisième fois.** Ce fichier
 * n'écrit aucun parcours : `cheminDeLaDemande` dit quelles étapes une prime
 * traverse, `resoudreEtape` dit qui les tient. Ce qu'il ajoute est ce que le
 * moteur ne sait pas et n'a pas à savoir — **ce que vaut une étape pour une
 * prime**.
 *
 * Quatre décisions portent ce fichier.
 *
 *  • **Deux portes, fixées par le produit ; des étapes, configurées par
 *    l'entreprise.** `EXI-PRI-04` impose une validation RH **puis** une
 *    approbation Finance, et ce sont deux permissions distinctes
 *    (`primes.prime.valider`, `primes.prime.approuver`). Le circuit configuré
 *    dit **qui** et **combien de fois** ; la **dernière** étape traversée est
 *    toujours l'approbation Finance, toutes les autres sont des validations.
 *    Un circuit de primes qui n'aurait qu'une étape ferait approuver par la
 *    Finance ce que les RH n'ont jamais vu — d'où le refus au schéma du
 *    circuit (`REFUS_WORKFLOW.PRIMES_DEUX_ETAPES`).
 *  • **La position voyage sur chaque prime, pas sur la campagne.** `CA-6`
 *    renvoie une ligne au manager **sans bloquer les autres** : la ligne
 *    revient plus tard, seule, et rentre au début du circuit pendant que ses
 *    voisines sont déjà en Finance. Un état porté par la campagne aurait dû
 *    choisir entre les deux.
 *  • **Un lot n'est pas une table, c'est une question** : « les primes de
 *    cette campagne, de ce département, à cette étape ». Il se **dérive**
 *    (`HRP-038`, `HRP-088`) — une table de lots se serait périmée au premier
 *    renvoi de ligne.
 *  • **Renvoyer, c'est un cran en arrière, et le premier cran est le
 *    manager** (`CA-4`, `HRP-087` : un pas en arrière déclaré). Rejeter en
 *    Finance rend le lot aux RH ; rejeter aux RH le rend au manager, en
 *    brouillon, parce que c'est lui seul qui peut corriger un montant.
 */

/** Les deux portes d'`EXI-PRI-04`. */
export const PORTES_PRIME = ['VALIDATION_RH', 'APPROBATION_FINANCE'] as const;

export type PortePrime = (typeof PORTES_PRIME)[number];

/**
 * La permission qui ouvre chaque porte — et qui définit sa **population de
 * recours** quand l'étape ne désigne personne (`HRP-063`, `HRP-067`).
 *
 * `PERMISSION_POPULATION_PAR_DOMAINE` ne suffit pas ici : il ne connaît
 * qu'une population par domaine, et une approbation Finance reportée sur
 * « ceux qui valident les primes » serait revenue aux RH — c'est-à-dire
 * exactement la confusion que les deux portes existent pour empêcher.
 */
export const PERMISSION_PAR_PORTE: Readonly<Record<PortePrime, Permission>> = {
  VALIDATION_RH: PERMISSIONS.PRIMES_PRIME_VALIDER,
  APPROBATION_FINANCE: PERMISSIONS.PRIMES_PRIME_APPROUVER,
};

/**
 * Le circuit qui s'applique quand l'entreprise n'en a configuré aucun
 * (`HRP-067`, `CA-1` : l'absence de circuit est un circuit).
 *
 * Deux étapes de **population** — ni manager, ni personne nommée : les RH
 * puis la Finance, chacune par la permission de sa porte. Une entreprise n'a
 * donc rien à configurer pour que `EXI-PRI-04` tienne.
 */
export const CIRCUIT_PRIME_IMPLICITE: readonly EtapeWorkflow[] = [
  { position: 1, typeValideur: 'RH', valideurRef: null, condition: null, echeanceJours: null },
  { position: 2, typeValideur: 'RH', valideurRef: null, condition: null, echeanceJours: null },
];

/** Les statuts d'une prime **dans** le circuit — ceux qui portent une étape. */
export const STATUTS_EN_CIRCUIT: readonly StatutRecommandationPrime[] = [
  'RECOMMANDEE',
  'VALIDEE_RH',
];

/** Ce qu'une entrée d'historique a fait (`CA-7`). */
export const ACTIONS_CIRCUIT_PRIME = [
  /** La prime entre en circuit : soumission du manager. */
  'SOUMISE',
  /** Une étape accordée — validation intermédiaire ou approbation finale. */
  'ACCORDEE',
  /** `CA-4` — le lot entier revient d'un cran. */
  'RENVOYEE_LOT',
  /** `CA-5`, `CA-6` — cette ligne seule revient au manager. */
  'RENVOYEE_LIGNE',
] as const;

export type ActionCircuitPrime = (typeof ACTIONS_CIRCUIT_PRIME)[number];

/** Longueurs du motif d'un renvoi, dites une fois (`HRP-062`, `HRP-106`). */
export const MOTIF_RENVOI_PRIME_MIN = 10;
export const MOTIF_RENVOI_PRIME_MAX = 1000;

export const REFUS_CIRCUIT_PRIME = {
  /** Aucune prime de ce département n'attend à cette étape. */
  LOT_INTROUVABLE: 'prime-lot-introuvable',
  /** Le lot attend l'autre porte : une validation n'approuve pas, et l'inverse. */
  MAUVAISE_PORTE: 'prime-lot-mauvaise-porte',
  /** Une ligne a bougé entre la lecture et la décision : quelqu'un a tranché. */
  LOT_MODIFIE: 'prime-lot-modifie',
  /** `RG-PRI-03` — nul ne valide ni n'approuve sa propre prime. */
  PROPRE_DOSSIER: 'prime-lot-propre-dossier',
  /** L'étape désigne quelqu'un d'autre. */
  PAS_SON_ETAPE: 'prime-lot-pas-son-etape',
  /** `CA-4` — un renvoi sans motif est la première source de litige. */
  MOTIF_REQUIS: 'prime-lot-motif-requis',
  /** Une ligne rejetée n'appartient pas à ce lot. */
  LIGNE_HORS_LOT: 'prime-lot-ligne-hors-lot',
  /**
   * `HRP-123`, `RG-PRI-03` — ce compte a déjà traité une autre étape de ce
   * dossier : recommandé, ou accordé une étape à une autre position.
   */
  CUMUL_ETAPES: 'prime-lot-cumul-etapes',
} as const;

export type RefusCircuitPrime = (typeof REFUS_CIRCUIT_PRIME)[keyof typeof REFUS_CIRCUIT_PRIME];

// ---------------------------------------------------------------------------
// Le parcours d'une prime
// ---------------------------------------------------------------------------

/** Les faits d'une prime, tels qu'une condition d'étape les interroge. */
export function faitsDePrime(montantCentimes: number | null): FaitsDemande {
  return { montant: montantCentimes ?? undefined };
}

/**
 * Le chemin d'une prime : les étapes applicables, **ou le circuit implicite**.
 *
 * Un circuit configuré dont moins de deux étapes s'appliquent ne tient pas
 * `EXI-PRI-04` ; le schéma du circuit l'empêche déjà (première et dernière
 * étapes inconditionnelles), et ce repli tient la règle pour les versions
 * enregistrées avant lui plutôt que de laisser une prime n'être approuvée
 * que par la Finance.
 */
export function cheminDePrime(
  etapes: readonly EtapeWorkflow[] | null,
  montantCentimes: number | null,
): EtapeWorkflow[] {
  if (etapes === null || etapes.length === 0) return [...CIRCUIT_PRIME_IMPLICITE];
  const chemin = cheminDeLaDemande(etapes, faitsDePrime(montantCentimes));
  return chemin.length >= 2 ? chemin : [...CIRCUIT_PRIME_IMPLICITE];
}

/**
 * La porte d'une étape : la **dernière** du chemin est l'approbation Finance,
 * toutes les autres sont des validations.
 *
 * `null` quand la position n'est pas sur le chemin — une prime dont l'étape
 * a disparu du circuit est une incohérence, pas une validation par défaut.
 */
export function porteDeLEtape(
  chemin: readonly EtapeWorkflow[],
  position: number,
): PortePrime | null {
  const index = chemin.findIndex((etape) => etape.position === position);
  if (index === -1) return null;
  return index === chemin.length - 1 ? 'APPROBATION_FINANCE' : 'VALIDATION_RH';
}

/**
 * Le statut d'une prime **qui attend** à cette étape.
 *
 * La première étape attend une prime `RECOMMANDEE` ; toute étape suivante
 * attend une prime déjà validée une fois (`VALIDEE_RH`). Un renvoi d'un cran
 * (`CA-4`) relit donc le statut de l'étape d'arrivée ici, et non dans une
 * seconde table qui aurait fini par ne pas dire la même chose.
 */
export function statutAEtape(
  chemin: readonly EtapeWorkflow[],
  position: number,
): StatutRecommandationPrime {
  const index = chemin.findIndex((etape) => etape.position === position);
  return index <= 0 ? 'RECOMMANDEE' : 'VALIDEE_RH';
}

/** Où une prime se trouve après un geste. `position` nulle : hors circuit. */
export interface IssuePrime {
  statut: StatutRecommandationPrime;
  position: number | null;
}

/** L'étape où entre une prime qu'on soumet (`CA-1`). */
export function entreeEnCircuit(chemin: readonly EtapeWorkflow[]): IssuePrime {
  const premiere = chemin[0];
  return { statut: 'RECOMMANDEE', position: premiere?.position ?? 1 };
}

/**
 * `CA-2`, `CA-3` — l'étape accordée : la suivante, ou l'autorisation.
 *
 * **`AUTORISEE` directement, sans s'arrêter sur `APPROUVEE`** : `CA-3` dit
 * que l'approbation Finance « fait passer les primes à `autorisee` », et un
 * état intermédiaire que rien ne franchit serait un statut sans geste.
 * `APPROUVEE` reste au vocabulaire, compté comme engageant (`HRP-119`).
 */
export function issueAccordee(chemin: readonly EtapeWorkflow[], position: number): IssuePrime {
  const index = chemin.findIndex((etape) => etape.position === position);
  const suivante = index === -1 ? undefined : chemin[index + 1];
  if (!suivante) return { statut: 'AUTORISEE', position: null };
  return { statut: 'VALIDEE_RH', position: suivante.position };
}

/**
 * `CA-4` — le lot renvoyé revient **d'un cran** : à l'étape précédente, ou au
 * manager quand il n'y en a pas.
 */
export function issueRenvoiLot(chemin: readonly EtapeWorkflow[], position: number): IssuePrime {
  const index = chemin.findIndex((etape) => etape.position === position);
  const precedente = index <= 0 ? undefined : chemin[index - 1];
  if (!precedente) return { statut: 'BROUILLON', position: null };
  return { statut: statutAEtape(chemin, precedente.position), position: precedente.position };
}

/**
 * `CA-6` — la ligne rejetée retourne **au manager**, quelle que soit l'étape.
 *
 * Pas d'un cran : un montant ne se corrige que là où il s'écrit, et le
 * renvoyer aux RH depuis la Finance aurait demandé aux RH de réécrire une
 * recommandation qui n'est pas la leur.
 */
export const ISSUE_RENVOI_LIGNE: IssuePrime = { statut: 'BROUILLON', position: null };

// ---------------------------------------------------------------------------
// HRP-123 — la séparation des tâches
// ---------------------------------------------------------------------------

/**
 * Pourquoi un compte ne peut pas traiter une prime (`HRP-123`, `RG-PRI-03`).
 *
 * **Deux règles, souvent confondues, et deux motifs** : nul ne traite **sa
 * propre** prime ; nul ne traite **deux étapes** du même dossier, même pour un
 * tiers. La première se corrige en passant la main, la seconde aussi — mais
 * l'une dit « c'est vous », l'autre « vous y avez déjà touché », et un
 * auditeur ne vient pas chercher la même chose derrière les deux (`HRP-061`,
 * `HRP-070`, même partage).
 */
export const MOTIFS_ECARTEMENT_PRIME = ['PROPRE_DOSSIER', 'CUMUL_ETAPES'] as const;

export type MotifEcartementPrime = (typeof MOTIFS_ECARTEMENT_PRIME)[number];

/** Un geste de l'historique, tel que la séparation le relit. */
export interface GesteCircuitPrime {
  action: ActionCircuitPrime;
  position: number | null;
  acteurId: string | null;
}

/**
 * Les gestes du **cycle en cours** : depuis la dernière soumission.
 *
 * Une prime renvoyée au manager puis resoumise recommence un circuit : le
 * valideur RH de mars n'a pas « déjà traité » la prime corrigée d'avril à une
 * autre étape s'il la valide de nouveau à la sienne. Les gestes sont attendus
 * **dans l'ordre chronologique**.
 */
export function gestesDuCycle(gestes: readonly GesteCircuitPrime[]): GesteCircuitPrime[] {
  let debut = 0;
  gestes.forEach((geste, index) => {
    if (geste.action === 'SOUMISE') debut = index;
  });
  return gestes.slice(debut);
}

/**
 * Les comptes que la séparation écarte **de cette étape** (`HRP-123`,
 * contrôle 2) : l'auteur de la recommandation, celui qui l'a soumise, et
 * quiconque a accordé une **autre** étape du cycle.
 *
 * Fondé sur les **acteurs effectifs** et jamais sur les rôles : dans une PME,
 * le même compte est Manager, Responsable RH et Approbateur Finance, et un
 * contrôle par rôle n'aurait rien séparé. **La même étape n'est pas une
 * autre étape** : un lot renvoyé par la Finance revient au valideur RH qui
 * l'avait accordé, et c'est lui qui doit le reprendre (`HRP-122`, `CA-4`).
 * Un renvoi ne compte pas comme une étape franchie — il n'a rien accordé.
 */
export function acteursEcartesDeLEtape(
  gestes: readonly GesteCircuitPrime[],
  position: number,
  recommandeurUserId: string | null,
): string[] {
  const ecartes = new Set<string>();
  if (recommandeurUserId) ecartes.add(recommandeurUserId);
  for (const geste of gestesDuCycle(gestes)) {
    if (!geste.acteurId) continue;
    if (geste.action === 'SOUMISE') ecartes.add(geste.acteurId);
    if (geste.action === 'ACCORDEE' && geste.position !== position) ecartes.add(geste.acteurId);
  }
  return [...ecartes];
}

/**
 * Ce compte peut-il traiter cette prime à cette étape ? `null` : oui.
 *
 * **Le propre dossier l'emporte sur le cumul** (`HRP-085`, même ordre) : un
 * compte qui a recommandé sa propre prime est d'abord le bénéficiaire.
 */
export function motifEcartement(entree: {
  acteurUserId: string;
  titulaireUserId: string | null;
  recommandeurUserId: string | null;
  gestes: readonly GesteCircuitPrime[];
  position: number;
}): MotifEcartementPrime | null {
  if (entree.titulaireUserId !== null && entree.titulaireUserId === entree.acteurUserId) {
    return 'PROPRE_DOSSIER';
  }
  const ecartes = acteursEcartesDeLEtape(entree.gestes, entree.position, entree.recommandeurUserId);
  return ecartes.includes(entree.acteurUserId) ? 'CUMUL_ETAPES' : null;
}

/** Le code de refus de chaque motif. */
export const REFUS_PAR_MOTIF_ECARTEMENT: Readonly<Record<MotifEcartementPrime, RefusCircuitPrime>> =
  {
    PROPRE_DOSSIER: REFUS_CIRCUIT_PRIME.PROPRE_DOSSIER,
    CUMUL_ETAPES: REFUS_CIRCUIT_PRIME.CUMUL_ETAPES,
  };

// ---------------------------------------------------------------------------
// La décision sur un lot
// ---------------------------------------------------------------------------

const motifSchema = z.string().trim().min(MOTIF_RENVOI_PRIME_MIN).max(MOTIF_RENVOI_PRIME_MAX);

/**
 * `CA-4`, `CA-5` — accorder un lot en en rejetant des lignes, ou le renvoyer.
 *
 * `etape` voyage dans le corps : un lot est « ce qui attend **ici** », et une
 * décision prise sur une page affichée avant qu'une ligne revienne ne doit
 * pas trancher, par la même adresse, des primes qui viennent d'arriver.
 */
export const deciderLotPrimeSchema = z
  .object({
    etape: z.number().int().min(1),
    decision: z.enum(['ACCORDEE', 'RENVOYEE']),
    motif: motifSchema.nullish(),
    rejets: z
      .array(z.object({ recommandationId: z.string().uuid(), motif: motifSchema }).strict())
      .max(500)
      .default([]),
  })
  .strict()
  .superRefine((valeur, contexte) => {
    if (valeur.decision === 'RENVOYEE' && !valeur.motif) {
      contexte.addIssue({
        code: 'custom',
        path: ['motif'],
        message: REFUS_CIRCUIT_PRIME.MOTIF_REQUIS,
      });
    }
    // Renvoyer le lot entier **et** en rejeter des lignes dirait deux choses
    // contraires sur les mêmes primes : laquelle retient-on ?
    if (valeur.decision === 'RENVOYEE' && valeur.rejets.length > 0) {
      contexte.addIssue({
        code: 'custom',
        path: ['rejets'],
        message: REFUS_CIRCUIT_PRIME.LIGNE_HORS_LOT,
      });
    }
    const vues = new Set<string>();
    valeur.rejets.forEach((rejet, index) => {
      if (vues.has(rejet.recommandationId)) {
        contexte.addIssue({
          code: 'custom',
          path: ['rejets', index, 'recommandationId'],
          message: REFUS_CIRCUIT_PRIME.LIGNE_HORS_LOT,
        });
      }
      vues.add(rejet.recommandationId);
    });
  });

export type DeciderLotPrimeInput = z.infer<typeof deciderLotPrimeSchema>;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/**
 * Une prime d'un lot, telle que l'écran `REW-APP-001` la reçoit (`HRP-124`).
 *
 * **`CA-7` est une forme, pas un filtre** (`HRP-072`, `HRP-090`, `HRP-094`,
 * même technique) : la ligne porte le **score** et rien de ce que
 * l'évaluation dit en mots — aucun champ où un commentaire, un point fort ou
 * une note complémentaire entrerait. La Finance ne peut donc pas les lire,
 * et les RH non plus par cet écran : ils jugent un montant, pas une copie.
 */
export interface LignePrimeEnCircuit {
  recommandationId: string;
  employeId: string;
  employeNom: string;
  montantCentimes: number;
  montantSuggereCentimes: number | null;
  /** Centièmes de pour cent signés ; `null` sans suggestion (`HRP-121`). */
  ecartPourCent: number | null;
  justification: string | null;
  statut: StatutRecommandationPrime;
  /** Le score figé dans le détail du calcul, en centièmes de pour cent. */
  scorePourCent: number | null;
  /** `null` quand aucune évaluation finalisée n'a porté la suggestion. */
  evaluationFinalisee: boolean;
  anomalies: readonly AnomaliePrime[];
  recommandeurId: string;
  recommandeurNom: string;
}

// ---------------------------------------------------------------------------
// HRP-124 — les aides à la décision
// ---------------------------------------------------------------------------

/**
 * Ce qui mérite qu'on s'arrête sur une ligne (`REW-APP-001`).
 *
 * Une **liste déclarée** (`HRP-080`, `HRP-089`) : les signaux **situent, ils
 * ne bloquent pas** — aucun n'empêche d'accorder, et c'est le dépassement
 * budgétaire **au serveur** qui bloque, pas son affichage (`HRP-119`).
 */
export const ANOMALIES_PRIME = ['ECART_SUGGERE', 'SANS_EVALUATION'] as const;

export type AnomaliePrime = (typeof ANOMALIES_PRIME)[number];

/**
 * Les anomalies d'une ligne — **la règle de justification de `HRP-121`**,
 * relue et non réécrite.
 *
 * « Écart important » est exactement l'écart qui exige un mot du manager :
 * un seuil d'affichage distinct du seuil de justification aurait signalé
 * comme anomalie un montant que la politique tolère, ou l'inverse
 * (`RG-REP-01`, une seule définition). Sans évaluation finalisée, il n'y a
 * pas d'écart à mesurer : c'est l'autre anomalie, et non les deux.
 */
export function anomaliesDeLigne(ligne: {
  montantCentimes: number;
  montantSuggereCentimes: number | null;
  seuilJustification: number | null;
  evaluationFinalisee: boolean;
}): AnomaliePrime[] {
  const anomalies: AnomaliePrime[] = [];
  if (!ligne.evaluationFinalisee) anomalies.push('SANS_EVALUATION');
  if (
    ligne.montantSuggereCentimes !== null &&
    justificationRequise(
      ligne.montantCentimes,
      ligne.montantSuggereCentimes,
      ligne.seuilJustification ?? SEUIL_JUSTIFICATION_PAR_DEFAUT,
    )
  ) {
    anomalies.push('ECART_SUGGERE');
  }
  return anomalies;
}

/** L'enveloppe d'un lot, telle que l'écran la confronte au total. */
export interface BudgetLotPrime {
  plafondCentimes: number;
  approuveCentimes: number;
  disponibleCentimes: number;
  /** `disponible − total du lot`, signé : négatif quand le lot dépasse. */
  ecartCentimes: number;
  /** Le lot, accordé en entier, dépasserait le disponible. */
  depassement: boolean;
}

/**
 * `CA-6` — un manager, face à ce que la politique suggérait.
 *
 * **Le rapport des moyennes, et sur les seules lignes comparables** : une
 * prime sans suggestion n'a rien à quoi se rapporter, et la compter dans le
 * numérateur aurait gonflé le rapport du manager dont l'équipe n'a pas été
 * évaluée. Sur les mêmes lignes, le rapport des moyennes **est** le rapport
 * des sommes, et c'est ainsi qu'il se calcule — une division au lieu de deux.
 */
export interface ComparaisonManagerPrime {
  recommandeurId: string;
  recommandeurNom: string;
  lignes: number;
  lignesComparables: number;
  moyenneRecommandeeCentimes: number | null;
  moyenneSuggereeCentimes: number | null;
  /** Centièmes de pour cent : 12 000 = 120 % du suggéré. `null` : rien à comparer. */
  rapportPourCent: number | null;
}

/**
 * `CA-6` — la comparaison entre managers, **du plus généreux au plus
 * économe**.
 *
 * Elle **situe, elle ne juge pas** (`HRP-089`, même retenue) : « recommande
 * systématiquement le maximum » se lit dans un rapport durablement au-dessus
 * de 100 %, et aucun seuil n'en fait une faute. **Rien de comparable n'est
 * pas 100 %** (`HRP-083`) : le rapport vaut `null` et va en queue.
 */
export function comparerManagers(
  lignes: readonly {
    recommandeurId: string;
    recommandeurNom: string;
    montantCentimes: number;
    montantSuggereCentimes: number | null;
  }[],
): ComparaisonManagerPrime[] {
  const parManager = new Map<
    string,
    { nom: string; lignes: number; comparables: number; recommande: number; suggere: number }
  >();
  for (const ligne of lignes) {
    const cumul = parManager.get(ligne.recommandeurId) ?? {
      nom: ligne.recommandeurNom,
      lignes: 0,
      comparables: 0,
      recommande: 0,
      suggere: 0,
    };
    cumul.lignes += 1;
    if (ligne.montantSuggereCentimes !== null) {
      cumul.comparables += 1;
      cumul.recommande += ligne.montantCentimes;
      cumul.suggere += ligne.montantSuggereCentimes;
    }
    parManager.set(ligne.recommandeurId, cumul);
  }

  const comparaison = [...parManager.entries()].map(([recommandeurId, cumul]) => ({
    recommandeurId,
    recommandeurNom: cumul.nom,
    lignes: cumul.lignes,
    lignesComparables: cumul.comparables,
    moyenneRecommandeeCentimes:
      cumul.comparables === 0 ? null : arrondirDivision(cumul.recommande, cumul.comparables),
    moyenneSuggereeCentimes:
      cumul.comparables === 0 ? null : arrondirDivision(cumul.suggere, cumul.comparables),
    rapportPourCent:
      cumul.suggere === 0
        ? null
        : arrondirDivision(cumul.recommande * CENTIEMES_DE_POUR_CENT, cumul.suggere),
  }));

  return comparaison.sort((a, b) => {
    if (a.rapportPourCent === b.rapportPourCent)
      return a.recommandeurNom.localeCompare(b.recommandeurNom);
    if (a.rapportPourCent === null) return 1;
    if (b.rapportPourCent === null) return -1;
    return b.rapportPourCent - a.rapportPourCent;
  });
}

/** `HRP-124` — la file d'une porte : ses lots et la comparaison des managers. */
export interface FilePrimes {
  porte: PortePrime;
  lots: readonly LotPrime[];
  /** Sur les lignes **de la file**, celles que l'appelant peut traiter. */
  comparaison: readonly ComparaisonManagerPrime[];
}

/** Un lot : les primes d'une campagne et d'un département, à une étape. */
export interface LotPrime {
  campagneId: string;
  campagneNom: string;
  departementId: string;
  departementNom: string;
  etape: number;
  porte: PortePrime;
  devise: string;
  totalCentimes: number;
  lignes: readonly LignePrimeEnCircuit[];
  /** `HRP-124`, `CA-1` — `null` quand aucun budget n'est alloué pour l'exercice. */
  budget: BudgetLotPrime | null;
  /** `HRP-124`, `CA-1` — le nombre de lignes portant au moins une anomalie. */
  lignesEnAnomalie: number;
  /**
   * `HRP-123`, `CA-7` — les primes de ce lot que **l'appelant** ne peut pas
   * traiter, comptées par motif. Elles ne figurent pas dans `lignes` : la
   * vue d'ensemble dit pourquoi le lot paraît plus court, sans nommer les
   * dossiers retirés.
   */
  ecartees: Readonly<Record<MotifEcartementPrime, number>>;
}

/** Le résultat d'une décision sur un lot. */
export interface DecisionLotPrime {
  accordees: number;
  autorisees: number;
  renvoyees: number;
  /**
   * `HRP-123` — les primes laissées à l'étape parce que l'appelant ne peut
   * pas les traiter. Elles attendent un autre acteur, et ne bloquent pas le
   * reste du lot (`HRP-122`, `CA-6`, même principe).
   */
  ecartees: readonly { recommandationId: string; motif: MotifEcartementPrime }[];
}

/** `CA-7` — une entrée de l'historique d'une prime. */
export interface EtapeHistoriquePrime {
  action: ActionCircuitPrime;
  /** L'étape tranchée ; nulle à la soumission. */
  position: number | null;
  depuis: StatutRecommandationPrime;
  vers: StatutRecommandationPrime;
  /** Le montant **au moment du geste**, figé : une prime renvoyée change. */
  montantCentimes: number;
  motif: string | null;
  acteurId: string | null;
  acteurNom: string | null;
  le: string;
}

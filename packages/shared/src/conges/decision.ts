/**
 * Décision sur une demande de congé (HRP-062, écran `LEA-REQ-002`).
 *
 * Valider, refuser, annuler : trois gestes, une seule table de transitions.
 * Tout ce qui se décide **sans la base** se décide ici, en fonctions pures —
 * c'est la même raison qu'en `HRP-061` : une table de transitions s'éprouve
 * comme une table, pas à travers une transaction.
 *
 * Trois décisions tiennent le reste.
 *
 *  • **Le statut de départ est une liste, pas une négation.** « Tout sauf
 *    traitée » aurait accepté `BROUILLON` le jour où un brouillon existera,
 *    et un brouillon validé serait une absence que personne n'a demandée.
 *  • **L'obligation du motif est portée par la décision**, pas par l'écran
 *    ni par un `if` au fond d'un service : `EXI-CON-04` l'exige au refus, et
 *    un refus sans explication est la première source de litige sur ce type
 *    d'outil. Elle vaut donc pour tout appelant, formulaire ou non.
 *  • **Une demande déjà traitée n'est pas « introuvable », elle est en
 *    conflit** (`CA-4`) : le second valideur doit apprendre **qui** a tranché
 *    et **quand**, sinon il recommence, puis téléphone.
 *
 * `HRP-064` a ajouté l'annulation par l'employé. Elle n'a pas fait une
 * quatrième décision : annuler reste **un** geste, dont les règles dépendent
 * de **qui** annule — `regimeAnnulation` est cette table-là. Deux gestes
 * nommés « annuler (employé) » et « annuler (RH) » auraient dupliqué la
 * transition, le mouvement de solde et l'audit pour une seule différence.
 *
 * Hors de ce fichier : la restitution du solde (`HRP-058`).
 */

import { z } from 'zod';
import type { Decompte, JourDecompte } from './decompte';
import type { AbsenceCollegue, DemandeFiche, StatutDemande } from './demande.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/** Les trois gestes qui ferment une demande. */
export const DECISIONS_DEMANDE = ['VALIDER', 'REFUSER', 'ANNULER'] as const;

export type DecisionDemande = (typeof DECISIONS_DEMANDE)[number];

export const decisionDemandeSchema = z.enum(DECISIONS_DEMANDE);

/** Le statut qu'une décision produit. */
export const STATUT_APRES_DECISION: Readonly<Record<DecisionDemande, StatutDemande>> = {
  VALIDER: 'VALIDEE',
  REFUSER: 'REFUSEE',
  ANNULER: 'ANNULEE',
};

/**
 * Les statuts de départ admis, par décision.
 *
 * `ANNULER` part des **deux** statuts vivants (`HRP-064`) : une demande en
 * attente qu'on retire et une absence accordée qu'on défait sont le même
 * geste vu du solde — un mouvement de libération — et elles ne diffèrent que
 * par ce que `regimeAnnulation` décide.
 *
 * Énumérer les départs plutôt que d'exclure les arrivées fait que la case
 * manquante se voit : « tout sauf traitée » accepterait `BROUILLON` le jour
 * où il existera, et un brouillon validé serait une absence que personne n'a
 * demandée.
 */
export const STATUTS_DECIDABLES: Readonly<Record<DecisionDemande, readonly StatutDemande[]>> = {
  VALIDER: ['EN_ATTENTE'],
  REFUSER: ['EN_ATTENTE'],
  ANNULER: ['EN_ATTENTE', 'VALIDEE'],
};

/**
 * Le motif est-il **inconditionnellement** obligatoire (`EXI-CON-04`, `CA-2`) ?
 *
 * Au refus, oui : il retire quelque chose à quelqu'un, et l'employé doit lire
 * pourquoi. À la validation, non : « votre congé est accordé » n'appelle pas
 * d'explication.
 *
 * À l'annulation, **cela dépend de qui annule** (`HRP-064`, `CA-6`), et c'est
 * pourquoi la case vaut `false` ici plutôt que `true` : retirer sa propre
 * demande ne retire rien à personne, exiger dix caractères pour le faire
 * serait une formalité sans destinataire. Retirer celle d'un autre, si — et
 * c'est `regimeAnnulation` qui le dit, parce que la table n'a pas accès à la
 * relation entre l'acteur et le dossier.
 */
export const MOTIF_OBLIGATOIRE: Readonly<Record<DecisionDemande, boolean>> = {
  VALIDER: false,
  REFUSER: true,
  ANNULER: false,
};

/**
 * Longueur minimale d'un motif, comme partout où un motif lève ou défait
 * une décision sur cette plateforme (`HRP-021`, `HRP-061`) : « non » n'est
 * pas une explication.
 */
export const MOTIF_DECISION_MIN = 10;
export const MOTIF_DECISION_MAX = 500;

/** Codes de refus, portés par `details[].rule`. */
export const REFUS_DECISION = {
  /** `CA-4` — la demande a déjà été tranchée. Les paramètres disent par qui. */
  DEJA_TRAITEE: 'decision-deja-traitee',
  /** `CA-2` — refuser ou annuler sans motif. */
  MOTIF_REQUIS: 'decision-motif-requis',
  /**
   * `HRP-064`, `CA-3` — la période a commencé, et c'est **le demandeur** qui
   * voulait annuler : l'absence est en cours, son annulation relève des RH.
   *
   * Un code distinct de `DEJA_TRAITEE` parce que la réponse à donner n'est
   * pas la même : là il faut rafraîchir, ici il faut décrocher son téléphone.
   */
  ANNULATION_RESERVEE_RH: 'decision-annulation-reservee-rh',
  /**
   * `RG-CON-04`, `TST-012` — nul ne décide de sa propre demande.
   *
   * **403 et non 404** : la demande est la sienne, il la voit, et lui
   * répondre « introuvable » sur son propre congé serait incompréhensible.
   * Ce n'est pas un problème de portée, c'est une séparation des rôles.
   */
  AUTO_VALIDATION: 'decision-auto-validation',
} as const;

export type CodeRefusDecision = (typeof REFUS_DECISION)[keyof typeof REFUS_DECISION];

// ---------------------------------------------------------------------------
// Les règles
// ---------------------------------------------------------------------------

/**
 * La transition est-elle permise depuis ce statut ?
 *
 * Une table, consultée — et non une suite de `if` répartie entre le service
 * et le contrôleur, qui aurait fini par diverger du jour où `HRP-064` ouvre
 * un départ de plus.
 */
export function transitionDecisionAutorisee(
  statut: StatutDemande,
  decision: DecisionDemande,
): boolean {
  return STATUTS_DECIDABLES[decision].includes(statut);
}

/** Le motif fourni satisfait-il l'obligation de cette décision ? */
export function motifSuffisant(decision: DecisionDemande, motif: string | null): boolean {
  if (!MOTIF_OBLIGATOIRE[decision]) return true;
  return motifAssezLong(motif);
}

/**
 * La mesure seule, sans l'obligation.
 *
 * Extraite pour l'annulation (`HRP-064`), dont l'obligation ne se lit pas
 * dans une table indexée par la décision : « assez long » et « exigé » sont
 * deux questions, et les mêler aurait obligé à passer le régime à une
 * fonction qui n'a rien à en savoir.
 */
export function motifAssezLong(motif: string | null): boolean {
  return (motif ?? '').trim().length >= MOTIF_DECISION_MIN;
}

/**
 * La période a-t-elle commencé (`CA-7`) ?
 *
 * Comparaison de chaînes `AAAA-MM-JJ`, dont l'ordre lexicographique est
 * l'ordre chronologique : pas de `Date`, donc pas de fuseau à se tromper.
 * Le **premier jour compte comme commencé** : à midi, la matinée est déjà
 * prise, et restituer des jours dont une partie a été vécue serait créer du
 * solde — c'est le prorata que `HRP-064` traitera.
 */
export function periodeCommencee(debut: string, aujourdhui: string): boolean {
  return debut <= aujourdhui;
}

// ---------------------------------------------------------------------------
// L'annulation (HRP-064)
// ---------------------------------------------------------------------------

/** Ce qu'il faut savoir pour dire sous quel régime une annulation tombe. */
export interface ContexteAnnulation {
  statut: StatutDemande;
  /** Premier jour de l'absence, en `AAAA-MM-JJ`. */
  debut: string;
  aujourdhui: string;
  /** L'acteur est-il le demandeur lui-même (`estSaPropreDemande`) ? */
  parLeDemandeur: boolean;
}

/**
 * Le régime d'une annulation : ouverte ou non, motivée ou non, au prorata ou
 * non.
 *
 * Les trois réponses sortent **ensemble** parce qu'elles viennent de la même
 * lecture de la situation ; les calculer à trois endroits aurait produit un
 * écran qui demande un motif là où le serveur n'en veut pas.
 */
export interface RegimeAnnulation {
  /** Le geste est-il ouvert à cet acteur, dans cet état ? */
  autorise: boolean;
  /**
   * Le code à opposer quand il ne l'est pas, `null` sinon.
   *
   * Les autres champs restent **renseignés** même alors : ils décrivent le
   * régime qui s'appliquerait, ce qui permet à l'écran de dire « cette
   * absence a commencé : les RH peuvent l'annuler, au prorata » plutôt que de
   * se contenter d'un bouton gris.
   */
  refus: CodeRefusDecision | null;
  /** Un motif d'au moins `MOTIF_DECISION_MIN` caractères est-il exigé ? */
  motifObligatoire: boolean;
  /** La restitution se limite-t-elle aux jours non encore écoulés (`CA-6`) ? */
  prorata: boolean;
}

/**
 * Qui peut annuler quoi, et à quelles conditions (`HRP-064`).
 *
 * Trois décisions tiennent cette table.
 *
 *  • **Retirer sa demande n'est pas la refuser.** `EXI-ESP-06` en fait un
 *    droit de l'employé, sans approbation et sans justification : personne
 *    n'a rien perdu, et exiger un motif pour un geste qu'on s'adresse à
 *    soi-même n'apprendrait rien à personne. Annuler celle d'un **autre**,
 *    en revanche, se justifie toujours (`CA-6`).
 *  • **C'est la période, et non le statut, qui ferme la porte au demandeur.**
 *    Une absence qui a commencé est en partie vécue : la défaire est une
 *    décision RH, pas une correction de saisie (`CA-3`).
 *  • **Une demande en attente n'a pas de prorata**, même commencée. Elle ne
 *    retient qu'une réservation — rien n'a été consommé, il n'y a donc rien
 *    à proratiser, et poser son congé en retard ne doit pas coûter les jours
 *    déjà passés.
 */
export function regimeAnnulation(contexte: ContexteAnnulation): RegimeAnnulation {
  const { statut, debut, aujourdhui, parLeDemandeur } = contexte;

  // Le prorata ne concerne que ce qui a été **pris**, donc une demande
  // validée dont le premier jour est derrière nous.
  const enCours = statut === 'VALIDEE' && periodeCommencee(debut, aujourdhui);
  const motifObligatoire = !parLeDemandeur;

  if (!transitionDecisionAutorisee(statut, 'ANNULER')) {
    return {
      autorise: false,
      refus: REFUS_DECISION.DEJA_TRAITEE,
      motifObligatoire,
      prorata: false,
    };
  }

  // `CA-3` — « contactez les RH », et non « impossible » : l'absence peut
  // encore être annulée, simplement pas par cette porte.
  if (enCours && parLeDemandeur) {
    return {
      autorise: false,
      refus: REFUS_DECISION.ANNULATION_RESERVEE_RH,
      // Ce que les RH, elles, auront à fournir.
      motifObligatoire: true,
      prorata: true,
    };
  }

  return { autorise: true, refus: null, motifObligatoire, prorata: enCours };
}

/**
 * Les demi-journées **non encore écoulées** d'une absence (`CA-6`).
 *
 * Calculée sur le détail jour par jour du décompte et non sur une
 * soustraction de totaux : le mi-temps du matin, le jour férié au milieu de
 * la période et la demi-journée de fin ne se déduisent pas d'une différence
 * de dates — ils sont déjà tranchés par `calculerJoursDecomptes` (`HRP-059`),
 * seul auteur de cette question dans le produit.
 *
 * Le jour courant est **écoulé** : à midi, la matinée est prise, et rendre
 * la journée entière créerait du solde — c'est la même convention que
 * `periodeCommencee`.
 */
export function demiJourneesRestantes(jours: readonly JourDecompte[], aujourdhui: string): number {
  return jours
    .filter((jour) => jour.date > aujourdhui)
    .reduce((total, jour) => total + jour.demiJournees, 0);
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

const motifLibre = z.string().trim().max(MOTIF_DECISION_MAX);
const motifExige = z.string().trim().min(MOTIF_DECISION_MIN).max(MOTIF_DECISION_MAX);

/** Validation : le motif est facultatif, et c'est voulu. */
export const validerDemandeSchema = z.object({ motif: motifLibre.nullish() });

/**
 * Refus : le motif est **exigé par le schéma** (`EXI-CON-04`, `TST-011`).
 *
 * Exigé là, et pas seulement au formulaire : l'écran n'est pas le seul
 * chemin d'écriture, et un refus muet posté à la main serait exactement le
 * litige que la règle existe pour éviter.
 */
export const refuserDemandeSchema = z.object({ motif: motifExige });

/**
 * Annulation : le motif est **facultatif au schéma**, et exigé plus loin.
 *
 * L'obligation dépend de **qui annule** (`HRP-064`, `CA-6`), c'est-à-dire de
 * la relation entre l'acteur en session et le dossier visé — une information
 * qu'un schéma de corps de requête n'a pas et ne doit pas avoir. Elle est
 * donc posée là où elle se connaît : la fonction pure `regimeAnnulation`, le
 * service, et le déclencheur en base, qui compare le décideur au demandeur.
 * L'exiger ici aurait obligé l'employé à justifier le retrait de sa propre
 * demande, ce que `EXI-ESP-06` ne demande pas.
 */
export const annulerDemandeSchema = z.object({ motif: motifLibre.nullish() });

export type ValiderDemandeInput = z.infer<typeof validerDemandeSchema>;
export type RefuserDemandeInput = z.infer<typeof refuserDemandeSchema>;
export type AnnulerDemandeInput = z.infer<typeof annulerDemandeSchema>;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/** Qui demande, tel que l'écran du valideur le présente (`CA-1`). */
export interface DemandeurDemande {
  employeId: string;
  nom: string;
  poste: string;
  departement: string | null;
  site: string | null;
}

/** Ce qui a été décidé, quand et par qui (`CA-1`, `CA-4`). */
export interface DecisionPrise {
  statut: StatutDemande;
  le: string;
  /** Nom du décideur, ou `null` si son compte n'est plus rattaché. */
  parNom: string | null;
  motif: string | null;
}

/**
 * Ce que l'écran `LEA-REQ-002` reçoit (`CA-1`).
 *
 * **Le contexte fait la valeur de l'écran** : un manager décide mieux en
 * voyant que trois personnes de son équipe sont déjà absentes cette
 * semaine. Il est donc assemblé au serveur, en une requête — laisser
 * l'écran appeler quatre endpoints aurait rendu la page utile seulement
 * une fois la dernière réponse arrivée, et aurait surtout permis de
 * l'afficher sans elle.
 *
 * Les champs qu'une permission ferme sont **`null`, jamais absents** : la
 * différence entre « pas le droit » et « pas de solde » doit se lire, et
 * `soldeLisible` dit laquelle des deux situations on regarde (`HRP-040`).
 */
export interface DemandeDetail extends DemandeFiche {
  demandeur: DemandeurDemande;
  /** Le détail jour par jour : il explique le décompte, il ne l'engage pas. */
  decompte: Decompte;
  /** Le solde est-il lisible par l'appelant (`conges.solde.consulter`) ? */
  soldeLisible: boolean;
  /** Disponible **avant** la demande, en demi-journées. `null` si fermé. */
  soldeDemiJournees: number | null;
  /** Ce qu'il reste une fois la demande déduite — elle l'est dès son dépôt. `null` si fermé. */
  soldeApresDemiJournees: number | null;
  /** Le type retranche-t-il un solde ? Faux pour un congé sans solde. */
  decompteDuSolde: boolean;
  /** Absences validées de l'équipe sur la période (`CA-1`, `RG-CON-05`). */
  absencesEquipe: readonly AbsenceCollegue[];
  /** Demandes récentes du demandeur, la plus récente d'abord (`CA-1`). */
  historique: readonly DemandeFiche[];
  /** La décision, une fois prise. `null` tant que la demande est en attente. */
  decision: DecisionPrise | null;
  /** L'appelant peut-il trancher (`conges.demande.valider`) ? */
  peutDecider: boolean;
  /**
   * `HRP-127` — l'appelant tranche **au nom de** ce délégant, ou `null`.
   * Dit à l'écran pour que la délégation ne se découvre pas dans l'audit.
   */
  agissantPour: { nom: string } | null;
  /** Ce que l'annulation donnerait, pour cet appelant (`HRP-064`). */
  annulation: AnnulationVue;
}

/**
 * L'annulation telle que l'écran doit la présenter (`HRP-064`).
 *
 * Elle est **calculée au serveur**, comme le reste du contexte : l'écran ne
 * sait ni qui détient `conges.demande.annuler` sur ce dossier, ni quel jour
 * on est pour le serveur, ni combien de demi-journées un jour férié retire
 * du milieu de la période. Les recalculer au navigateur aurait fait une
 * deuxième vérité, et c'est elle que l'employé lirait au moment de décider.
 *
 * **Rien ne s'annule sans que le nombre de jours rendus soit annoncé**, dans
 * le même esprit que l'aperçu de `HRP-057` : au prorata, « vous récupérez 3
 * jours sur 5 » est exactement ce qu'on cherche à savoir avant de confirmer.
 */
export interface AnnulationVue extends RegimeAnnulation {
  /**
   * Demi-journées qui seraient rendues.
   *
   * Un **plafond annoncé**, pas une promesse : l'écriture relit les
   * mouvements de la demande et ne rend jamais plus que ce qui est
   * effectivement retenu (`HRP-058`).
   */
  restitutionDemiJournees: number;
}

/** Le nombre de demandes récentes du demandeur montrées au valideur. */
export const HISTORIQUE_DEMANDES_MAX = 5;

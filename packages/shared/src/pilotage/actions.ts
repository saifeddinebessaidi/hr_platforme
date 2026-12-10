/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * Une question, une réponse : **quelqu'un doit-il faire quelque chose, et
 * avant quand ?** Si rien n'est en retard ni dû aujourd'hui, l'écran le dit
 * en une phrase ; sinon il nomme **qui** doit agir, **sur quoi** et **pour
 * quand**, avec un lien vers l'écran où le geste se fait.
 *
 * Trois décisions tiennent ce fichier.
 *
 *  • **Aucune règle n'est écrite ici.** Le retard d'une demande de congé est
 *    celui de `HRP-065` / `HRP-066` (`rappelsDus`, `retardDepuisLesRappels`),
 *    celui d'une évaluation celui du suivi de campagne (`HRP-092`), l'horizon
 *    d'un document celui du tableau de bord (`HRP-096`). Ce module **range**
 *    ce que d'autres ont décidé : un second « en retard » aurait fini par ne
 *    pas coïncider avec la relance effectivement partie.
 *  • **La gravité est une liste déclarée** (`HRP-080`), du plus pressant au
 *    plus calme, et « tout est vert » se lit sur elle : aucune action
 *    `EN_RETARD` ni `AUJOURDHUI`. Ce qui vient (`BIENTOT`) se montre sans
 *    rougir l'écran — prévenir n'est pas alerter.
 *  • **Une section par source, close sur son état** (`HRP-069`) : une panne
 *    du calcul des évaluations n'efface pas les congés, et une section que
 *    l'appelant n'a pas le droit de lire est **absente**, pas vide — vide
 *    dirait « rien à faire » là où l'on ne sait pas.
 */

import { decalerDeJours } from '../calculs/dates';
// Le délai est celui du tableau de bord (`HRP-065`), importé et non recopié.
import { DELAI_TRAITEMENT_JOURS, joursEcoules } from '../conges/calendrier';
import { rappelsDus, retardDepuisLesRappels } from '../conges/rappels';
import type { Carte } from '../moi/mon-espace.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/** Du plus pressant au plus calme — l'ordre est celui de l'écran. */
export const SEVERITES_ACTION = ['EN_RETARD', 'AUJOURDHUI', 'BIENTOT'] as const;

export type SeveriteAction = (typeof SEVERITES_ACTION)[number];

/** Les gravités qui demandent un geste aujourd'hui : elles font « pas vert ». */
export const SEVERITES_A_TRAITER: readonly SeveriteAction[] = ['EN_RETARD', 'AUJOURDHUI'];

/**
 * Jusqu'où « bientôt » regarde, en jours civils.
 *
 * Une semaine : assez pour préparer, trop court pour noyer l'écran. Une
 * **constante** et non un réglage (`HRP-046`, `HRP-066`) — aucun critère ne
 * demandait de le régler, et une table sans écran est une promesse vide.
 */
export const HORIZON_BIENTOT_JOURS = 7;

/**
 * Éléments nommés par action. Au-delà, le nombre suffit et le lien mène à
 * l'écran complet : vingt noms se lisent, deux cents se parcourent ailleurs.
 */
export const ELEMENTS_PAR_ACTION = 20;

/**
 * Les sources, dans l'ordre de l'écran.
 *
 * `MODIFICATIONS_DOSSIER` est le point d'extension réservé aux demandes de
 * modification d'un dossier en attente d'approbation : déclarée ici pour que
 * l'écran sache la nommer, elle n'est rendue que lorsque son service existe.
 */
export const SOURCES_ACTION = [
  'CONGES',
  'EVALUATIONS',
  'CHECKLISTS',
  'DOCUMENTS',
  'MODIFICATIONS_DOSSIER',
] as const;

export type SourceAction = (typeof SOURCES_ACTION)[number];

/**
 * Qui doit agir.
 *
 * `RH` est une **population**, pas une personne (`HRP-063`) : une demande
 * confiée aux RH n'a pas de nom à afficher, et en choisir un chargerait
 * quelqu'un au hasard. `PERSONNE` sans compte possible reste nommée.
 */
export type Responsable =
  | { type: 'PERSONNE'; id: string; nom: string }
  | { type: 'RH' }
  /** Tâche de checklist sans titulaire (`HRP-055`) : à attribuer. */
  | { type: 'PERSONNE_A_DESIGNER' };

export interface ElementAction {
  id: string;
  /** Ce qu'on lit : un nom de demandeur, un titre de document, une tâche. */
  libelle: string;
  /**
   * La personne concernée quand le libellé n'est pas elle — le dossier d'une
   * tâche de checklist, le titulaire d'un document. Données, pas phrases :
   * l'écran compose le français (`HRP-006`).
   */
  sujet: string | null;
  /** Une période d'absence, pour une demande de congé. */
  periode: { debut: string; fin: string } | null;
  /** Échéance propre à l'élément, date civile. */
  echeance: string | null;
  severite: SeveriteAction;
  /** Écran où le geste se fait, pour cet élément. */
  lien: string | null;
}

/** La relance d'un évaluateur (`HRP-092`), quand elle est possible. */
export interface RelanceEvaluateur {
  campagneId: string;
  evaluateurId: string;
}

export interface ActionPilotage {
  /** Stable d'un appel à l'autre : clé de liste à l'écran. */
  cle: string;
  source: SourceAction;
  severite: SeveriteAction;
  responsable: Responsable;
  /** Le total, même quand les éléments sont tronqués. */
  nombre: number;
  /** L'échéance la plus proche (ou la plus dépassée) du groupe. */
  echeance: string | null;
  /** Contexte du groupe : nom d'une campagne, par exemple. */
  contexte: string | null;
  /** Écran où l'on traite le groupe ; `null` quand seuls les éléments en ont un. */
  lien: string | null;
  elements: readonly ElementAction[];
  /** `null` quand aucune relance n'existe, ou qu'elle est déjà partie. */
  relance: RelanceEvaluateur | null;
  /** Une relance est possible mais déjà envoyée aujourd'hui (`HRP-092`, `CA-4`). */
  relanceeAujourdhui: boolean;
}

export interface SectionActions {
  source: SourceAction;
  actions: Carte<readonly ActionPilotage[]>;
}

export interface ActionsDuJour {
  /** Le jour du **serveur** (`HRP-046`) : une seule horloge pour l'écran. */
  date: string;
  /** Aucune action `EN_RETARD` ni `AUJOURDHUI`, **et** aucune section en échec. */
  aJour: boolean;
  /** Compte par gravité, toutes sections lisibles confondues. */
  compte: Readonly<Record<SeveriteAction, number>>;
  /** Seules les sections que l'appelant peut lire. */
  sections: readonly SectionActions[];
}

// ---------------------------------------------------------------------------
// Règles de rangement — fonctions pures
// ---------------------------------------------------------------------------

/** Rang d'une gravité, plus petit = plus pressant. */
export function rangSeverite(severite: SeveriteAction): number {
  return SEVERITES_ACTION.indexOf(severite);
}

/** La plus pressante de plusieurs gravités. */
export function plusPressante(severites: readonly SeveriteAction[]): SeveriteAction {
  return severites.reduce<SeveriteAction>(
    (pire, s) => (rangSeverite(s) < rangSeverite(pire) ? s : pire),
    'BIENTOT',
  );
}

/**
 * Gravité d'une échéance **sans tolérance** : passée, c'est un retard ; ce
 * jour, c'est aujourd'hui ; dans l'horizon, c'est bientôt ; au-delà, rien.
 *
 * Sert aux tâches de checklist (`HRP-055` : « échue et non faite » veut dire
 * échéance **strictement** passée — le jour même, la tâche est encore à
 * l'heure) et aux documents, avec l'horizon du tableau de bord
 * (`JOURS_HORIZON_ALERTE`, `HRP-096`) : un renouvellement se prépare.
 */
export function severiteDEcheance(
  echeance: string,
  aujourdhui: string,
  horizon: number = HORIZON_BIENTOT_JOURS,
): SeveriteAction | null {
  const ecart = joursEcoules(aujourdhui, echeance);
  if (ecart < 0) return 'EN_RETARD';
  if (ecart === 0) return 'AUJOURDHUI';
  if (ecart <= horizon) return 'BIENTOT';
  return null;
}

/**
 * Gravité d'une demande de congé en attente — lue sur les rappels de
 * `HRP-066`, jamais recalculée.
 *
 *  • relance ou escalade dues → `EN_RETARD` : c'est le jour où le courriel
 *    part, et l'écran ne peut pas dire « à l'heure » ce matin-là ;
 *  • urgence due (absence dans moins de deux jours, ou commencée) →
 *    `AUJOURDHUI` : il faut trancher maintenant ;
 *  • sinon → `BIENTOT`, avec pour échéance le jour où la relance partira.
 */
export function severiteDemandeConge(
  demande: { soumiseLe: string; debut: string },
  aujourdhui: string,
): { severite: SeveriteAction; echeance: string } {
  const dus = rappelsDus(demande, aujourdhui);
  const echeance = echeanceDemandeConge(demande);
  if (retardDepuisLesRappels(dus) !== 'AUCUN') return { severite: 'EN_RETARD', echeance };
  if (dus.includes('URGENCE')) return { severite: 'AUJOURDHUI', echeance };
  return { severite: 'BIENTOT', echeance };
}

/**
 * La date avant laquelle une demande doit être tranchée : le jour de la
 * relance (`HRP-065`, délai de traitement), ou le premier jour de l'absence
 * s'il vient avant — on ne valide pas un congé après qu'il a commencé.
 */
export function echeanceDemandeConge(demande: { soumiseLe: string; debut: string }): string {
  const relance = decalerDeJours(demande.soumiseLe.slice(0, 10), DELAI_TRAITEMENT_JOURS);
  return relance < demande.debut ? relance : demande.debut;
}

/**
 * Gravité d'une demande de modification de dossier en attente d'approbation.
 *
 * Elle n'a pas d'échéance propre : c'est une **validation qui attend**, et le
 * délai de traitement est celui des validations de congés (`HRP-065`) — deux
 * jours, après quoi elle est en retard. Avant, elle est à traiter
 * aujourd'hui : un changement de poste ou de manager en suspens bloque la
 * fiche, et ce n'est pas « bientôt » qu'on veut l'approuver.
 */
export function severiteChangementDossier(
  creeLe: string,
  aujourdhui: string,
): { severite: SeveriteAction; echeance: string } {
  const echeance = decalerDeJours(creeLe.slice(0, 10), DELAI_TRAITEMENT_JOURS);
  return { severite: echeance <= aujourdhui ? 'EN_RETARD' : 'AUJOURDHUI', echeance };
}

/**
 * Gravité d'un évaluateur dans une campagne lancée (`HRP-081`, `HRP-092`).
 *
 * Le retard vient du suivi (`enRetard`, échéance **atteinte**) ; ce qui reste
 * à rendre devient pressant le jour de la clôture et visible dans l'horizon.
 * `joursRestants` est celui du suivi, signé.
 */
export function severiteEvaluateur(
  groupe: { aRendre: number; enRetard: number },
  joursRestants: number | null,
): SeveriteAction | null {
  if (groupe.aRendre === 0) return null;
  if (groupe.enRetard > 0) return 'EN_RETARD';
  if (joursRestants === null) return null;
  if (joursRestants <= 0) return 'AUJOURDHUI';
  if (joursRestants <= HORIZON_BIENTOT_JOURS) return 'BIENTOT';
  return null;
}

/**
 * Regroupe des éléments par responsable, en une action chacun.
 *
 * La gravité du groupe est celle de son élément le plus pressant, son
 * échéance la plus ancienne ; les éléments sont triés du plus pressant au
 * plus calme puis par échéance, et **tronqués** à `ELEMENTS_PAR_ACTION` —
 * le nombre, lui, reste le total.
 */
export function regrouperParResponsable(
  source: SourceAction,
  lignes: readonly { responsable: Responsable; element: ElementAction }[],
  lien: (responsable: Responsable) => string | null,
): ActionPilotage[] {
  const groupes = new Map<string, { responsable: Responsable; elements: ElementAction[] }>();
  for (const { responsable, element } of lignes) {
    const cle = cleResponsable(responsable);
    const groupe = groupes.get(cle) ?? { responsable, elements: [] };
    groupe.elements.push(element);
    groupes.set(cle, groupe);
  }

  const actions = [...groupes.entries()].map(([cle, groupe]) => {
    const elements = [...groupe.elements].sort(comparerElements);
    return {
      cle: `${source}:${cle}`,
      source,
      severite: plusPressante(elements.map((e) => e.severite)),
      responsable: groupe.responsable,
      nombre: elements.length,
      echeance: premiereEcheance(elements),
      contexte: null,
      lien: lien(groupe.responsable),
      elements: elements.slice(0, ELEMENTS_PAR_ACTION),
      relance: null,
      relanceeAujourdhui: false,
    } satisfies ActionPilotage;
  });

  return trierActions(actions);
}

/** Du plus pressant au plus calme, puis par échéance, puis par clé — ordre total. */
export function trierActions<T extends ActionPilotage>(actions: readonly T[]): T[] {
  return [...actions].sort(
    (a, b) =>
      rangSeverite(a.severite) - rangSeverite(b.severite) ||
      comparerDates(a.echeance, b.echeance) ||
      a.cle.localeCompare(b.cle),
  );
}

/**
 * Compose la réponse : compte par gravité et verdict « à jour ».
 *
 * Une section **en échec n'est pas verte** : on ne sait pas, et dire « rien à
 * relancer » devant une panne serait le pire des messages.
 */
export function composerActionsDuJour(
  date: string,
  sections: readonly SectionActions[],
): ActionsDuJour {
  const compte: Record<SeveriteAction, number> = { EN_RETARD: 0, AUJOURDHUI: 0, BIENTOT: 0 };
  let enEchec = false;
  for (const section of sections) {
    if (section.actions.etat === 'erreur') {
      enEchec = true;
      continue;
    }
    for (const action of section.actions.valeur) compte[action.severite] += 1;
  }
  const aJour = !enEchec && SEVERITES_A_TRAITER.every((s) => compte[s] === 0);
  return { date, aJour, compte, sections };
}

// ---------------------------------------------------------------------------
// Internes
// ---------------------------------------------------------------------------

function cleResponsable(responsable: Responsable): string {
  return responsable.type === 'PERSONNE' ? `P:${responsable.id}` : responsable.type;
}

function comparerDates(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function comparerElements(a: ElementAction, b: ElementAction): number {
  return (
    rangSeverite(a.severite) - rangSeverite(b.severite) ||
    comparerDates(a.echeance, b.echeance) ||
    a.id.localeCompare(b.id)
  );
}

function premiereEcheance(elements: readonly ElementAction[]): string | null {
  return elements.reduce<string | null>(
    (premiere, e) => (comparerDates(e.echeance, premiere) < 0 ? e.echeance : premiere),
    null,
  );
}

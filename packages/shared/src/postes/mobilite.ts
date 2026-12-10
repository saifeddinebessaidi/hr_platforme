import { ajouterMois, decalerDeJours } from '../calculs/dates';
import { EMPLOYE_STATUTS, type EmployeStatut } from '../employes/employe.schema';

/**
 * Mobilité interne : politique, éligibilité et fenêtre (HRP-112, `EXI-POS-05`,
 * `EXI-POS-08`, `RG-POS-02`).
 *
 * Tout ce qui se décide **sans la base** se décide ici (`HRP-061`,
 * `HRP-106`) : qui est éligible, à quelle date il le deviendra, et jusqu'à
 * quand une candidature interne est recevable.
 *
 * Quatre décisions portent ce fichier.
 *
 *  • **L'absence de politique est une politique** (`HRP-067`, `HRP-110`, même
 *    forme). `HRP-113` livrera l'écran et la table ; en attendant,
 *    `POLITIQUE_MOBILITE_PAR_DEFAUT` s'applique et **n'exclut personne** :
 *    une entreprise qui n'a rien décidé ne doit pas découvrir que le produit
 *    a décidé à sa place (`HRP-099`, « zéro n'est pas jamais »). Le jour où
 *    la table existera, c'est la valeur lue qui remplacera ce défaut — pas la
 *    règle, qui est ici et nulle part ailleurs.
 *  • **Non éligible n'est pas invisible.** `CA-1` dit « ceux auxquels il est
 *    éligible », `CA-3` de `HRP-113` demande que l'employé voie **qu'il ne
 *    l'est pas encore et à quelle date il le sera** : un poste masqué ne
 *    s'explique pas, et un salarié qui ne voit rien conclut que l'entreprise
 *    ne recrute pas. Le verdict voyage donc avec le poste, motifs compris
 *    (`HRP-069`, `HRP-070` : une porte fermée dit pourquoi).
 *  • **Les motifs sont une liste déclarée** (`HRP-080`, `HRP-088`) et le
 *    verdict les rend **tous** : deux manques corrigés l'un après l'autre
 *    feraient revenir deux fois quelqu'un qui pouvait tout savoir d'un coup
 *    (`HRP-061`, même arbitrage sur l'aperçu).
 *  • **`eligibleLe` est une date, ou rien du tout.** Une ancienneté se
 *    rattrape en attendant, un statut non — « vous le serez le 3 mai » ne se
 *    dit que de ce qui dépend du calendrier, et le promettre à un dossier
 *    clos serait un mensonge poli.
 */

/** Les critères que l'entreprise règle (`EXI-POS-08`). */
export interface PolitiqueMobiliteInterne {
  /**
   * Durée pendant laquelle le poste reste ouvert aux candidatures internes,
   * comptée depuis son ouverture. `null` = pas de fenêtre : tant que le poste
   * est ouvert, on peut postuler.
   */
  fenetreInterneJours: number | null;
  /** Ancienneté minimale dans l'entreprise, en mois révolus. */
  ancienneteMinEntrepriseMois: number;
  /** Ancienneté minimale dans le poste actuel, en mois révolus. */
  ancienneteMinPosteMois: number;
  /**
   * La publication externe peut-elle coexister avec la fenêtre interne
   * (`CA-1`, `CA-2` de `HRP-113`) ?
   *
   * `true` par défaut : « interne d'abord » est une **politique**, pas une
   * loi du produit (`RG-POS-02`), et une entreprise qui n'a rien réglé ne
   * doit pas voir son recrutement bloqué par une règle qu'elle n'a pas
   * votée.
   */
  parallelismeAutorise: boolean;
  /** Les statuts qui autorisent une candidature interne. */
  statutsEligibles: readonly EmployeStatut[];
  /**
   * Le critère de performance, **désactivé par défaut et activé
   * explicitement** (`CA-4` de `HRP-113`).
   *
   * Deux champs et non un seuil nullable seul : lier la mobilité à la note
   * d'évaluation est « une décision d'entreprise aux conséquences lourdes »,
   * dit le ticket, et le drapeau est ce qui la rend **décidée** plutôt que
   * subie — on peut régler un seuil sans l'appliquer, et le désactiver sans
   * l'oublier (`HRP-086`, deux drapeaux pour deux décisions).
   */
  scoreMinimalActif: boolean;
  /**
   * Le seuil, en **dixièmes de pour cent** — l'unité du pourcentage d'une
   * évaluation (`HRP-083`).
   *
   * Un pourcentage et non un score : deux notes sur deux échelles ne se
   * comparent pas, le pourcentage toujours (`HRP-094`, même arbitrage).
   */
  scoreMinimalDixiemes: number | null;
  /**
   * Délai avant que le manager soit informé (`CA-4`, `CA-5`).
   *
   * C'est le cœur de l'arbitrage du ticket : **oui, il est informé ; non, pas
   * tout de suite**. Zéro est permis et signifie « immédiatement » — une
   * entreprise peut assumer la transparence totale —, mais ce n'est pas le
   * défaut, et l'employé connaît l'échéance **avant** de postuler.
   */
  delaiInformationManagerJours: number;
}

/**
 * Ce qui s'applique tant que personne n'a rien réglé.
 *
 * **Aucun critère ne ferme quoi que ce soit** : pas de fenêtre, pas
 * d'ancienneté, et les deux statuts qui décrivent quelqu'un en poste —
 * `NOTICE` compris, parce qu'une mobilité interne est précisément ce qui
 * retient quelqu'un qui partait (`HRP-110`, même liste, même raison).
 */
export const POLITIQUE_MOBILITE_PAR_DEFAUT: PolitiqueMobiliteInterne = {
  fenetreInterneJours: null,
  parallelismeAutorise: true,
  ancienneteMinEntrepriseMois: 0,
  ancienneteMinPosteMois: 0,
  statutsEligibles: ['ACTIVE', 'NOTICE'],
  scoreMinimalActif: false,
  scoreMinimalDixiemes: null,
  delaiInformationManagerJours: 7,
};

/** Pourquoi une candidature n'est pas ouverte à cette personne. */
export const MOTIFS_NON_ELIGIBLE = [
  'STATUT',
  'ANCIENNETE_ENTREPRISE',
  'ANCIENNETE_POSTE',
  'PERFORMANCE',
] as const;

export type MotifNonEligible = (typeof MOTIFS_NON_ELIGIBLE)[number];

/** Ce que l'éligibilité regarde du dossier. Rien d'autre n'entre. */
export interface DossierPourEligibilite {
  statut: EmployeStatut;
  /** Jour civil d'embauche. */
  embaucheLe: string;
  /** Jour civil de l'entrée dans le poste actuel ; à défaut, l'embauche. */
  dansLePosteDepuis: string;
  /**
   * Le pourcentage de la **dernière évaluation finalisée**, en dixièmes, ou
   * `null` — jamais évalué, ou aucune évaluation arrêtée.
   *
   * Finalisée et non soumise : un score provisoire change entre deux
   * lectures (`HRP-089`), et fermer une mobilité sur un chiffre qui bouge
   * serait indéfendable.
   */
  dernierPourcentageDixiemes: number | null;
}

export interface VerdictEligibilite {
  eligible: boolean;
  motifs: readonly MotifNonEligible[];
  /**
   * Le jour où les seules conditions d'ancienneté seront remplies, ou `null`
   * — déjà éligible, ou retenu par un motif que le temps ne lève pas.
   */
  eligibleLe: string | null;
}

/**
 * L'employé peut-il postuler, et sinon pourquoi (`CA-1`, `CA-3`) ?
 *
 * Le statut est regardé **en premier** et la date n'est pas promise quand il
 * manque : un dossier clos ne devient pas éligible en attendant.
 */
export function verdictEligibilite(
  politique: PolitiqueMobiliteInterne,
  dossier: DossierPourEligibilite,
  aujourdhui: string,
): VerdictEligibilite {
  const motifs: MotifNonEligible[] = [];

  const statutOk = politique.statutsEligibles.includes(dossier.statut);
  if (!statutOk) motifs.push('STATUT');

  const entrepriseLe = ajouterMois(dossier.embaucheLe, politique.ancienneteMinEntrepriseMois);
  if (entrepriseLe > aujourdhui) motifs.push('ANCIENNETE_ENTREPRISE');

  const posteLe = ajouterMois(dossier.dansLePosteDepuis, politique.ancienneteMinPosteMois);
  if (posteLe > aujourdhui) motifs.push('ANCIENNETE_POSTE');

  /*
   * **Jamais évalué n'est pas insuffisant** (`HRP-083`, `HRP-092`, « rien de
   * X n'est pas zéro »). Un dossier sans évaluation finalisée n'a pas
   * démérité : il n'a pas encore été évalué, souvent parce qu'il vient
   * d'arriver — et c'est l'ancienneté, pas la performance, qui décide de ce
   * cas-là. Fermer la mobilité sur une absence de note aurait pénalisé
   * exactement ceux que personne n'a pris le temps d'évaluer.
   */
  const performanceOk =
    !politique.scoreMinimalActif ||
    politique.scoreMinimalDixiemes === null ||
    dossier.dernierPourcentageDixiemes === null ||
    dossier.dernierPourcentageDixiemes >= politique.scoreMinimalDixiemes;
  if (!performanceOk) motifs.push('PERFORMANCE');

  const attendu = entrepriseLe > posteLe ? entrepriseLe : posteLe;

  /*
   * **La date n'est promise que de ce que le temps lève.** Une ancienneté se
   * rattrape en attendant ; un statut et une note non — annoncer « vous le
   * serez le 3 mai » à qui doit d'abord être réévalué serait un mensonge
   * poli.
   */
  return {
    eligible: motifs.length === 0,
    motifs,
    eligibleLe: !statutOk || !performanceOk || attendu <= aujourdhui ? null : attendu,
  };
}

/**
 * Le dernier jour où une candidature interne est recevable (`CA-8`).
 *
 * **Bornes incluses** et dites comme telles (`HRP-095`, `BORNES_PERIODE_*`) :
 * une fenêtre de dix jours ouverte le 1er se ferme le soir du 10. `null`
 * quand la politique n'en pose pas — et `null` n'est pas « c'est fermé »,
 * c'est « rien ne la ferme avant le poste lui-même ».
 */
export function fenetreInterneClotureLe(
  politique: PolitiqueMobiliteInterne,
  ouvertLe: string | null,
): string | null {
  if (politique.fenetreInterneJours === null || ouvertLe === null) return null;
  return decalerDeJours(ouvertLe, politique.fenetreInterneJours - 1);
}

/** La fenêtre est-elle close ce jour-là ? */
export function fenetreInterneClose(
  politique: PolitiqueMobiliteInterne,
  ouvertLe: string | null,
  aujourdhui: string,
): boolean {
  const cloture = fenetreInterneClotureLe(politique, ouvertLe);
  return cloture !== null && aujourdhui > cloture;
}

/**
 * Le jour où le manager sera informé (`CA-4`).
 *
 * Calculé **au serveur et annoncé avant la soumission**, puis figé sur la
 * candidature : l'employé décide en connaissance de cause, et l'échéance ne
 * doit pas bouger derrière lui si la politique change le lendemain
 * (`HRP-078`, même instantané).
 */
export function informationManagerLe(
  politique: PolitiqueMobiliteInterne,
  soumiseLe: string,
): string {
  return decalerDeJours(soumiseLe, Math.max(0, politique.delaiInformationManagerJours));
}

/**
 * Les statuts que `EMPLOYE_STATUTS` connaît, pour que `HRP-113` règle sa
 * politique sur la même liste que celle qui décide ici.
 */
export const STATUTS_POUR_POLITIQUE: readonly EmployeStatut[] = EMPLOYE_STATUTS;

// ---------------------------------------------------------------------------
// « Interne d'abord » (HRP-113, `CA-1`, `CA-2`, `CA-6`)
// ---------------------------------------------------------------------------

/** Codes de refus d'une publication externe anticipée. */
export const REFUS_PUBLICATION_EXTERNE = {
  /**
   * La fenêtre interne court encore et la politique ne permet pas le
   * parallélisme. **Un seul code** : « la fenêtre est en cours » et « il
   * manque une justification » décrivent la même situation à deux moments de
   * la même phrase, et deux codes auraient fait chercher deux corrections
   * pour un seul geste.
   */
  FENETRE_INTERNE_EN_COURS: 'publication-externe-fenetre-interne',
} as const;

/** La longueur d'une justification d'exception (`CA-6`). */
export const JUSTIFICATION_EXCEPTION_MIN = 20;

export interface RefusPublicationExterne {
  regle: (typeof REFUS_PUBLICATION_EXTERNE)[keyof typeof REFUS_PUBLICATION_EXTERNE];
  params?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * La publication externe est-elle refusée aujourd'hui (`CA-1`, `CA-2`,
 * `CA-6`) ?
 *
 * **La règle porte sur les deux ouvertures externes**, pas seulement sur
 * celle qui suit une ouverture interne : ouvrir directement en externe aurait
 * contourné la fenêtre sans jamais la déclencher, c'est-à-dire vidé « interne
 * d'abord » de son sens. Un poste encore fermé (`ouvertLe` nul) est donc
 * refusé lui aussi, et le refus dit alors la **durée** de la fenêtre plutôt
 * qu'une date qui n'existe pas encore.
 *
 * **L'exception n'est pas une dérogation de droit, c'est une trace** : une
 * justification d'au moins vingt caractères (`HRP-087`, `HRP-112`) suffit à
 * ouvrir, et c'est elle qu'on relit (`CA-6`). Interdire l'exception aurait
 * fait contourner le produit — on ouvre ailleurs, et la plateforme ne sait
 * plus rien.
 */
export function refusPublicationExterne(
  politique: PolitiqueMobiliteInterne,
  ouvertLe: string | null,
  aujourdhui: string,
  justification: string | null,
): RefusPublicationExterne | null {
  if (politique.parallelismeAutorise) return null;
  if (politique.fenetreInterneJours === null) return null;

  // La fenêtre est écoulée : plus rien à justifier.
  if (ouvertLe !== null && fenetreInterneClose(politique, ouvertLe, aujourdhui)) return null;

  if (justification !== null && justification.trim().length >= JUSTIFICATION_EXCEPTION_MIN) {
    return null;
  }

  const clotureLe = fenetreInterneClotureLe(politique, ouvertLe);

  return {
    regle: REFUS_PUBLICATION_EXTERNE.FENETRE_INTERNE_EN_COURS,
    params: {
      fenetreJours: politique.fenetreInterneJours,
      justificationMin: JUSTIFICATION_EXCEPTION_MIN,
      ...(clotureLe === null ? {} : { clotureLe }),
    },
  };
}

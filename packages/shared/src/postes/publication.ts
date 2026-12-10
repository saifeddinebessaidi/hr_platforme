import { transitionDemandePoste, type StatutDemandePoste } from './demande';

/**
 * Suivi de publication externe (HRP-114, `POS-EXT-001`, `EXI-POS-06`,
 * `RG-POS-03`, `RG-POS-04`).
 *
 * Cinq décisions portent ce domaine.
 *
 * **Publier _est_ le geste `ouvrir_externe`**, pas une écriture à côté.
 * `RG-POS-03` exige qu'un poste publié en externe référence sa plateforme et
 * son lien ; laisser subsister un geste nu « ouvrir en externe » aurait
 * permis un poste publié que rien ne référence, c'est-à-dire la règle
 * contournée par la porte d'à côté. `CA-6` (`RG-POS-01`) et la fenêtre
 * interne de `HRP-113` tiennent alors **sans une ligne de plus** : ce sont
 * les contrôles que ce geste porte déjà.
 *
 * **Une seconde plateforme n'est pas une seconde ouverture** (`CA-3`) : le
 * poste est déjà ouvert, et `GESTE_PUBLICATION_PAR_STATUT` le dit par une
 * table **totale indexée par le statut** (`HRP-080`, `HRP-088`, `HRP-106`) —
 * une négation aurait rattaché d'office tout statut ajouté demain au cas
 * qu'on n'a pas examiné.
 *
 * **Le lien est obligatoire et vérifié** (`CA-1`, `CA-2`, `TST-020`) : sans
 * lui le suivi est déclaratif et inexploitable, et c'est la seule donnée qui
 * permette de rouvrir l'offre pour vérifier qu'elle est encore en ligne.
 * `https` et rien d'autre : un lien en clair vers une offre interne se
 * recopie dans un courriel, et le produit n'écrit pas de `http://`.
 *
 * **Rien ne se clôt tout seul** (`CA-4`, `RG-POS-03`) : une échéance
 * dépassée **signale**, elle ne ferme pas (`HRP-038`, `HRP-108`, même
 * arbitrage) — fermer d'office aurait affirmé un fait que personne n'a
 * constaté, et c'est précisément le genre de clôture qu'on découvre en
 * cherchant pourquoi une offre a disparu.
 *
 * **`CA-8` et `RG-POS-04` sont une forme, pas un filtre** (`HRP-072`,
 * `HRP-090`, `HRP-099`, même technique) : aucun type d'ici n'a de champ où un
 * candidat, un CV ou un entretien pourrait entrer. Ce n'est pas qu'on prend
 * soin de ne pas les remplir — il n'y a pas de case.
 */

/**
 * Les plateformes **suggérées**, jamais imposées.
 *
 * **Écart assumé** avec « liste configurable par entreprise » : une table de
 * plateformes sans écran pour la tenir est une promesse vide (`HRP-046`,
 * `HRP-066`, `HRP-093`), et la spécification autorise de toute façon le champ
 * libre — ce qui fait de la liste une aide à la saisie et non une
 * contrainte. Elle vit donc ici, et l'écran la propose.
 */
export const PLATEFORMES_SUGGEREES = ['Keejob', 'LinkedIn', 'Indeed', 'Tanitjobs'] as const;

/** Où en est une publication. Trois états, et aucun n'est automatique. */
export const STATUTS_PUBLICATION = ['EN_LIGNE', 'POURVUE', 'CLOSE'] as const;

export type StatutPublication = (typeof STATUTS_PUBLICATION)[number];

/** Les issues d'une clôture : ce que `RG-POS-03` nomme « pourvu » ou « clos ». */
export const ISSUES_CLOTURE: readonly StatutPublication[] = ['POURVUE', 'CLOSE'];

/**
 * Ce que publier fait au poste, selon l'état où il se trouve.
 *
 * Table **totale** : un statut ajouté demain sans sa ligne ne compile pas.
 *  • `OUVRE` — la publication **est** l'ouverture externe, et en porte tous
 *    les contrôles (`RG-POS-01`, fenêtre interne de `HRP-113`) ;
 *  • `AJOUTE` — le poste est déjà ouvert en externe : une plateforme de plus
 *    ne le rouvre pas (`CA-3`) ;
 *  • `REFUSEE` — publier n'a pas de sens ici (`CA-6`).
 */
export const GESTE_PUBLICATION_PAR_STATUT: Readonly<
  Record<StatutDemandePoste, 'OUVRE' | 'AJOUTE' | 'REFUSEE'>
> = {
  BROUILLON: 'REFUSEE',
  EN_VALIDATION: 'REFUSEE',
  VALIDEE: 'OUVRE',
  OUVERTE_INTERNE: 'OUVRE',
  OUVERTE_EXTERNE: 'AJOUTE',
  POURVUE: 'REFUSEE',
  CLOSE: 'REFUSEE',
};

/**
 * Le filet qui tient la table face à la machine à états.
 *
 * `OUVRE` ne doit figurer **que** là où `ouvrir_externe` est une transition
 * légale : deux tables disant la même chose finissent par ne plus la dire
 * pareil, et c'est celle qu'on ne relit pas qui décide (`HRP-079`, `HRP-106`).
 */
export function gestePublicationCoherent(statut: StatutDemandePoste): boolean {
  const ouvre = GESTE_PUBLICATION_PAR_STATUT[statut] === 'OUVRE';
  return ouvre === (transitionDemandePoste(statut, 'ouvrir_externe') !== null);
}

/** Codes de refus propres au suivi de publication. */
export const REFUS_PUBLICATION = {
  /** `CA-6`, `RG-POS-01` — le poste n'est pas en état d'être publié. */
  POSTE_NON_PUBLIABLE: 'publication-poste-non-publiable',
  /** `CA-1`, `TST-020` — la plateforme ou le lien manque. */
  LIEN_REQUIS: 'publication-lien-requis',
  /** `CA-2` — le lien n'est pas une adresse `https` absolue. */
  LIEN_INVALIDE: 'publication-lien-invalide',
  /** La publication est déjà close : on ne la clôt pas deux fois. */
  DEJA_CLOTUREE: 'publication-deja-cloturee',
  /** Prolonger une publication close n'a pas de sens. */
  PROLONGATION_IMPOSSIBLE: 'publication-prolongation-impossible',
} as const;

export type RegleRefusPublication = (typeof REFUS_PUBLICATION)[keyof typeof REFUS_PUBLICATION];

/**
 * Le lien de l'offre est-il recevable (`CA-2`, `TST-020`) ?
 *
 * **Une fonction pure, et une seule** : le schéma la joue à la saisie, le
 * service la rejoue au point d'écriture, et la base la répète en `CHECK` —
 * l'écran n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-106`,
 * `HRP-109`). Elle rend un booléen et non un message : la phrase française
 * se construit côté écran, à partir du code (ADR 0002).
 */
export function lienOffreValide(lien: string): boolean {
  let adresse: URL;
  try {
    adresse = new URL(lien);
  } catch {
    return false;
  }

  // `https` seulement, et un hôte réel — `https:///offre` s'analyse sans
  // erreur et ne mène nulle part.
  return adresse.protocol === 'https:' && adresse.hostname.includes('.');
}

/** Ce que le signalement de `CA-5` regarde. Rien d'autre n'entre. */
export interface EtatPublication {
  statut: StatutPublication;
  clotureLePrevue: string | null;
  /** Le poste est-il pourvu ou clos ? Ses offres n'ont alors plus d'objet. */
  posteTermine: boolean;
}

/** Pourquoi une publication est à clôturer. Déclarés, jamais devinés. */
export const MOTIFS_A_CLOTURER = ['ECHEANCE_ATTEINTE', 'POSTE_TERMINE'] as const;

export type MotifACloturer = (typeof MOTIFS_A_CLOTURER)[number];

/**
 * Une publication encore en ligne est-elle à clôturer (`CA-5`) ?
 *
 * **Dérivé, jamais stocké** (`HRP-038`, `HRP-088`, `HRP-091`) : un drapeau
 * enregistré se périmerait à la première prolongation. L'échéance est
 * **atteinte et non dépassée** (`HRP-046`, `HRP-108`) — le jour dit,
 * l'offre devait être retirée, et un signal qui attend le lendemain se lit
 * un jour trop tard.
 *
 * **Le poste terminé est un second motif, pas le même** : « l'échéance est
 * passée » se corrige en prolongeant, « le poste est pourvu » en clôturant.
 * Les confondre aurait fait proposer une prolongation sur un recrutement
 * fini (`HRP-061`, `HRP-070`, deux refus plutôt qu'un).
 */
export function motifACloturer(etat: EtatPublication, aujourdhui: string): MotifACloturer | null {
  if (etat.statut !== 'EN_LIGNE') return null;
  if (etat.posteTermine) return 'POSTE_TERMINE';
  if (etat.clotureLePrevue !== null && etat.clotureLePrevue <= aujourdhui) {
    return 'ECHEANCE_ATTEINTE';
  }
  return null;
}

/**
 * Une publication, telle que l'écran et l'API la lisent.
 *
 * **Aucun champ de candidat** (`CA-8`, `RG-POS-04`, `CA-POS-02`) : ni nom, ni
 * CV, ni entretien, ni compteur de candidatures — le recrutement externe se
 * déroule entièrement hors de la plateforme, et ce type est la trace d'une
 * offre, pas d'un vivier.
 */
export interface PublicationExterne {
  id: string;
  plateforme: string;
  lienOffre: string;
  publieeLe: string;
  clotureLePrevue: string | null;
  clotureeLe: string | null;
  statut: StatutPublication;
  /** Qui l'a enregistrée — la « responsable » de `POS-EXT-001`. */
  enregistreePar: string | null;
  /** `CA-5` — dérivé au serveur, dit par un mot et non par une couleur. */
  aCloturer: MotifACloturer | null;
}

/** Le suivi d'un poste : ses publications, et l'état du poste lui-même. */
export interface SuiviPublications {
  demandeId: string;
  intitule: string;
  statutPoste: StatutDemandePoste;
  /** `AJOUTE`, `OUVRE` ou `REFUSEE` : l'écran n'a pas à le redéduire. */
  publication: (typeof GESTE_PUBLICATION_PAR_STATUT)[StatutDemandePoste];
  publications: readonly PublicationExterne[];
  /** La date du serveur : une seule horloge pour tout l'écran (`HRP-096`). */
  aujourdhui: string;
}

import type { ExigenceCompetence } from '../competences/referentiel';

/**
 * Clôture « pourvu » et pré-remplissage du nouvel employé (HRP-115,
 * `EXI-POS-07`, `RG-POS-04`).
 *
 * Cinq décisions portent ce domaine.
 *
 * **Deux modes et non un geste à deviner** : pourvoir en interne, c'est une
 * **mobilité** — la personne existe, son dossier change de poste
 * (`HRP-043`) — ; pourvoir en externe, c'est une **embauche**, et un dossier
 * naît (`HRP-039`). Les confondre aurait créé un second dossier à celui
 * qu'on vient de promouvoir, et c'est le doublon qu'aucun écran ne rattrape.
 * Le mode est donc **déclaré**, jamais inféré de la présence d'un
 * identifiant : une inférence aurait fait d'un champ oublié une embauche.
 *
 * **Le pré-remplissage est une proposition, pas une écriture** (`CA-1`,
 * `CA-5`). Rien n'est appliqué d'office : l'endpoint rend des valeurs, et
 * c'est `EMP-PRO-002` qui écrit, par la porte que tout le monde emprunte
 * (`HRP-039`). Un second chemin de création aurait fini par ne pas tenir
 * l'historique professionnel ni instancier la checklist (`HRP-070`,
 * `HRP-047`, même arbitrage).
 *
 * **Le lien se pose dans la transaction de la création** (`CA-3`) : la
 * création annonce, le domaine des postes rattache (`ABONNES_DOSSIER`,
 * `HRP-088`). Un appel séparé après coup aurait laissé exister un dossier
 * créé et non rattaché — l'état qu'on ne rattrape qu'à la main.
 *
 * **Le délai de recrutement n'a pas une ligne de code ici** : `HRP-109` l'a
 * défini une fois, de la soumission à la clôture, pour les seuls postes
 * pourvus. Deux ancrages auraient fait deux chiffres sous un même nom
 * (`RG-REP-01`, `HRP-108`).
 *
 * **`CA-7` est une absence, pas un filtre** (`RG-POS-04`, `HRP-114`, même
 * technique) : il n'existe aucune table, aucun champ et aucun statut où un
 * candidat externe — retenu ou non — pourrait figurer. Les candidatures
 * **internes** de `HRP-112`, elles, sont des salariés de la maison : leur
 * dire que le poste est pourvu est la moindre des choses, et c'est pourquoi
 * la clôture les range plutôt que de les laisser « soumises » indéfiniment.
 */

/** Comment le poste a été pourvu. Déclaré, jamais inféré. */
export const MODES_POURVOI = ['INTERNE', 'EXTERNE'] as const;

export type ModePourvoi = (typeof MODES_POURVOI)[number];

/**
 * Ce que les RH ont à faire ensuite — **dit par le serveur** (`CA-1`,
 * `CA-2`).
 *
 * Une règle rejouée à l'écran serait la première lue et la seconde à décider
 * (`HRP-069`, `HRP-070`) : c'est le mode de la clôture qui tranche, et il est
 * enregistré.
 */
export const SUITES_POURVOI = ['CHANGEMENT_DE_POSTE', 'CREATION_EMPLOYE'] as const;

export type SuitePourvoi = (typeof SUITES_POURVOI)[number];

/** La suite d'un mode. Table **totale** : un mode de plus ne compile pas. */
export const SUITE_PAR_MODE: Readonly<Record<ModePourvoi, SuitePourvoi>> = {
  INTERNE: 'CHANGEMENT_DE_POSTE',
  EXTERNE: 'CREATION_EMPLOYE',
};

/** Codes de refus propres à la clôture « pourvu ». */
export const REFUS_POURVOI = {
  /** `CA-2` — une mobilité désigne quelqu'un : sans dossier, rien à muter. */
  EMPLOYE_REQUIS: 'pourvoi-employe-requis',
  /** Un dossier parti ne prend pas un poste. */
  EMPLOYE_INDISPONIBLE: 'pourvoi-employe-indisponible',
  /** Le mode externe ne désigne personne : le dossier n'existe pas encore. */
  EMPLOYE_INATTENDU: 'pourvoi-employe-inattendu',
  /** `CA-3` — un poste ne recrute qu'une fois. */
  DEJA_RATTACHE: 'pourvoi-deja-rattache',
  /** Le poste rattaché n'est pas pourvu : rien à rattacher. */
  POSTE_NON_POURVU: 'pourvoi-poste-non-pourvu',
} as const;

/** Une compétence du poste, **proposée** au dossier (`CA-5`). */
export interface CompetenceProposee {
  competenceId: string;
  libelle: string;
  exigence: ExigenceCompetence;
  niveauMin: number;
}

/**
 * Le formulaire `EMP-PRO-002`, pré-rempli depuis la demande (`CA-1`).
 *
 * **Ni identité, ni date d'arrivée, ni matricule** : ce sont les RH qui les
 * saisissent, et les proposer vides aurait fait croire que la plateforme les
 * connaît. **Ni type de contrat** non plus — écart assumé : le dossier
 * employé n'en porte pas (`HRP-036`), et l'ajouter au pré-remplissage aurait
 * été proposer un champ qui n'existe nulle part.
 */
export interface PreRemplissageEmploye {
  demandeId: string;
  intitule: string;
  /** Ce que `EMP-PRO-002` appelle « poste » : l'intitulé de la demande. */
  poste: string;
  departementId: string;
  /** Le manager recruteur de la demande devient le manager du dossier. */
  managerId: string;
  /**
   * Le grade, **hérité de la fiche de poste** d'où la demande est née
   * (`HRP-109`), ou `null`. La demande elle-même n'en porte pas : le
   * proposer depuis la fiche vaut mieux que de laisser le champ vide, et
   * c'est une proposition que les RH confirment.
   */
  gradeId: string | null;
  /**
   * Le site, **hérité du manager recruteur**. Même raison : la demande n'en
   * porte pas, et une équipe travaille le plus souvent au même endroit.
   */
  siteId: string | null;
  /** `CA-5` — proposées, jamais appliquées d'office. */
  competences: readonly CompetenceProposee[];
  /** `CA-2` — la personne à muter, quand le poste a été pourvu en interne. */
  employeRecrute: { id: string; nom: string } | null;
  suite: SuitePourvoi;
}

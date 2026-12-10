/**
 * Candidature interne : vocabulaire et refus (HRP-112, `EXI-POS-05`,
 * `RG-POS-02`).
 *
 * **Aucun seuil de score n'apparaît dans ce fichier**, et c'est `CA-3` posé
 * comme une absence plutôt que comme une règle (`HRP-110`, même refus) : un
 * filtre qu'on n'écrit pas ne s'active pas par erreur, et il n'existe donc
 * aucun chemin par lequel une correspondance faible empêcherait de postuler.
 * `RG-POS-02` cesse d'être une consigne de relecture.
 *
 * **Les refus sont des codes avec leurs paramètres**, jamais des phrases
 * (ADR 0002, `HRP-007`, `HRP-061`) : « la fenêtre est close » sans la date de
 * clôture n'apprend rien à qui vient de l'apprendre (`CA-8`).
 */

import type { ExigenceCompetence } from '../competences/referentiel';
import type { CompetenceCitee, LigneCorrespondance } from './correspondance.schema';
import type { MotifNonEligible } from './mobilite';

/**
 * Les états d'une candidature interne.
 *
 * Une **liste déclarée et totale** (`HRP-080`, `HRP-088`). Le produit n'en
 * écrit qu'un aujourd'hui — `SOUMISE` : « le processus de sélection interne
 * détaillé » est hors périmètre R2, dit le ticket. Les quatre autres sont le
 * vocabulaire que `CA-6` suppose quand il demande à l'employé de **suivre**
 * sa candidature : sans eux, « suivre » n'aurait rien à montrer, et les
 * ajouter plus tard aurait été une migration là où c'est une valeur.
 */
export const STATUTS_CANDIDATURE_INTERNE = [
  'SOUMISE',
  'EN_EXAMEN',
  'RETENUE',
  'NON_RETENUE',
  'RETIREE',
] as const;

export type StatutCandidatureInterne = (typeof STATUTS_CANDIDATURE_INTERNE)[number];

/**
 * Une candidature dans cet état attend-elle encore une suite ?
 *
 * Table **totale**, pour que l'écran n'ait pas à décider d'un statut ajouté
 * demain (`HRP-080`). Elle ne conditionne aucun droit — une seule candidature
 * par poste et par personne est tenue **en base**, par un index unique.
 */
export const CANDIDATURE_EN_COURS_PAR_STATUT: Readonly<Record<StatutCandidatureInterne, boolean>> =
  {
    SOUMISE: true,
    EN_EXAMEN: true,
    RETENUE: false,
    NON_RETENUE: false,
    RETIREE: false,
  };

/** Codes de refus d'une candidature, portés par `details[].rule`. */
export const REFUS_CANDIDATURE = {
  /** `CA-8` — la fenêtre interne s'est refermée ; `clotureLe` l'accompagne. */
  FENETRE_CLOSE: 'candidature-fenetre-close',
  /** Le poste n'est plus ouvert : pourvu, clos, ou jamais ouvert. */
  POSTE_NON_OUVERT: 'candidature-poste-non-ouvert',
  /** La politique de l'entreprise ne l'ouvre pas encore à cette personne. */
  NON_ELIGIBLE: 'candidature-non-eligible',
  /** Une candidature existe déjà sur ce poste. */
  DEJA_CANDIDAT: 'candidature-deja-deposee',
} as const;

export type RefusCandidature = {
  regle: (typeof REFUS_CANDIDATURE)[keyof typeof REFUS_CANDIDATURE];
  /**
   * Les paramètres du refus, **scalaires** : ce sont ceux que l'API rend dans
   * `details[].params` (ADR 0002), et une liste y voyage jointe par des
   * virgules plutôt que de faire diverger le contrat d'erreur du produit.
   */
  params?: Readonly<Record<string, string | number | boolean>>;
};

/** Tout ce que le refus regarde. Rien d'autre n'entre. */
export interface EtatCandidature {
  posteOuvert: boolean;
  fenetreClose: boolean;
  fenetreClotureLe: string | null;
  eligible: boolean;
  motifsNonEligible: readonly MotifNonEligible[];
  eligibleLe: string | null;
  dejaCandidat: boolean;
}

/**
 * Pourquoi cette personne ne peut pas postuler, ou `null`.
 *
 * **Une seule fonction pour l'écran et pour le serveur** (`HRP-070`,
 * `HRP-082`, même engagement) : un bouton offert est un geste que le serveur
 * accepte, et une règle rejouée à l'écran serait la première lue et la
 * seconde à décider.
 *
 * L'**ordre est déclaré** (`HRP-061`) et va du plus structurel au plus
 * personnel : un poste fermé l'est pour tout le monde, une fenêtre close
 * aussi, l'éligibilité ne regarde qu'une personne — et « vous avez déjà
 * postulé » vient en dernier, parce que c'est la seule bonne nouvelle du
 * lot.
 */
export function refusDeCandidature(etat: EtatCandidature): RefusCandidature | null {
  if (!etat.posteOuvert) return { regle: REFUS_CANDIDATURE.POSTE_NON_OUVERT };

  if (etat.fenetreClose) {
    return {
      regle: REFUS_CANDIDATURE.FENETRE_CLOSE,
      // `CA-8` — « avec la date de clôture » : un refus qui ne dit pas depuis
      // quand c'est fermé envoie téléphoner aux RH (`HRP-061`, `HRP-076`).
      ...(etat.fenetreClotureLe === null ? {} : { params: { clotureLe: etat.fenetreClotureLe } }),
    };
  }

  if (!etat.eligible) {
    return {
      regle: REFUS_CANDIDATURE.NON_ELIGIBLE,
      params: {
        motifs: etat.motifsNonEligible.join(','),
        ...(etat.eligibleLe === null ? {} : { eligibleLe: etat.eligibleLe }),
      },
    };
  }

  if (etat.dejaCandidat) return { regle: REFUS_CANDIDATURE.DEJA_CANDIDAT };

  return null;
}

/**
 * Ma correspondance avec un poste (`CA-2`).
 *
 * C'est la ligne de `HRP-111` **privée de toute identité** : ni nom, ni poste
 * actuel, ni département, ni site. Non parce qu'on prend soin de ne pas les
 * remplir, mais parce que le type n'a aucun champ où ils entreraient
 * (`HRP-072`, `HRP-090`, `HRP-099`, même technique) — un écran employé ne
 * peut donc structurellement pas servir à lire le profil de quelqu'un
 * d'autre. Le reste est **le même objet que les RH regardent** : score, base,
 * contributions, compétences présentes et manquantes, écarts de niveau — le
 * cacher à l'intéressé alors qu'il conditionne sa candidature serait
 * difficilement défendable, dit le ticket, et les manquantes sont ce qu'il
 * emportera dans son plan de développement.
 */
export type MaCorrespondance = Omit<
  LigneCorrespondance,
  'employeId' | 'nom' | 'posteActuel' | 'departement' | 'siteId'
>;

/** Une exigence du poste, telle qu'elle est montrée à l'employé. */
export interface ExigencePoste extends CompetenceCitee {
  exigence: ExigenceCompetence;
  niveauMin: number;
}

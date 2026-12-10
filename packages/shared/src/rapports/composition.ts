/**
 * La **composition** d'un indicateur (`HRP-097`, `REP-DET-001`,
 * `EXI-REP-03`).
 *
 * Cinq décisions portent ce fichier.
 *
 * **Un chiffre qu'on ne peut pas recomposer ne se défend pas.** C'est le
 * point du ticket : « quels départs composent ce turnover » est la question
 * qu'on pose en réunion de direction, et un tableau de bord qui ne sait pas
 * y répondre fait douter de tous ses chiffres. La composition n'est donc pas
 * une liste écrite à côté de l'indicateur — c'est **la population même** que
 * le calcul a regardée, relue ligne par ligne : les prédicats sont partagés
 * avec les calculs (`calculateurs.ts`), et un test fige que, pour tout
 * indicateur dont l'unité est un comptage, **le total de la composition est
 * la valeur**.
 *
 * **L'export est la composition, pas l'agrégat.** Exporter une valeur unique
 * aurait été une capture d'écran en CSV ; ce qu'on emporte en réunion, ce
 * sont les lignes. Une seule notion, trois faces — le tableau de l'écran, le
 * fichier, et l'entrée d'audit —, si bien que le périmètre (`CA-8`) et le
 * seuil (`CA-6`) s'appliquent aux trois sans être écrits trois fois.
 *
 * **Une colonne porte sa permission** (`HRP-042`, même règle). On n'exporte
 * que ce qu'on peut déjà voir, et la règle est une fonction pure éprouvée
 * droit par droit, sans base ni requête : c'est elle, et non le contrôleur,
 * qui décide de ce qui sort de la plateforme. Deux colonnes en portent une —
 * le **type de congé**, que `RG-CON-05` réserve à qui valide, et le
 * **score**, que `HRP-089` réserve à la supervision.
 *
 * **Les en-têtes sont déclarés une fois** et servent l'écran comme le
 * fichier : deux listes auraient fini par ne pas nommer les mêmes colonnes,
 * et c'est le fichier qu'on aurait cru.
 *
 * **Le seuil de ré-identification ferme la composition** : un agrégat masqué
 * dont on pourrait lire les lignes n'aurait rien masqué du tout — c'est même
 * l'inverse, puisque les lignes sont nominatives là où l'agrégat ne l'était
 * pas.
 */

import type { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import {
  CODES_INDICATEUR,
  INDICATEURS,
  periodeEstOrdonnee,
  periodeRefus,
  selecteurObjet,
  type CodeIndicateur,
  type UniteIndicateur,
} from './indicateurs';

// ---------------------------------------------------------------------------
// Ce qu'une ligne représente
// ---------------------------------------------------------------------------

/**
 * Les natures d'enregistrement qui composent un indicateur.
 *
 * Une **liste déclarée** : une nature de plus est une décision, et surtout
 * un jeu de colonnes à écrire (`HRP-080`, `HRP-088`).
 */
export const TYPES_COMPOSITION = [
  'EMPLOYE',
  'ABSENCE',
  'DOCUMENT',
  'EVALUATION',
  'MOUVEMENT_SOLDE',
] as const;

export type TypeComposition = (typeof TYPES_COMPOSITION)[number];

/** Une colonne : sa clé stable, son en-tête français, sa permission. */
export interface ColonneComposition {
  cle: string;
  entete: string;
  /** Permission **supplémentaire**, ou absente quand la lecture suffit. */
  permission?: Permission;
  /**
   * `DATE` : la valeur voyage en date civile ISO et le fichier la reformate
   * en `JJ/MM/AAAA` (`CA-5`).
   *
   * Un **marqueur déclaré** plutôt qu'une détection à la lecture : deviner
   * qu'une chaîne est une date reformaterait un jour un matricule qui y
   * ressemble, et c'est le genre d'erreur qu'on découvre dans le fichier
   * d'un client.
   */
  format?: 'DATE';
}

/**
 * Les colonnes par nature d'enregistrement.
 *
 * L'ordre est stable et va du plus large au plus fermé : un fichier dont les
 * colonnes changeraient de place d'un export à l'autre casserait toute
 * reprise en aval (`HRP-042`).
 */
export const COLONNES_COMPOSITION: Readonly<
  Record<TypeComposition, readonly ColonneComposition[]>
> = {
  EMPLOYE: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'prenom', entete: 'Prénom' },
    { cle: 'poste', entete: 'Poste' },
    { cle: 'departement', entete: 'Département' },
    { cle: 'site', entete: 'Site' },
    { format: 'DATE', cle: 'dateEntree', entete: 'Date d’entrée' },
    { format: 'DATE', cle: 'dateDepart', entete: 'Date de départ' },
  ],
  ABSENCE: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'prenom', entete: 'Prénom' },
    { format: 'DATE', cle: 'debut', entete: 'Début' },
    { format: 'DATE', cle: 'fin', entete: 'Fin' },
    { cle: 'demiJournees', entete: 'Demi-journées' },
    { cle: 'statut', entete: 'Statut' },
    /*
     * `RG-CON-05` — le motif d'une absence ne se montre qu'à qui décide
     * (`HRP-065`, `HRP-072`). Un congé maladie nommé dans un fichier qui
     * circule est exactement ce que la règle écarte ; la colonne porte donc
     * la permission du valideur, et non celle du lecteur de rapports.
     */
    { cle: 'type', entete: 'Type de congé', permission: PERMISSIONS.CONGES_DEMANDE_VALIDER },
  ],
  DOCUMENT: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'prenom', entete: 'Prénom' },
    { cle: 'titre', entete: 'Titre' },
    { cle: 'categorie', entete: 'Catégorie' },
    { format: 'DATE', cle: 'expireLe', entete: 'Expire le' },
  ],
  EVALUATION: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'prenom', entete: 'Prénom' },
    { cle: 'campagne', entete: 'Campagne' },
    { cle: 'evaluateur', entete: 'Évaluateur' },
    { cle: 'statut', entete: 'Statut' },
    /*
     * Le score est l'instrument qui mesure quelqu'un (`HRP-089`) : il suit
     * la permission de supervision, celle qui désigne la population qui
     * contrôle — et qu'un manager ne détient pas.
     */
    {
      cle: 'score',
      entete: 'Score',
      permission: PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER,
    },
  ],
  MOUVEMENT_SOLDE: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'prenom', entete: 'Prénom' },
    { cle: 'nature', entete: 'Nature' },
    { cle: 'quantite', entete: 'Demi-journées' },
    { format: 'DATE', cle: 'effetAu', entete: 'Date d’effet' },
    { cle: 'type', entete: 'Type de congé', permission: PERMISSIONS.CONGES_DEMANDE_VALIDER },
  ],
};

// ---------------------------------------------------------------------------
// Le registre des compositions
// ---------------------------------------------------------------------------

export interface Composition {
  type: TypeComposition;
  /** Ce qu'**une ligne** représente, en une phrase (`CA-1`). */
  libelleLigne: string;
}

/**
 * La composition de chaque indicateur — **table totale**.
 *
 * Un indicateur ajouté au registre sans sa composition ne compile pas : un
 * chiffre qu'on ne peut pas recomposer n'aurait pas dû être publié.
 */
export const COMPOSITIONS: Readonly<Record<CodeIndicateur, Composition>> = {
  effectif: {
    type: 'EMPLOYE',
    libelleLigne: 'Une personne présente le dernier jour de la période.',
  },
  entrees: { type: 'EMPLOYE', libelleLigne: 'Une personne entrée pendant la période.' },
  sorties: { type: 'EMPLOYE', libelleLigne: 'Une personne partie pendant la période.' },
  /*
   * Le turnover compose en **départs** et non en effectifs : c'est son
   * numérateur, et c'est la question qu'on vient poser — « quels départs
   * composent ce chiffre ». Son dénominateur, lui, est dit par la formule.
   */
  turnover: { type: 'EMPLOYE', libelleLigne: 'Une personne partie pendant la période.' },
  repartition_departement: {
    type: 'EMPLOYE',
    libelleLigne: 'Une personne présente le dernier jour de la période.',
  },
  absence_jours: {
    type: 'ABSENCE',
    libelleLigne: 'Une absence accordée dont le premier jour tombe dans la période.',
  },
  solde_moyen: {
    type: 'MOUVEMENT_SOLDE',
    libelleLigne: 'Un mouvement de solde antérieur ou égal au dernier jour de la période.',
  },
  completion_evaluations: {
    type: 'EVALUATION',
    libelleLigne: 'Une évaluation attendue sur les campagnes de la période.',
  },
  distribution_scores: {
    type: 'EVALUATION',
    libelleLigne: 'Une évaluation finalisée portant un score.',
  },
  absents_aujourdhui: {
    type: 'ABSENCE',
    libelleLigne: 'Une absence accordée en cours à ce jour.',
  },
  absences_a_venir: {
    type: 'ABSENCE',
    libelleLigne: 'Une absence accordée qui commence dans les trente prochains jours.',
  },
  documents_expirant: {
    type: 'DOCUMENT',
    libelleLigne: 'Un document dont l’échéance est atteinte ou proche.',
  },
  evaluations_en_retard: {
    type: 'EVALUATION',
    libelleLigne: 'Une évaluation non rendue dont l’échéance de campagne est passée.',
  },
  demandes_en_attente: {
    type: 'ABSENCE',
    libelleLigne: 'Une demande de congé qui attend une décision.',
  },
};

// ---------------------------------------------------------------------------
// Ce que la composition doit à la valeur
// ---------------------------------------------------------------------------

/**
 * Les unités qui **comptent des enregistrements**.
 *
 * Pour celles-là, et pour elles seules, la valeur de l'indicateur est le
 * nombre de lignes de sa composition — un test l'exige sur chaque indicateur
 * concerné, et c'est tout `CA-2` : un chiffre qui ne retombe pas sur ses
 * lignes est un chiffre faux, ou une composition qui décrit autre chose.
 *
 * Un taux et une moyenne en sont exclus par construction : leur composition
 * explique le numérateur, et leur dénominateur est dit par la formule.
 */
export const UNITES_DE_COMPTAGE: readonly UniteIndicateur[] = [
  'PERSONNES',
  'ABSENCES',
  'DOCUMENTS',
  'EVALUATIONS',
  'DEMANDES',
];

/** La valeur de cet indicateur est-elle le nombre de lignes qui la composent ? */
export function valeurRecomposable(code: CodeIndicateur): boolean {
  return UNITES_DE_COMPTAGE.includes(INDICATEURS[code].unite);
}

export const CODES_RECOMPOSABLES: readonly CodeIndicateur[] =
  CODES_INDICATEUR.filter(valeurRecomposable);

// ---------------------------------------------------------------------------
// Les colonnes, selon les droits
// ---------------------------------------------------------------------------

/**
 * Les colonnes d'une composition, réduites à ce que l'appelant peut lire
 * (`CA-2`).
 *
 * Une colonne fermée est **absente**, pas vide : une colonne « Type de
 * congé » remplie de blancs dirait qu'elle existe et qu'on n'a pas voulu la
 * montrer (`HRP-035`, `HRP-040`, même règle).
 */
export function colonnesComposition(
  code: CodeIndicateur,
  detient: (permission: Permission) => boolean,
): readonly ColonneComposition[] {
  return COLONNES_COMPOSITION[COMPOSITIONS[code].type].filter(
    (colonne) => colonne.permission === undefined || detient(colonne.permission),
  );
}

// ---------------------------------------------------------------------------
// Le contrat de lecture
// ---------------------------------------------------------------------------

/** Une ligne de composition : son identifiant, et ses valeurs par clé. */
export interface LigneComposition {
  id: string;
  valeurs: Readonly<Record<string, string>>;
}

/** La composition telle que l'écran la reçoit (`CA-1`). */
export interface CompositionIndicateur {
  code: CodeIndicateur;
  libelle: string;
  type: TypeComposition;
  libelleLigne: string;
  colonnes: readonly ColonneComposition[];
  items: readonly LigneComposition[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Le sélecteur d'une composition : celui du tableau de bord, **plus la page**.
 *
 * **Un seul schéma et non deux pipes** : `tableauDeBordSchema` est
 * `.strict()` (`HRP-096`) et Nest donne à chaque `@Query()` la requête
 * entière — deux pipes se seraient mutuellement refusé leurs paramètres. Le
 * schéma est donc composé une fois, ici, et le contrôleur sépare ensuite ce
 * qui décrit la population de ce qui décrit la page.
 */
export const compositionQuerySchema = selecteurObjet
  .extend(paginationQuerySchema.shape)
  .strict()
  .refine(periodeEstOrdonnee, periodeRefus);

export type SelecteurComposition = z.infer<typeof compositionQuerySchema>;

/** Le nom du fichier proposé au téléchargement, par indicateur. */
export function nomFichierExport(code: CodeIndicateur): string {
  return `rapport-${code.replace(/_/g, '-')}.csv`;
}

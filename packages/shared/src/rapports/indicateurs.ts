/**
 * Socle de reporting — registre d'indicateurs (`HRP-095`, `EXI-REP-02`,
 * `RG-REP-01`).
 *
 * Sept décisions portent ce fichier.
 *
 * **Un indicateur est une déclaration, pas une requête.** `RG-REP-01` ne
 * demande pas que le turnover soit juste : elle demande qu'il n'en existe
 * **qu'une** définition. Un chiffre calculé dans l'écran qui l'affiche en a
 * autant qu'il a d'écrans, et la seconde définition ne se découvre pas en
 * relisant du code — elle se découvre en réunion, quand deux services
 * annoncent deux turnovers. Le registre est donc la source : code, libellé,
 * définition en clair, formule, unité, sources, permission. Le tableau de
 * bord (`HRP-096`), le détail (`HRP-097`) et le générateur (`HRP-132`) le
 * lisent, ils ne le réécrivent pas.
 *
 * **La définition voyage avec le chiffre.** `EXI-REP-02` demande que chaque
 * rapport affiche sa définition, sa formule et sa période ; les mettre dans
 * un fichier de traductions à côté aurait permis à un libellé de décrire
 * autre chose que ce que le calcul fait. Ils sont dans le **résultat**, pas à
 * côté (`HRP-071`, `HRP-084`, `HRP-094` : ce qui nuance un chiffre voyage
 * avec lui).
 *
 * **Les bornes de la période sont dites, pas supposées.** `CA-7` : la période
 * revient dans la réponse telle qu'elle a été appliquée, et porte
 * `bornes: 'INCLUSES'` — un littéral et non un commentaire, pour que l'écran
 * n'ait pas à le deviner et qu'un changement de convention casse la
 * compilation plutôt qu'un rapport.
 *
 * **Le seuil de ré-identification est appliqué par le moteur, pas par
 * l'indicateur.** Chaque calcul rend une valeur brute et la population qu'il
 * a regardée ; c'est `construireResultat` qui masque. `CA-5` posé neuf fois
 * aurait fini par être oublié la dixième — le masquage est une **forme**,
 * comme `RG-CON-05` l'est dans `HRP-072` : un indicateur n'a aucun chemin
 * par lequel livrer une valeur sous le seuil.
 *
 * **Le seuil s'applique aussi ligne à ligne.** Une répartition par
 * département qui masquerait seulement son total laisserait lire « Direction
 * juridique : 2 » — exactement la ré-identification que `CA-5` écarte.
 *
 * **La permission d'un indicateur est facultative**, et c'est voulu : la
 * route en déclare déjà une (`HRP-017`), et la plupart des indicateurs ne
 * demandent rien de plus. Seuls ceux qui portent une donnée sensible en
 * nomment une — et jamais une permission que tout le monde détient en portée
 * `propre`, dont la seule présence répondrait « oui » à n'importe qui
 * (`HRP-062`, le piège du solde). Un test fige cette règle.
 *
 * **Tout est entier.** Un taux vit en centièmes de pour cent, une durée en
 * centièmes de jour : une moyenne est l'endroit où le flottant s'invite
 * (`HRP-057`, `HRP-083`, `HRP-092`).
 */

import { z } from 'zod';
import { arrondirDivision } from '../calculs/arrondi';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { DEMI_JOURNEES_PAR_JOUR } from '../employes/rythme';

// ---------------------------------------------------------------------------
// Le vocabulaire
// ---------------------------------------------------------------------------

/**
 * Les indicateurs initiaux du socle.
 *
 * Une **liste déclarée** et non une table ouverte : le registre est le
 * contrat, et un indicateur qui s'ajoute est une décision, pas un effet de
 * bord (`HRP-080`, `HRP-088`).
 */
export const CODES_INDICATEUR = [
  'effectif',
  'entrees',
  'sorties',
  'turnover',
  'repartition_departement',
  'absence_jours',
  'solde_moyen',
  'completion_evaluations',
  'distribution_scores',
  'absents_aujourdhui',
  'absences_a_venir',
  'documents_expirant',
  'evaluations_en_retard',
  'demandes_en_attente',
] as const;

export type CodeIndicateur = (typeof CODES_INDICATEUR)[number];

/**
 * L'unité dit comment lire l'entier, et l'écran n'a rien à déduire du code.
 *
 * Il n'y a **aucune unité décimale** : un pour cent se lit en centièmes, un
 * jour en centièmes, une demi-journée en centièmes.
 */
export const UNITES_INDICATEUR = [
  'PERSONNES',
  'CENTIEMES_POURCENT',
  'CENTIEMES_JOUR',
  'CENTIEMES_DEMI_JOURNEE',
  // Les alertes comptent des **objets** et non des personnes (`HRP-096`) :
  // trois documents peuvent n'en concerner qu'une seule, et « 3 personnes »
  // se serait lu comme trois dossiers en difficulté.
  'ABSENCES',
  'DOCUMENTS',
  'EVALUATIONS',
  'DEMANDES',
] as const;

export type UniteIndicateur = (typeof UNITES_INDICATEUR)[number];

/** Un chiffre, ou une répartition. Deux formes, pas davantage. */
export const FORMES_INDICATEUR = ['VALEUR', 'SERIE'] as const;

export type FormeIndicateur = (typeof FORMES_INDICATEUR)[number];

/**
 * Ce qu'un indicateur décrit : une **période**, ou un **instant**
 * (`HRP-096`).
 *
 * Les alertes du tableau de bord — documents qui expirent, évaluations en
 * retard, demandes non traitées, absences à venir — ne décrivent pas une
 * période écoulée mais l'état des choses **à ce jour**. Les faire répondre
 * au filtre de période aurait été un mensonge : « trois documents expirent »
 * ne change pas selon qu'on regarde le premier trimestre ou l'année. Une
 * valeur optionnelle qu'on aurait pris soin de ne pas remplir aurait fini
 * remplie « parce qu'elle est là » (`HRP-072`, `HRP-090`, `HRP-091`, même
 * technique) : la temporalité est donc **déclarée par le registre** et
 * décide de la forme de la référence rendue.
 */
export const TEMPORALITES = ['PERIODE', 'INSTANT'] as const;

export type Temporalite = (typeof TEMPORALITES)[number];

/**
 * L'horizon d'une alerte, en jours (`HRP-096`).
 *
 * **Une constante et non un réglage** (`HRP-046`, `HRP-065`, `HRP-079`), et
 * **une seule pour les deux alertes à horizon** : un document qui expire et
 * une absence qui vient se regardent du même point de vue — « ce que je dois
 * préparer ce mois-ci » —, et deux horizons différents sur le même bandeau
 * auraient demandé au lecteur de retenir lequel vaut pour quelle carte.
 */
export const JOURS_HORIZON_ALERTE = 30;

/** Pourquoi une valeur n'est pas rendue. */
export const MOTIFS_MASQUAGE = ['EFFECTIF_INSUFFISANT'] as const;

export type MotifMasquage = (typeof MOTIFS_MASQUAGE)[number];

/**
 * Seuil de ré-identification (`CA-5`).
 *
 * **Une constante et non un réglage** (`HRP-046`, `HRP-065`, `HRP-079`) :
 * aucun critère ne demandait un seuil par entreprise, et un seuil que le
 * client peut abaisser n'est plus une protection.
 */
export const SEUIL_REIDENTIFICATION = 5;

/**
 * Les indicateurs qui **comptent des gens sans rien dire d'eux**, et que le
 * seuil ne masque pas sur le tableau de bord.
 *
 * Masquer « 2 personnes en Finance » ne protège rien : l'annuaire, ouvert à
 * tous (`HRP-041`), montre déjà le département et le site de chacun — et
 * « masqué » devant un département vide se lit comme une panne. Le seuil
 * reste posé sur la **composition** (la liste nominative, `HRP-097`) et sur
 * toute découpe par **grade**, que l'annuaire ne montre pas (`HRP-132`) :
 * c'est l'appelant qui le sait, et il le dit à `construireResultat`.
 *
 * **Une liste déclarée** et non « tout ce qui est en personnes » (`HRP-080`) :
 * `entrees` et `sorties` sont aussi des personnes, mais un départ resserré
 * sur une petite population dit vite *qui* est parti.
 */
export const INDICATEURS_HORS_SEUIL: readonly CodeIndicateur[] = [
  'effectif',
  'repartition_departement',
];

/** Les bornes d'une période sont **incluses**, et la réponse le dit (`CA-7`). */
export const BORNES_PERIODE = 'INCLUSES' as const;

// ---------------------------------------------------------------------------
// Le registre
// ---------------------------------------------------------------------------

export interface Indicateur {
  code: CodeIndicateur;
  libelle: string;
  /** Ce que l'indicateur compte, en une phrase lisible par la direction. */
  definition: string;
  /** La formule, en clair — c'est elle qui est affichée (`CA-2`). */
  formule: string;
  unite: UniteIndicateur;
  forme: FormeIndicateur;
  /** Période écoulée, ou état à ce jour (`HRP-096`). */
  temporalite: Temporalite;
  /** Les tables lues, pour qu'une contestation sache où regarder. */
  sources: readonly string[];
  /**
   * Permission **supplémentaire** à celle de la route, ou `null` quand
   * celle-ci suffit.
   */
  permission: Permission | null;
}

export const INDICATEURS: Readonly<Record<CodeIndicateur, Indicateur>> = {
  effectif: {
    code: 'effectif',
    libelle: 'Effectif',
    definition: 'Nombre de personnes présentes le dernier jour de la période.',
    formule:
      'Dossiers dont la date d’entrée est antérieure ou égale au dernier jour de la période et dont la date de départ est absente ou postérieure ou égale à ce jour.',
    unite: 'PERSONNES',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['employee'],
    permission: null,
  },
  entrees: {
    code: 'entrees',
    libelle: 'Entrées',
    definition: 'Nombre de personnes entrées pendant la période.',
    formule: 'Dossiers dont la date d’entrée tombe dans la période, bornes incluses.',
    unite: 'PERSONNES',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['employee'],
    permission: null,
  },
  sorties: {
    code: 'sorties',
    libelle: 'Sorties',
    definition: 'Nombre de personnes parties pendant la période.',
    formule: 'Dossiers dont la date de départ tombe dans la période, bornes incluses.',
    unite: 'PERSONNES',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['employee'],
    permission: null,
  },
  turnover: {
    code: 'turnover',
    libelle: 'Turnover',
    definition: 'Part des départs rapportée à l’effectif moyen de la période.',
    formule:
      'Départs sur la période ÷ effectif moyen de la période, l’effectif moyen étant la moyenne des effectifs du premier et du dernier jour.',
    unite: 'CENTIEMES_POURCENT',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['employee'],
    permission: null,
  },
  repartition_departement: {
    code: 'repartition_departement',
    libelle: 'Répartition par département',
    definition: 'Effectif du dernier jour de la période, réparti par département.',
    formule:
      'Effectif du dernier jour de la période, groupé par département de rattachement du dossier.',
    unite: 'PERSONNES',
    forme: 'SERIE',
    temporalite: 'PERIODE',
    sources: ['employee', 'department'],
    permission: null,
  },
  absence_jours: {
    code: 'absence_jours',
    libelle: 'Jours d’absence par personne',
    definition:
      'Nombre moyen de jours d’absence accordés par personne sur la période, toutes natures de congé confondues.',
    formule:
      'Somme des demi-journées décomptées des absences accordées dont le premier jour tombe dans la période, divisée par deux, puis par l’effectif de la période.',
    unite: 'CENTIEMES_JOUR',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['leave_request', 'employee'],
    permission: null,
  },
  solde_moyen: {
    code: 'solde_moyen',
    libelle: 'Solde moyen disponible',
    definition:
      'Solde de congés disponible moyen par personne au dernier jour de la période, en demi-journées.',
    formule:
      'Somme de tous les mouvements de solde dont la date d’effet est antérieure ou égale au dernier jour de la période, divisée par l’effectif de la période.',
    unite: 'CENTIEMES_DEMI_JOURNEE',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['leave_balance_movement', 'employee'],
    permission: null,
  },
  completion_evaluations: {
    code: 'completion_evaluations',
    libelle: 'Complétion des évaluations',
    definition:
      'Part des évaluations finalisées parmi celles attendues sur les campagnes dont la période évaluée se termine dans la période.',
    formule:
      'Évaluations finalisées ÷ évaluations attendues, les évaluations annulées étant exclues des deux termes.',
    unite: 'CENTIEMES_POURCENT',
    forme: 'VALEUR',
    temporalite: 'PERIODE',
    sources: ['evaluation', 'evaluation_campaign', 'employee'],
    permission: null,
  },
  distribution_scores: {
    code: 'distribution_scores',
    libelle: 'Distribution des scores',
    definition:
      'Répartition des scores finalisés par tranche de dix points de pourcentage, sur les campagnes dont la période évaluée se termine dans la période.',
    formule:
      'Scores finalisés exprimés en pourcentage de l’échelle de leur grille, puis groupés par tranche de dix points.',
    unite: 'PERSONNES',
    forme: 'SERIE',
    temporalite: 'PERIODE',
    sources: ['evaluation', 'evaluation_template', 'employee'],
    /*
     * La seule permission supplémentaire du registre, et elle désigne une
     * **population** : celle qui contrôle (`HRP-089`). Un manager en est
     * exclu à dessein — il y lirait la distribution de sa propre notation,
     * l'instrument qui le mesure. `CA-4` se vérifie donc sur un cas réel et
     * non sur un indicateur inventé pour le test.
     */
    permission: PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER,
  },

  // -------------------------------------------------------------------------
  // Les alertes — ce qui se passe **à ce jour**, et non sur la période
  // -------------------------------------------------------------------------

  /*
   * « Qui est en congé aujourd'hui » — la première question d'une vue
   * d'ensemble. Un **instant**, comme les alertes : le chiffre ne change pas
   * selon qu'on regarde le trimestre ou l'année (`HRP-096`). Il compte des
   * absences et non des personnes, mais `RG-CON-01` refuse deux absences
   * accordées qui se chevauchent : à un jour donné, c'est le même nombre.
   */
  absents_aujourdhui: {
    code: 'absents_aujourdhui',
    libelle: 'En congé aujourd’hui',
    definition: 'Nombre d’absences accordées en cours à ce jour.',
    formule:
      'Absences accordées dont le premier jour est antérieur ou égal à ce jour et le dernier jour postérieur ou égal à ce jour.',
    unite: 'ABSENCES',
    forme: 'VALEUR',
    temporalite: 'INSTANT',
    sources: ['leave_request', 'employee'],
    permission: null,
  },
  absences_a_venir: {
    code: 'absences_a_venir',
    libelle: 'Absences à venir',
    definition: `Nombre d’absences accordées qui commencent dans les ${String(
      JOURS_HORIZON_ALERTE,
    )} prochains jours.`,
    formule: `Absences accordées dont le premier jour est postérieur à ce jour et antérieur ou égal à ce jour plus ${String(
      JOURS_HORIZON_ALERTE,
    )} jours.`,
    unite: 'ABSENCES',
    forme: 'VALEUR',
    temporalite: 'INSTANT',
    sources: ['leave_request', 'employee'],
    permission: null,
  },
  documents_expirant: {
    code: 'documents_expirant',
    libelle: 'Documents qui expirent',
    definition: `Nombre de documents dont l’échéance tombe dans les ${String(
      JOURS_HORIZON_ALERTE,
    )} prochains jours ou est déjà passée.`,
    formule: `Documents dont la date d’expiration est antérieure ou égale à ce jour plus ${String(
      JOURS_HORIZON_ALERTE,
    )} jours.`,
    unite: 'DOCUMENTS',
    forme: 'VALEUR',
    temporalite: 'INSTANT',
    sources: ['employee_document', 'employee'],
    /*
     * Les documents employés sont confiés aux **seuls rôles RH** (`HRP-018`,
     * `HRP-045`) : un manager détient `employes.document.equipe_consulter`,
     * qui ouvre les documents **partagés** de son équipe et jamais un
     * `CONFIDENTIEL_RH`. Compter sans distinguer lui dirait combien de
     * pièces confidentielles arrivent à échéance sur ses collaborateurs —
     * un chiffre qu'aucune de ses lectures ne lui donne.
     */
    permission: PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER,
  },
  evaluations_en_retard: {
    code: 'evaluations_en_retard',
    libelle: 'Évaluations en retard',
    definition: 'Nombre d’évaluations non rendues dont l’échéance de campagne est passée.',
    formule:
      'Évaluations à faire ou en brouillon, sur une campagne lancée dont la date de clôture est antérieure à ce jour. Une évaluation soumise n’est jamais en retard.',
    unite: 'EVALUATIONS',
    forme: 'VALEUR',
    temporalite: 'INSTANT',
    sources: ['evaluation', 'evaluation_campaign', 'employee'],
    /*
     * **Aucune permission supplémentaire**, à l'inverse de la distribution
     * des scores. Celle-ci est l'instrument qui mesure l'évaluateur
     * (`HRP-089`) ; un retard est un travail à faire, et c'est au manager
     * qu'il s'adresse d'abord. L'exiger sous `performance.campagne.consulter`
     * — que le manager ne détient pas — aurait caché l'alerte à son
     * destinataire. La population, elle, reste celle de la portée.
     */
    permission: null,
  },
  demandes_en_attente: {
    code: 'demandes_en_attente',
    libelle: 'Demandes de congé en attente',
    definition: 'Nombre de demandes de congé qui attendent une décision.',
    formule: 'Demandes au statut « en attente », quelle que soit leur date.',
    unite: 'DEMANDES',
    forme: 'VALEUR',
    temporalite: 'INSTANT',
    sources: ['leave_request', 'employee'],
    /*
     * `conges.demande.valider` désigne la **population** qui décide
     * (`HRP-065`, même arbitrage) : un chiffre de demandes en attente
     * s'adresse à qui peut les traiter. Et ce n'est pas une permission que
     * tout le monde détient en portée `propre` — le piège de `HRP-062` —,
     * le rôle Employé implicite ne la portant pas.
     */
    permission: PERMISSIONS.CONGES_DEMANDE_VALIDER,
  },
};

export const INDICATEURS_LISTE: readonly Indicateur[] = CODES_INDICATEUR.map(
  (code) => INDICATEURS[code],
);

// ---------------------------------------------------------------------------
// La période
// ---------------------------------------------------------------------------

/** Une période de calcul, **bornes incluses**. */
export interface Periode {
  debut: string;
  fin: string;
}

/** La période telle qu'elle a été appliquée, et dont la réponse dit les bornes. */
export interface PeriodeAppliquee extends Periode {
  bornes: typeof BORNES_PERIODE;
}

/**
 * Le sélecteur de période.
 *
 * `.strict()` **refuse** tout autre paramètre plutôt que de l'ignorer
 * (`HRP-072`, `HRP-081`) : le périmètre ne se choisit pas depuis le client,
 * il vient de la portée (`CA-3`), et un `?departement=` silencieusement
 * ignoré laisserait croire le contraire.
 */
const bornesPeriode = {
  debut: z.iso.date(),
  fin: z.iso.date(),
};

const periodeOrdonnee = (p: Periode) => p.debut <= p.fin;
const refusPeriode = {
  message: 'La fin de la période ne peut pas précéder son début.',
  path: ['fin'],
};

export const periodeSchema = z.object(bornesPeriode).strict().refine(periodeOrdonnee, refusPeriode);

/**
 * Le sélecteur du tableau de bord : une période, et un **resserrement**
 * facultatif (`HRP-096`).
 *
 * **Le périmètre ne s'élargit pas, il se restreint.** La population reste
 * celle de la portée de la permission que la route déclare (`HRP-095`) ;
 * `departementId` et `siteId` ne font que découper **à l'intérieur** de
 * cette population, et il n'existe aucune valeur qui l'étende. C'est ce qui
 * permet au filtre d'exister sans rouvrir la question que `CA-3` ferme :
 * personne ne choisit son périmètre, chacun choisit ce qu'il regarde dans le
 * sien.
 *
 * **Pas d'héritage de département** (`HRP-057`, même arbitrage) : un
 * département parent ne couvre pas ses enfants. Deux écrans ont déjà tranché
 * ainsi, et une troisième règle de couverture aurait fini par ne pas
 * s'appliquer de la même façon.
 *
 * `.strict()` refuse tout autre paramètre plutôt que de l'ignorer
 * (`HRP-072`, `HRP-081`).
 */
export const selecteurObjet = z.object({
  ...bornesPeriode,
  departementId: z.uuid().optional(),
  siteId: z.uuid().optional(),
});

/**
 * L'ordre des bornes, exporté pour que **tout** schéma qui porte une période
 * le pose de la même façon. Deux `refine` écrits séparément auraient fini par
 * ne pas rendre le même message sur le même champ.
 */
export const periodeRefus = refusPeriode;
export const periodeEstOrdonnee = periodeOrdonnee;

export const tableauDeBordSchema = selecteurObjet.strict().refine(periodeOrdonnee, refusPeriode);

export type SelecteurTableauDeBord = z.infer<typeof tableauDeBordSchema>;

/** Le resserrement tel qu'il a été appliqué — avec les noms, pour l'écran. */
export interface PerimetreApplique {
  departement: { id: string; nom: string } | null;
  site: { id: string; nom: string } | null;
}

export const codeIndicateurSchema = z.enum(CODES_INDICATEUR);

// ---------------------------------------------------------------------------
// Le résultat
// ---------------------------------------------------------------------------

/** Une ligne de répartition, avant masquage. */
export interface LigneBrute {
  cle: string;
  libelle: string;
  /** Les personnes que cette ligne agrège — c'est elle que le seuil regarde. */
  population: number;
  valeur: number | null;
}

/** Ce qu'un calcul rend : une valeur, une série, et rien d'autre. */
export interface CalculBrut {
  valeur: number | null;
  series?: readonly LigneBrute[];
}

export interface LigneIndicateur extends LigneBrute {
  masque: boolean;
  motifMasquage: MotifMasquage | null;
}

/**
 * Ce que le chiffre décrit : la période appliquée, ou le jour regardé.
 *
 * Une **union** et non deux champs dont l'un serait nul : un indicateur
 * d'instant n'a aucune forme où une période pourrait entrer, et rendre la
 * période sélectionnée à côté d'un chiffre qu'elle n'a pas produit aurait
 * été le mensonge que la temporalité existe pour écarter.
 */
export type ReferenceIndicateur =
  ({ type: 'PERIODE' } & PeriodeAppliquee) | { type: 'INSTANT'; date: string };

/**
 * Les deux repères d'un calcul, posés **une fois** pour tout le tableau de
 * bord : la période demandée, et le jour du serveur.
 *
 * `CA-4` tient par là — tous les indicateurs d'une même réponse partagent le
 * même cadre, là où un calcul qui relirait l'horloge aurait pu changer de
 * jour entre la première carte et la dernière.
 */
export interface CadreCalcul {
  periode: Periode;
  /** Le jour du **serveur** : l'horloge d'un poste mal réglé ne décide de rien. */
  instant: string;
}

/**
 * La référence d'un indicateur, **lue dans le registre** et jamais choisie
 * au point d'appel.
 */
export function referenceDe(declaration: Indicateur, cadre: CadreCalcul): ReferenceIndicateur {
  if (declaration.temporalite === 'INSTANT') return { type: 'INSTANT', date: cadre.instant };
  return {
    type: 'PERIODE',
    debut: cadre.periode.debut,
    fin: cadre.periode.fin,
    bornes: BORNES_PERIODE,
  };
}

export interface ResultatIndicateur extends Indicateur {
  /** `CA-7` de `HRP-095` — ce que le chiffre décrit, bornes comprises. */
  reference: ReferenceIndicateur;
  /** Les personnes du périmètre sur la période (`CA-3`). */
  population: number;
  valeur: number | null;
  masque: boolean;
  motifMasquage: MotifMasquage | null;
  /**
   * La liste nominative (`HRP-097`) reste sous le seuil même quand le chiffre
   * n'y est pas (`INDICATEURS_HORS_SEUIL`) — l'écran lit ce drapeau et ne
   * demande pas ce que le serveur refusera (`CA-6`).
   */
  compositionMasquee: boolean;
  series: readonly LigneIndicateur[];
}

/**
 * Le seuil, en une fonction : au-dessous de cinq personnes, rien ne sort.
 *
 * Elle rend le **motif** et non un booléen : l'écran doit pouvoir expliquer
 * un rapport vide, et « aucune donnée » se lit comme une panne (`HRP-069`).
 */
export function motifMasquage(population: number): MotifMasquage | null {
  return population < SEUIL_REIDENTIFICATION ? 'EFFECTIF_INSUFFISANT' : null;
}

/**
 * Compose le résultat d'un indicateur : déclaration, période, masquage.
 *
 * **Le seul endroit où `CA-5` est écrit**, pour les neuf indicateurs et pour
 * ceux de `HRP-132`.
 */
export function construireResultat(
  declaration: Indicateur,
  cadre: CadreCalcul,
  population: number,
  brut: CalculBrut,
  /** `INDICATEURS_HORS_SEUIL` applicable — décidé par l'appelant, qui connaît la découpe. */
  horsSeuil = false,
): ResultatIndicateur {
  const leve = horsSeuil && INDICATEURS_HORS_SEUIL.includes(declaration.code);
  const motifPopulation = motifMasquage(population);
  const motif = leve ? null : motifPopulation;

  return {
    ...declaration,
    reference: referenceDe(declaration, cadre),
    population,
    valeur: motif ? null : brut.valeur,
    masque: motif !== null,
    motifMasquage: motif,
    compositionMasquee: motifPopulation !== null,
    series: (brut.series ?? []).map((ligne) => {
      // Le seuil se pose **aussi** sur la ligne : un total au-dessus du seuil
      // ne dit rien du département de deux personnes qu'il contient.
      const motifLigne = leve ? null : (motif ?? motifMasquage(ligne.population));
      return {
        ...ligne,
        valeur: motifLigne ? null : ligne.valeur,
        masque: motifLigne !== null,
        motifMasquage: motifLigne,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Les formules qui se décident sans la base
// ---------------------------------------------------------------------------

/** Toutes les unités du registre sont des centièmes. */
export const CENTIEMES = 100;

/** Cent pour cent, en centièmes de pour cent. */
export const POURCENT_COMPLET_CENTIEMES = 100 * CENTIEMES;

/**
 * `RG-REP-01` — turnover = départs ÷ effectif moyen de la période.
 *
 * L'effectif moyen est la **moyenne des effectifs de début et de fin**, ce
 * que la documentation donne comme définition de référence. Elle n'est pas
 * nécessairement entière, et c'est pourquoi la division se fait sur la
 * **somme** des deux effectifs : multiplier par deux le numérateur évite de
 * représenter la demi-personne, et l'arrondi n'a lieu qu'au résultat
 * (`HRP-083`).
 *
 * Un effectif moyen nul rend `null` et non zéro : sans personne à compter il
 * n'y a pas de taux, et zéro décrirait une entreprise qui ne perd personne
 * (`HRP-083`, `HRP-092` : rien n'est pas zéro).
 */
export function turnoverCentiemes(
  sorties: number,
  effectifDebut: number,
  effectifFin: number,
): number | null {
  const sommeEffectifs = effectifDebut + effectifFin;
  if (sommeEffectifs <= 0) return null;
  return arrondirDivision(sorties * 2 * POURCENT_COMPLET_CENTIEMES, sommeEffectifs);
}

/**
 * Une part en centièmes de pour cent — complétion, et tout taux à venir.
 *
 * `attendues` nul rend `null` : « aucune évaluation attendue » n'est pas
 * « 0 % de complétion », et ce n'est pas non plus 100 %.
 */
export function partCentiemes(realisees: number, attendues: number): number | null {
  if (attendues <= 0) return null;
  return arrondirDivision(realisees * POURCENT_COMPLET_CENTIEMES, attendues);
}

/**
 * Une moyenne par personne, en centièmes de l'unité du total.
 *
 * Un effectif nul rend `null`, pour la même raison que le turnover.
 */
export function moyenneParPersonneCentiemes(total: number, effectif: number): number | null {
  if (effectif <= 0) return null;
  return arrondirDivision(total * CENTIEMES, effectif);
}

/**
 * Des demi-journées d'absence rendues en **centièmes de jour par personne**.
 *
 * La conversion entre dans la division plutôt que de la précéder : diviser
 * d'abord par deux aurait arrondi une première fois, et un rapport dont on
 * recompte le total à la main ne retomberait pas dessus (`HRP-083`).
 */
export function joursParPersonneCentiemes(demiJournees: number, effectif: number): number | null {
  if (effectif <= 0) return null;
  return arrondirDivision(demiJournees * CENTIEMES, effectif * DEMI_JOURNEES_PAR_JOUR);
}

/**
 * Les tranches de la distribution des scores : dix points de pourcentage.
 *
 * **Le pourcentage et non le point**, parce qu'une entreprise peut faire
 * tourner deux grilles d'échelles différentes sur la même période : deux
 * notes sur deux échelles ne se rangent pas dans la même barre, là où le
 * pourcentage, sans unité des deux côtés, se compare toujours (`HRP-094`,
 * même arbitrage).
 */
export const LARGEUR_TRANCHE_DIXIEMES = 10 * 10;

export const TRANCHES_DISTRIBUTION = 10;

/**
 * Range un pourcentage (en **dixièmes de pour cent**, l'unité de
 * `pourcentageDepuisScore`) dans sa tranche, de 0 à 9.
 *
 * 100 % tombe dans la dernière tranche et non dans une onzième : la tranche
 * haute se lit « 90 à 100 % », bornes incluses des deux côtés.
 */
export function trancheDistribution(pourcentageDixiemes: number): number {
  const tranche = Math.floor(pourcentageDixiemes / LARGEUR_TRANCHE_DIXIEMES);
  return Math.min(Math.max(tranche, 0), TRANCHES_DISTRIBUTION - 1);
}

/** Le libellé d'une tranche : « 70 – 80 % ». */
export function libelleTranche(tranche: number): string {
  return `${tranche * 10} – ${(tranche + 1) * 10} %`;
}

// ---------------------------------------------------------------------------
// Le catalogue, filtré par les droits
// ---------------------------------------------------------------------------

/**
 * Les indicateurs qu'un appelant peut demander.
 *
 * Le filtre porte sur la permission **supplémentaire** de l'indicateur : la
 * permission de la route, elle, a déjà été vérifiée par la garde — c'est
 * elle qui a laissé entrer (`HRP-017`).
 */
export function indicateursLisibles(
  detient: (permission: Permission) => boolean,
): readonly Indicateur[] {
  return INDICATEURS_LISTE.filter((i) => i.permission === null || detient(i.permission));
}

// ---------------------------------------------------------------------------
// Les sections du tableau de bord (`HRP-096`, `REP-DSH-001`)
// ---------------------------------------------------------------------------

/**
 * Les quatre sections de `REP-DSH-001`.
 *
 * Une **liste déclarée**, comme les codes d'indicateur : une section qui
 * s'ajoute est une décision (`HRP-080`, `HRP-088`).
 */
export const SECTIONS_TABLEAU_BORD = ['EFFECTIFS', 'CONGES', 'PERFORMANCE', 'ALERTES'] as const;

export type SectionTableauBord = (typeof SECTIONS_TABLEAU_BORD)[number];

export const LIBELLES_SECTION: Readonly<Record<SectionTableauBord, string>> = {
  EFFECTIFS: 'Effectifs',
  CONGES: 'Congés',
  PERFORMANCE: 'Performance',
  ALERTES: 'Alertes',
};

/**
 * Le rangement des indicateurs par section (`CA-1`).
 *
 * **Une table et non un champ sur l'indicateur** : la section décrit une
 * mise en page, l'indicateur décrit une mesure, et ranger la première dans
 * le second aurait obligé `HRP-097` et `HRP-132`, qui n'ont pas de sections,
 * à porter une donnée dont ils n'ont que faire.
 *
 * **L'ordre est celui de la lecture** et non celui du registre : un tableau
 * de bord se parcourt de l'effectif vers ce qui réclame une décision.
 *
 * Un test fige le fait que **chaque indicateur figure dans exactement une
 * section** : un indicateur déclaré mais non rangé n'apparaîtrait nulle
 * part, ce qui est la façon la plus discrète de livrer une promesse vide.
 */
export const INDICATEURS_PAR_SECTION: Readonly<
  Record<SectionTableauBord, readonly CodeIndicateur[]>
> = {
  EFFECTIFS: ['effectif', 'entrees', 'sorties', 'turnover', 'repartition_departement'],
  CONGES: ['absents_aujourdhui', 'absence_jours', 'solde_moyen', 'absences_a_venir'],
  PERFORMANCE: ['completion_evaluations', 'distribution_scores'],
  ALERTES: ['documents_expirant', 'evaluations_en_retard', 'demandes_en_attente'],
};

/** Une section du tableau de bord, telle que l'écran la reçoit. */
export interface SectionResultat {
  code: SectionTableauBord;
  libelle: string;
  indicateurs: readonly ResultatIndicateur[];
}

/** Le tableau de bord `REP-DSH-001` en une réponse (`CA-1`, `CA-4`). */
export interface TableauDeBord {
  /** La période appliquée — celle de **tous** les indicateurs de période. */
  periode: PeriodeAppliquee;
  /** Le jour du serveur — celui de **tous** les indicateurs d'instant. */
  instant: string;
  perimetre: PerimetreApplique;
  /** Les personnes du périmètre sur la période (`CA-7`). */
  population: number;
  sections: readonly SectionResultat[];
}

/**
 * Les sections qu'un appelant peut lire, et les codes qu'elles portent
 * (`CA-3`).
 *
 * **Une section sans indicateur lisible n'apparaît pas.** Un titre suivi du
 * vide se lit comme une panne (`HRP-069`), et un bloc « Performance » vide
 * devant un manager lui ferait chercher un droit qu'il n'aura jamais. Le
 * filtre porte sur la permission **supplémentaire** de chaque indicateur :
 * celle de la route a déjà laissé entrer (`HRP-017`).
 */
export function sectionsLisibles(
  detient: (permission: Permission) => boolean,
): readonly { code: SectionTableauBord; libelle: string; codes: readonly CodeIndicateur[] }[] {
  return SECTIONS_TABLEAU_BORD.map((section) => ({
    code: section,
    libelle: LIBELLES_SECTION[section],
    codes: INDICATEURS_PAR_SECTION[section].filter(
      (code) => INDICATEURS[code].permission === null || detient(INDICATEURS[code].permission),
    ),
  })).filter((section) => section.codes.length > 0);
}

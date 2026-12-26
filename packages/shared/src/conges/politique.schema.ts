/**
 * Politique de congés : types, règles d'acquisition, jours fériés (HRP-056).
 *
 * C'est le ticket où « configuration plutôt que développement sur mesure » se
 * joue : deux entreprises aux conventions différentes doivent tourner sur le
 * même code. Trois décisions tiennent le reste.
 *
 *  • **Un type de congé porte des indicateurs de comportement**, jamais un
 *    comportement codé en dur par code de type. `if (type.code === 'MALADIE')`
 *    serait la première ligne d'un fork par client.
 *  • **Une règle d'acquisition ne se modifie pas, elle se versionne** (`CA-2`)
 *    — changer la politique en septembre ne doit pas réécrire ce qui a été
 *    acquis en mars. La version applicable se choisit à une date, par une
 *    fonction pure (`acquisition.ts`).
 *  • **Les quantités sont des demi-journées entières.** Une demi-journée est
 *    la plus petite unité que le produit connaisse (`HRP-058`), et l'entier
 *    évite le flottant que la règle de calcul du projet interdit.
 *
 * Hors de ce fichier : l'écran (`HRP-057`), le calcul des soldes (`HRP-058`)
 * et l'exclusion des jours fériés du décompte (`HRP-059`), qui liront ce
 * vocabulaire sans le redéfinir.
 */

import { z } from 'zod';
import { paysSchema } from '../console/creation.schema';
import { dateCivileSchema } from '../employes/employe.schema';
import {
  codeStructureSchema,
  nomStructureSchema,
  type StructureStatut,
} from '../organisation/structure.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Comment un type de congé se décompte.
 *
 * `OUVRE` exclut week-ends et jours fériés du calendrier du site, `CALENDAIRE`
 * les inclut — certains congés exceptionnels se comptent en jours calendaires
 * (`HRP-059`, CA-4). L'indicateur vit ici, sur le type, parce que c'est le
 * type qui le décide ; `HRP-059` l'appliquera sans avoir à le déclarer.
 */
export const MODES_DECOMPTE = ['OUVRE', 'CALENDAIRE'] as const;

export type ModeDecompte = (typeof MODES_DECOMPTE)[number];

export const modeDecompteSchema = z.enum(MODES_DECOMPTE);

/** Comment les droits s'acquièrent. Miroir de l'énumération PostgreSQL. */
export const MODES_ACQUISITION = ['FORFAIT_ANNUEL', 'MENSUEL', 'ANCIENNETE'] as const;

export type ModeAcquisition = (typeof MODES_ACQUISITION)[number];

export const modeAcquisitionSchema = z.enum(MODES_ACQUISITION);

/** À qui une règle s'applique. */
export const CIBLES_REGLE = ['TOUS', 'SITE', 'DEPARTEMENT', 'GRADE'] as const;

export type CibleRegle = (typeof CIBLES_REGLE)[number];

export const cibleRegleSchema = z.enum(CIBLES_REGLE);

/**
 * Spécificité d'une cible : la plus spécifique l'emporte.
 *
 * Déclarée ici plutôt que dans l'écran qui arbitre les chevauchements
 * (`HRP-057`, CA-6) : l'ordre est une propriété du modèle, et le moteur de
 * soldes (`HRP-058`) aura exactement le même besoin. Deux tables d'ordre
 * finiraient par ne plus dire la même chose.
 */
export const SPECIFICITE_CIBLE: Readonly<Record<CibleRegle, number>> = {
  TOUS: 0,
  SITE: 1,
  DEPARTEMENT: 2,
  GRADE: 3,
};

export const LIBELLE_CONGE_MAX = 120;
export const LIBELLE_JOUR_FERIE_MAX = 120;

/** Un an de demi-journées : au-delà, c'est une faute de saisie. */
export const DEMI_JOURNEES_MAX = 732;

/** Préavis maximal : un an. Au-delà, c'est une faute de saisie. */
export const PREAVIS_MAX_JOURS = 365;

/** Nombre maximal de paliers d'un barème d'ancienneté. */
export const PALIERS_MAX = 20;

/** Ancienneté maximale qu'un palier peut viser, en années. */
export const ANCIENNETE_MAX = 60;

/**
 * Quantité en **demi-journées entières**.
 *
 * Jamais un nombre de jours fractionnaire : `0.1 + 0.2` ne fait pas `0.3`, et
 * un solde qui dérive au centième cesse d'être un solde. La même unité servira
 * aux mouvements de `HRP-058`.
 */
export const demiJourneesSchema = z.int().min(0).max(DEMI_JOURNEES_MAX);

const identifiantSchema = z.uuid();

/**
 * Couleur d'affichage d'un type, en hexadécimal.
 *
 * Normalisée en minuscules : `#A1B2C3` et `#a1b2c3` sont la même couleur, et
 * deux écritures de la même valeur rendent toute comparaison fausse.
 */
export const couleurCongeSchema = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, { message: 'couleur hexadécimale `#rrggbb`' })
  .transform((valeur) => valeur.toLowerCase());

// ---------------------------------------------------------------------------
// Types de congé
// ---------------------------------------------------------------------------

/**
 * Nature d'un type : elle décide de **ce qui se règle**.
 *
 *  • `CONGE` s'acquiert — au mois ou à l'année ;
 *  • `MALADIE` se plafonne à l'année et ne retranche aucun solde ;
 *  • `AUTORISATION` se compte en **minutes**, par créneaux, sous un plafond
 *    journalier ;
 *  • `AUTRE` garde les réglages génériques.
 */
export const NATURES_CONGE = ['CONGE', 'MALADIE', 'AUTORISATION', 'AUTRE'] as const;

export type NatureConge = (typeof NATURES_CONGE)[number];

/** Durée d'un créneau d'autorisation. */
export const CRENEAUX_AUTORISATION = [30, 60] as const;

/** Plafond journalier maximal d'une autorisation : au-delà, c'est une absence. */
export const PLAFOND_JOURNALIER_MAX_MINUTES = 720;

/**
 * Couleurs proposées, en pastilles. Une palette fermée à l'écran : un choix
 * libre donne des calendriers où deux types se confondent.
 */
export const PALETTE_CONGES = [
  '#2563eb',
  '#0891b2',
  '#0d9488',
  '#16a34a',
  '#65a30d',
  '#ca8a04',
  '#ea580c',
  '#dc2626',
  '#db2777',
  '#9333ea',
  '#4f46e5',
  '#475569',
] as const;

const typeCongeBaseSchema = z.object({
  /** Absent : attribué par le serveur. */
  code: codeStructureSchema.optional(),
  nature: z.enum(NATURES_CONGE).optional(),
  /** Maladie : demi-journées admises par année civile. */
  plafondAnnuelDemiJournees: z.int().min(1).max(DEMI_JOURNEES_MAX).nullish(),
  /** Autorisation : minutes admises par jour. */
  plafondJournalierMinutes: z.int().min(30).max(PLAFOND_JOURNALIER_MAX_MINUTES).nullish(),
  /** Autorisation : pas de la durée, trente minutes ou une heure. */
  creneauMinutes: z.union([z.literal(30), z.literal(60)]).nullish(),
  libelle: nomStructureSchema,
  couleur: couleurCongeSchema,
  /**
   * Le congé se retranche-t-il d'un solde ?
   *
   * Non pour un congé sans solde ou un congé exceptionnel : la demande suit le
   * même circuit, elle ne consomme simplement rien.
   */
  decompteLeSolde: z.boolean(),
  /** Une pièce justificative est-elle exigée à la demande (`HRP-061`) ? */
  justificatifRequis: z.boolean(),
  /**
   * L'absence apparaît-elle dans le calendrier d'équipe (`HRP-064`) ?
   *
   * Ce que les collègues y voient reste « Absent(e) », **sans type ni motif**
   * (`RG-CON-05`) : l'indicateur ouvre ou ferme la ligne, il ne lève jamais
   * l'anonymat du motif. Le fermer sert aux types dont la seule présence au
   * calendrier en dirait trop.
   */
  visibleDesCollegues: z.boolean(),
  /** Le reliquat de fin d'année est-il reporté sur l'année suivante ? */
  reportable: z.boolean(),
  /**
   * Plafond du report, en demi-journées. Absent : report sans plafond.
   *
   * N'a de sens qu'avec `reportable` ; la cohérence des deux est vérifiée par
   * le service **et** par une contrainte `CHECK`, l'écran n'étant pas le seul
   * chemin d'écriture.
   */
  plafondReportDemiJournees: demiJourneesSchema.nullish(),
  /** Absent : jours ouvrés du rythme de l'employé. */
  modeDecompte: modeDecompteSchema.optional(),
  /**
   * Délai de préavis exigé, en **jours civils** avant le premier jour
   * d'absence (`HRP-061`, `CA-3`). `0` : aucun préavis.
   *
   * En jours civils et non ouvrés : « quinze jours avant » est ce que dit une
   * convention collective, et le traduire en ouvrés obligerait à consulter le
   * calendrier du site pour une règle qui ne le mentionne pas.
   */
  preavisJours: z.int().min(0).max(PREAVIS_MAX_JOURS).default(0),
  /**
   * Une dérogation **justifiée** peut-elle lever le préavis (`CA-3`) ?
   *
   * Un indicateur de comportement, comme les autres : un deuil ou une
   * hospitalisation ne préviennent pas quinze jours à l'avance, et coder
   * l'exception par code de type serait la première ligne d'un fork par
   * client (`HRP-056`).
   */
  derogationPreavisAutorisee: z.boolean().default(false),
  /**
   * Une demande portant sur une période **passée** est-elle acceptée
   * (`CA-6`) ?
   *
   * La régularisation est l'exception et non la règle : fermée par défaut,
   * parce qu'une absence qu'on déclare après coup échappe à tout arbitrage.
   */
  regularisationAutorisee: z.boolean().default(false),
});

/** Acquisition posée **avec** le type : tant par mois, ou tant par an. */
export const acquisitionTypeSchema = z.object({
  mode: z.enum(['MENSUEL', 'FORFAIT_ANNUEL']),
  valeurDemiJournees: z.int().min(1).max(DEMI_JOURNEES_MAX),
  /** Absente : le premier janvier de l'année en cours. */
  dateEffet: dateCivileSchema.optional(),
});

export type AcquisitionTypeInput = z.infer<typeof acquisitionTypeSchema>;

/** Ce que la nature exige ou interdit. La base porte la même règle. */
export function incoherencesDeNature(valeur: {
  nature: NatureConge;
  decompteLeSolde: boolean;
  plafondAnnuelDemiJournees?: number | null | undefined;
  plafondJournalierMinutes?: number | null | undefined;
  creneauMinutes?: number | null | undefined;
}): { champ: string; regle: string }[] {
  const plafond = valeur.plafondJournalierMinutes ?? null;
  const creneau = valeur.creneauMinutes ?? null;

  if (valeur.nature !== 'AUTORISATION') {
    return plafond === null && creneau === null
      ? []
      : [{ champ: 'plafondJournalierMinutes', regle: REFUS_CONGES.HEURES_SANS_AUTORISATION }];
  }

  const problemes: { champ: string; regle: string }[] = [];
  if (valeur.decompteLeSolde) {
    problemes.push({ champ: 'decompteLeSolde', regle: REFUS_CONGES.AUTORISATION_SANS_SOLDE });
  }
  if (creneau === null) {
    problemes.push({ champ: 'creneauMinutes', regle: REFUS_CONGES.CRENEAU_REQUIS });
  }
  if (plafond === null || (creneau !== null && plafond % creneau !== 0)) {
    problemes.push({
      champ: 'plafondJournalierMinutes',
      regle: REFUS_CONGES.PLAFOND_JOURNALIER_INVALIDE,
    });
  }
  return problemes;
}

export const creerTypeCongeSchema = typeCongeBaseSchema.extend({
  acquisition: acquisitionTypeSchema.nullish(),
});

export type CreerTypeCongeInput = z.infer<typeof creerTypeCongeSchema>;

/**
 * Modification partielle.
 *
 * Le **code n'y figure pas** : c'est la référence stable que citeront les
 * demandes, les mouvements de solde et les fichiers d'import. Le renommer
 * délierait silencieusement ce qui le cite ; le libellé, lui, se corrige.
 */
export const modifierTypeCongeSchema = typeCongeBaseSchema
  .omit({ code: true })
  .partial()
  // Les défauts de la création s'appliqueraient aux clés **absentes** : une
  // correction de couleur aurait remis le préavis à zéro.
  .extend({
    preavisJours: z.int().min(0).max(PREAVIS_MAX_JOURS).optional(),
    derogationPreavisAutorisee: z.boolean().optional(),
    regularisationAutorisee: z.boolean().optional(),
  });

export type ModifierTypeCongeInput = z.infer<typeof modifierTypeCongeSchema>;

export interface TypeCongeFiche {
  id: string;
  code: string;
  nature: NatureConge;
  plafondAnnuelDemiJournees: number | null;
  plafondJournalierMinutes: number | null;
  creneauMinutes: number | null;
  libelle: string;
  couleur: string;
  decompteLeSolde: boolean;
  justificatifRequis: boolean;
  visibleDesCollegues: boolean;
  reportable: boolean;
  plafondReportDemiJournees: number | null;
  modeDecompte: ModeDecompte;
  preavisJours: number;
  derogationPreavisAutorisee: boolean;
  regularisationAutorisee: boolean;
  statut: StructureStatut;
}

// ---------------------------------------------------------------------------
// Règles d'acquisition
// ---------------------------------------------------------------------------

/**
 * Un palier de barème : « à partir de `ansMin` années, `demiJournees` ».
 *
 * Le barème est une liste de paliers et non une formule : une convention
 * collective se lit palier par palier, et une formule obligerait à redéployer
 * pour chaque client.
 */
export const palierAncienneteSchema = z.object({
  ansMin: z.int().min(0).max(ANCIENNETE_MAX),
  demiJournees: demiJourneesSchema,
});

export type PalierAnciennete = z.infer<typeof palierAncienneteSchema>;

const regleBaseSchema = z.object({
  typeCongeId: identifiantSchema,
  cible: cibleRegleSchema,
  /** Site, département ou grade visé. Nul si et seulement si `cible` vaut `TOUS`. */
  cibleId: identifiantSchema.nullish(),
  mode: modeAcquisitionSchema,
  /**
   * Quantité acquise : par an en `FORFAIT_ANNUEL`, par mois en `MENSUEL`,
   * ignorée en `ANCIENNETE` où c'est le barème qui décide.
   */
  valeurDemiJournees: demiJourneesSchema,
  /** Barème d'ancienneté. Vide hors du mode `ANCIENNETE`. */
  bareme: z.array(palierAncienneteSchema).max(PALIERS_MAX),
  /**
   * Date à partir de laquelle cette version s'applique.
   *
   * C'est elle, et non la date d'enregistrement, qui choisit la version
   * applicable : une politique se décide en novembre pour janvier.
   */
  dateEffet: dateCivileSchema,
});

/**
 * Enregistrer une règle, c'est **créer une version** (`CA-2`).
 *
 * Il n'existe donc pas de « modifier une règle » : le verbe serait un
 * mensonge, et la méthode qui l'implémenterait finirait par écraser l'histoire
 * que ce ticket existe pour conserver.
 */
export const creerRegleAcquisitionSchema = regleBaseSchema.superRefine((valeur, contexte) => {
  for (const probleme of incoherencesDeRegle(valeur)) contexte.addIssue(probleme);
});

export type CreerRegleAcquisitionInput = z.infer<typeof creerRegleAcquisitionSchema>;

export interface RegleAcquisitionFiche {
  id: string;
  typeCongeId: string;
  cible: CibleRegle;
  cibleId: string | null;
  mode: ModeAcquisition;
  valeurDemiJournees: number;
  bareme: PalierAnciennete[];
  version: number;
  dateEffet: string;
}

/** Ce que la cohérence d'une règle exige, vérifié sans base. */
export interface IncoherenceRegle {
  [cle: string]: unknown;
  code: 'custom';
  path: (string | number)[];
  message: string;
}

/**
 * Les incohérences d'une règle, nommées une fois.
 *
 * Reprises par le schéma **et** par le service, et répétées en base par des
 * contraintes `CHECK` : une règle incohérente déjà écrite rendrait le calcul
 * de solde indécidable, et l'écran n'est pas le seul chemin d'écriture.
 */
export function incoherencesDeRegle(valeur: {
  cible: CibleRegle;
  cibleId?: string | null | undefined;
  mode: ModeAcquisition;
  bareme: readonly PalierAnciennete[];
}): IncoherenceRegle[] {
  const problemes: IncoherenceRegle[] = [];
  const cibleId = valeur.cibleId ?? null;

  if (valeur.cible === 'TOUS' && cibleId !== null) {
    problemes.push({
      code: 'custom',
      path: ['cibleId'],
      message: 'une règle pour tous ne vise aucune entité',
    });
  }

  if (valeur.cible !== 'TOUS' && cibleId === null) {
    problemes.push({
      code: 'custom',
      path: ['cibleId'],
      message: 'une règle ciblée doit nommer son site, son département ou son grade',
    });
  }

  if (valeur.mode === 'ANCIENNETE') {
    if (valeur.bareme.length === 0) {
      problemes.push({
        code: 'custom',
        path: ['bareme'],
        message: 'une règle par ancienneté exige au moins un palier',
      });
    }

    // Le premier palier part de zéro : sans lui, un nouvel arrivant n'aurait
    // aucun droit du tout, ce qui ne se lit pas comme une politique mais
    // comme un oubli.
    if (valeur.bareme.length > 0 && valeur.bareme[0]?.ansMin !== 0) {
      problemes.push({
        code: 'custom',
        path: ['bareme', 0, 'ansMin'],
        message: 'le premier palier part de zéro année',
      });
    }

    for (let rang = 1; rang < valeur.bareme.length; rang += 1) {
      const precedent = valeur.bareme[rang - 1];
      const courant = valeur.bareme[rang];
      if (precedent !== undefined && courant !== undefined && courant.ansMin <= precedent.ansMin) {
        problemes.push({
          code: 'custom',
          path: ['bareme', rang, 'ansMin'],
          message: 'les paliers sont strictement croissants',
        });
      }
    }
  } else if (valeur.bareme.length > 0) {
    problemes.push({
      code: 'custom',
      path: ['bareme'],
      message: 'un barème ne se lit qu’en mode ancienneté',
    });
  }

  return problemes;
}

// ---------------------------------------------------------------------------
// Calendriers de jours fériés
// ---------------------------------------------------------------------------

export const creerCalendrierFeriesSchema = z.object({
  /** Absent : attribué par le serveur. */
  code: codeStructureSchema.optional(),
  nom: nomStructureSchema,
  pays: paysSchema,
});

export type CreerCalendrierFeriesInput = z.infer<typeof creerCalendrierFeriesSchema>;

export const modifierCalendrierFeriesSchema = creerCalendrierFeriesSchema
  .omit({ code: true })
  .partial();

export type ModifierCalendrierFeriesInput = z.infer<typeof modifierCalendrierFeriesSchema>;

export interface CalendrierFeriesFiche {
  id: string;
  code: string;
  nom: string;
  pays: string;
  statut: StructureStatut;
  jours: JourFerieFiche[];
}

export const jourFerieSchema = z.object({
  date: dateCivileSchema,
  libelle: z.string().trim().min(1).max(LIBELLE_JOUR_FERIE_MAX),
  /**
   * Jour **chômé**.
   *
   * Un jour férié travaillé existe — il est au calendrier pour être affiché,
   * pas pour être exclu du décompte. Un booléen plutôt qu'une absence de
   * ligne : retirer le jour effacerait aussi son libellé.
   */
  chome: z.boolean(),
});

export type JourFerieInput = z.infer<typeof jourFerieSchema>;

/**
 * Les jours d'un calendrier s'enregistrent **en entier**, jamais par delta.
 *
 * Même raison que le jeu de rôles d'un compte (`HRP-024`) : un delta oblige
 * l'appelant à connaître l'état qu'il n'a pas relu, et deux écrans ouverts
 * côte à côte finissent par additionner leurs oublis.
 */
export const definirJoursFeriesSchema = z.object({
  jours: z.array(jourFerieSchema).max(400),
});

export type DefinirJoursFeriesInput = z.infer<typeof definirJoursFeriesSchema>;

export interface JourFerieFiche {
  id: string;
  date: string;
  libelle: string;
  chome: boolean;
}

/** Codes de refus propres au domaine, pour que l'écran nomme la cause. */
export const REFUS_CONGES = {
  /** Créneau ou plafond horaire sur un type qui n'est pas une autorisation. */
  HEURES_SANS_AUTORISATION: 'conges-heures-sans-autorisation',
  /** Une autorisation ne retranche aucun solde de jours. */
  AUTORISATION_SANS_SOLDE: 'conges-autorisation-sans-solde',
  CRENEAU_REQUIS: 'conges-creneau-requis',
  /** Absent, ou pas un multiple du créneau. */
  PLAFOND_JOURNALIER_INVALIDE: 'conges-plafond-journalier-invalide',
  /** Un type de même libellé existe déjà, archivés compris. */
  LIBELLE_EN_DOUBLE: 'conges-libelle-en-double',
  /**
   * Une dérogation au préavis déclarée sur un type qui n'en exige aucun
   * (`HRP-061`). Elle ne lèverait rien, et un réglage sans effet est un
   * réglage que personne ne sait relire.
   */
  DEROGATION_SANS_PREAVIS: 'derogation-sans-preavis',
  /** Le code est déjà porté dans cette entreprise. */
  CODE_EN_DOUBLE: 'conges-code-en-double',
  /** Le type est cité par des demandes : il s'archive, il ne se supprime pas (`CA-4`). */
  TYPE_REFERENCE: 'conges-type-reference',
  /** Le calendrier est rattaché à des sites : il s'archive (`CA-3`). */
  CALENDRIER_REFERENCE: 'conges-calendrier-reference',
  /** Le code de calendrier cité par un site n'existe pas dans cette entreprise. */
  CALENDRIER_INCONNU: 'conges-calendrier-inconnu',
  /** Un plafond de report sans report autorisé ne veut rien dire. */
  PLAFOND_SANS_REPORT: 'conges-plafond-sans-report',
  /** Deux jours fériés au même jour dans le même calendrier. */
  JOUR_EN_DOUBLE: 'conges-jour-en-double',
  /** Une version antérieure ou égale existe déjà à cette date d'effet. */
  VERSION_EN_DOUBLE: 'conges-version-en-double',
} as const;

// ---------------------------------------------------------------------------
// Aperçu d'impact (HRP-057)
// ---------------------------------------------------------------------------

/** Filtre des règles d'un type. */
export const reglesQuerySchema = z.object({ typeCongeId: identifiantSchema });

export type ReglesQuery = z.infer<typeof reglesQuerySchema>;

/**
 * Importer un calendrier national dans un calendrier existant (`HRP-057`,
 * CA-3).
 *
 * `remplacer` dit ce qu'on fait des jours déjà saisis : les compléter, ou
 * repartir de la liste nationale. Le défaut **complète**, parce qu'écraser
 * une saisie manuelle — une fête lunaire ajoutée à la main, précisément celle
 * que le catalogue ne sait pas calculer — est irréversible.
 */
export const importerCalendrierNationalSchema = z.object({
  annee: z.int().min(2000).max(2100),
  remplacer: z.boolean().default(false),
});

export type ImporterCalendrierNationalInput = z.infer<typeof importerCalendrierNationalSchema>;

/** Une population visée, avec de quoi la nommer à l'écran. */
export interface CibleNommee {
  cible: CibleRegle;
  cibleId: string | null;
  /** Nom du site, du département ou du grade. Nul si la ligne a disparu. */
  libelle: string | null;
}

/**
 * Ce qu'une règle changerait, avant de l'enregistrer (`HRP-057`, CA-1).
 *
 * **Calculé à blanc, sans aucune écriture** : c'est un endpoint distinct de
 * l'enregistrement et non un drapeau `simulation`, pour la même raison que
 * l'import en masse (`HRP-047`) — un booléen qu'on inverse un jour laisse
 * passer une écriture qu'on croyait simulée.
 *
 * Les moyennes sont en **centièmes de demi-journée**, en entier : la règle du
 * projet interdit le flottant, et une moyenne est précisément l'endroit où il
 * s'invite. L'écran divise par cent pour l'affichage.
 */
export interface ApercuImpactRegle {
  /** Employés en poste que la règle viserait. */
  employesConcernes: number;
  /** Droit annuel moyen **aujourd'hui**, en centièmes de demi-journée. */
  droitMoyenAvantCentiemes: number;
  /** Droit annuel moyen **avec la règle proposée**. */
  droitMoyenApresCentiemes: number;
  /** Variation moyenne, signée. */
  variationMoyenneCentiemes: number;
  /** Employés dont le droit annuel changerait. */
  employesImpactes: number;
  /** Populations plus larges que la règle supplanterait (`CA-6`). */
  supplante: CibleNommee[];
  /** Populations plus spécifiques qui la supplanteraient (`CA-6`). */
  supplanteePar: CibleNommee[];
  /** Une version existe déjà à cette date d'effet pour cette population. */
  remplaceUneVersionDuMemeJour: boolean;
}

/** Ce que rend l'import d'un calendrier national (`HRP-057`, CA-3). */
export interface ImportCalendrierResultat {
  calendrier: CalendrierFeriesFiche;
  /** Jours réellement créés : l'import complète, il n'écrase pas deux fois. */
  joursAjoutes: number;
  /** Jours retirés, quand l'import remplace l'année. */
  joursRetires: number;
  /** Clés de traduction des fêtes que le catalogue ne calcule pas. */
  joursNonGeneres: string[];
}

import { z } from 'zod';

/**
 * Rétention des données par catégorie (`HRP-099`, `CFG-PRV-001`, `NFR-CMP-01`).
 *
 * Six décisions portent ce fichier.
 *
 * **Une catégorie déclare son traitement, elle ne le choisit pas à
 * l'exécution.** `CA-1` dit « anonymisées ou supprimées **selon la
 * catégorie** » : le traitement est donc une propriété du registre, et non un
 * paramètre que l'écran proposerait — laisser une entreprise choisir de
 * *supprimer* ses évaluations aurait fait disparaître les agrégats que `CA-3`
 * demande précisément de conserver.
 *
 * **Le journal d'audit est une catégorie comme les autres, et c'est tout
 * `CA-5`.** Sa durée se règle à part, sa porte de purge lui est propre
 * (`hrp.audit_purge`, `HRP-026`), et aucune autre catégorie ne la franchit :
 * purger les congés de 2019 ne retire pas du journal la trace de qui les a
 * validés. L'indépendance n'est donc pas une précaution, c'est la forme même
 * du registre — une durée par catégorie, jamais une durée globale dont on
 * dériverait les autres.
 *
 * **Le point de départ est déclaré par la catégorie, pas supposé.** « Cinq
 * ans » ne veut rien dire tout seul : cinq ans après le départ pour un
 * dossier employé, cinq ans après la clôture pour une campagne, cinq ans
 * après l'écriture pour une ligne de journal. `ANCRAGES` le nomme, et c'est
 * lui que la tâche traduit en `where`.
 *
 * **Les durées sont en mois entiers.** Un nombre de jours aurait obligé à
 * décider ce que vaut une année bissextile dans une durée légale ; les textes
 * disent « cinq ans », et cinq ans est soixante mois.
 *
 * **Zéro n'est pas « jamais ».** Une durée nulle supprimerait le jour même, ce
 * que personne ne veut écrire par accident : le minimum est d'un mois, et
 * l'absence de politique — une catégorie qu'aucune ligne ne règle — signifie
 * « on ne purge pas », parce qu'une entreprise qui n'a rien décidé ne doit
 * rien perdre.
 *
 * **Les valeurs par défaut sont celles de la documentation, et elles sont
 * indicatives** : le ticket est explicite, il fournit l'outillage et non la
 * conformité. Elles sont donc nommées `DUREES_INDICATIVES` et non
 * `DUREES_LEGALES` — un nom qui affirmerait la légalité d'un chiffre qu'aucun
 * juriste n'a relu serait la pire ligne de ce fichier.
 */

// ---------------------------------------------------------------------------
// Les catégories
// ---------------------------------------------------------------------------

/**
 * Catégories de rétention, closes et ordonnées comme l'écran les range.
 *
 * Liste déclarée et non dérivée d'un parcours des tables (`HRP-080`, même
 * règle) : une table ajoutée demain ne doit pas se mettre à se purger toute
 * seule parce qu'elle ressemble à une autre.
 */
export const CATEGORIES_RETENTION = [
  'dossier_employe',
  'documents',
  'conges',
  'evaluations',
  'journal_audit',
  'journaux_techniques',
] as const;

export type CategorieRetention = (typeof CATEGORIES_RETENTION)[number];

export const categorieRetentionSchema = z.enum(CATEGORIES_RETENTION);

/**
 * Ce qu'une échéance déclenche.
 *
 * `ANONYMISER` remplace les données identifiantes et **garde la ligne**, ses
 * clés et ses agrégats (`CA-3`) ; `SUPPRIMER` efface la ligne. Les deux sont
 * irréversibles, mais seule la seconde fait disparaître un fait.
 */
export const TRAITEMENTS_RETENTION = ['ANONYMISER', 'SUPPRIMER'] as const;

export type TraitementRetention = (typeof TRAITEMENTS_RETENTION)[number];

/**
 * À partir de quand la durée se compte, pour chaque catégorie.
 *
 * `DEPART` : la date de départ du dossier — rien ne s'y purge tant que la
 * personne est là, ce qui est aussi ce que `CA-7` dit de l'anonymisation.
 * `CLOTURE` : la fin de l'objet lui-même (une absence terminée, une campagne
 * close). `ECRITURE` : la date de création de la ligne, pour ce qui n'a pas
 * d'autre fin que son propre horodatage.
 */
export const ANCRAGES_RETENTION = ['DEPART', 'CLOTURE', 'ECRITURE'] as const;

export type AncrageRetention = (typeof ANCRAGES_RETENTION)[number];

/** Ce qu'une catégorie décide, et que l'entreprise ne règle pas. */
export interface DefinitionCategorie {
  code: CategorieRetention;
  traitement: TraitementRetention;
  ancrage: AncrageRetention;
  /** Durée proposée par la documentation produit, **à valider juridiquement**. */
  moisIndicatifs: number;
  /**
   * L'échéance ne suffit pas : le dossier doit aussi être parti.
   *
   * Une seule catégorie le demande, et pour une raison de calcul et non de
   * droit : le solde de congés est la **somme de tous** les mouvements depuis
   * toujours (`HRP-058`), si bien que retirer une absence de 2019 à une
   * personne encore là lui rendrait dix jours. L'échéance rend la ligne
   * purgeable, le départ la rend **sûre** — et c'est une condition déclarée
   * plutôt qu'un `where` écrit dans la tâche, pour qu'elle se lise ici, au
   * même endroit que le reste de la politique.
   */
  attendLeDepart: boolean;
}

/**
 * Le registre des catégories — **total**, un `Record` et non une liste de
 * paires : une catégorie déclarée mais non définie est une erreur de
 * compilation (`HRP-095`, même technique).
 */
export const CATEGORIES: Readonly<Record<CategorieRetention, DefinitionCategorie>> = {
  /*
   * Le dossier employé **s'anonymise** et ne se supprime pas. Le supprimer
   * aurait emporté par cascade ou par `Restrict` tout ce qui s'y adosse —
   * congés, évaluations, historique —, c'est-à-dire exactement les agrégats
   * que `CA-3` demande de conserver. C'est aussi pourquoi cette catégorie est
   * la seule dont le traitement s'écrit `anonymiserDossier` : les cinq autres
   * ne font que choisir des lignes.
   */
  dossier_employe: {
    code: 'dossier_employe',
    traitement: 'ANONYMISER',
    ancrage: 'DEPART',
    moisIndicatifs: 60,
    attendLeDepart: true,
  },
  /*
   * Un document **se supprime** : son contenu est la donnée personnelle, et
   * l'anonymiser n'aurait aucun sens — on ne remplace pas les identifiants
   * d'un contrat scanné. La ligne part avec le contenu chiffré qu'elle
   * désigne, sans quoi le stockage garderait le document que la base dit
   * supprimé.
   */
  documents: {
    code: 'documents',
    traitement: 'SUPPRIMER',
    ancrage: 'DEPART',
    moisIndicatifs: 60,
    attendLeDepart: true,
  },
  /*
   * Les congés et les évaluations **se suppriment** à leur échéance propre et
   * non à celle du dossier : c'est l'intérêt même de durées indépendantes.
   *
   * Mais une absence attend en plus le départ de son titulaire — voir
   * `attendLeDepart` : son solde se recalculerait sinon sous ses pieds. Une
   * évaluation, elle, ne se soustrait de rien ; elle part à l'échéance de sa
   * campagne, la personne fût-elle encore là.
   *
   * L'anonymisation du dossier, de son côté, laisse les deux en place — ce
   * sont deux chemins distincts, et `CA-3` tient au second.
   */
  conges: {
    code: 'conges',
    traitement: 'SUPPRIMER',
    ancrage: 'CLOTURE',
    moisIndicatifs: 60,
    attendLeDepart: true,
  },
  evaluations: {
    code: 'evaluations',
    traitement: 'SUPPRIMER',
    ancrage: 'CLOTURE',
    moisIndicatifs: 60,
    attendLeDepart: false,
  },
  /*
   * `CA-5` — le journal se purge **seul**, à sa durée propre, derrière la
   * porte `hrp.audit_purge` que `HRP-026` a réservée à cet usage. Aucune
   * autre catégorie ne l'ouvre.
   */
  journal_audit: {
    code: 'journal_audit',
    traitement: 'SUPPRIMER',
    ancrage: 'ECRITURE',
    moisIndicatifs: 60,
    attendLeDepart: false,
  },
  /*
   * Les journaux techniques — notifications remises, courriels envoyés,
   * historique de consultation des documents — sont le bruit d'exploitation
   * du produit, pas des actes de gestion : douze mois, à l'inverse des cinq
   * ans de ce qu'une contestation vient relire.
   */
  journaux_techniques: {
    code: 'journaux_techniques',
    traitement: 'SUPPRIMER',
    ancrage: 'ECRITURE',
    moisIndicatifs: 12,
    attendLeDepart: false,
  },
};

/** Durées indicatives, par catégorie. **À valider par un juriste.** */
export const DUREES_INDICATIVES: Readonly<Record<CategorieRetention, number>> = Object.freeze(
  Object.fromEntries(
    CATEGORIES_RETENTION.map((code) => [code, CATEGORIES[code].moisIndicatifs]),
  ) as Record<CategorieRetention, number>,
);

/** Bornes d'une durée réglable : un mois au moins, cinquante ans au plus. */
export const MOIS_MIN = 1;
export const MOIS_MAX = 600;

// ---------------------------------------------------------------------------
// La politique d'une entreprise
// ---------------------------------------------------------------------------

/** Une durée réglée par l'entreprise, ou son absence. */
export interface PolitiqueRetention {
  categorie: CategorieRetention;
  traitement: TraitementRetention;
  ancrage: AncrageRetention;
  attendLeDepart: boolean;
  /** `null` : rien n'est réglé, donc **rien ne se purge** (`CA-1`, a contrario). */
  mois: number | null;
  moisIndicatifs: number;
  /** Quand la durée a été réglée pour la dernière fois, s'il l'a été. */
  regleeLe: string | null;
}

/**
 * La politique complète : une ligne par catégorie, réglée ou non.
 *
 * Toutes les catégories y figurent, y compris celles que personne n'a
 * réglées — un écran qui n'afficherait que les durées posées laisserait
 * croire que les autres sont purgées, alors que c'est l'inverse.
 */
export interface PolitiqueComplete {
  categories: readonly PolitiqueRetention[];
}

export const majRetentionSchema = z
  .object({
    categorie: categorieRetentionSchema,
    /** `null` désactive la purge de cette catégorie, et c'est un geste explicite. */
    mois: z.int().min(MOIS_MIN).max(MOIS_MAX).nullable(),
  })
  .strict();

export type MajRetention = z.infer<typeof majRetentionSchema>;

/**
 * Date de coupure d'une catégorie : tout ce qui est **antérieur** y est échu.
 *
 * Calculée au serveur et en mois civils, comme l'ancienneté de `HRP-078` :
 * l'horloge d'un poste mal réglé ne décide de rien (`HRP-046`), et soustraire
 * un nombre de jours aurait fait dépendre « cinq ans » de la position des
 * années bissextiles.
 *
 * `null` quand la catégorie n'est pas réglée : il n'y a alors aucune coupure,
 * donc rien à purger. Rendre une date très ancienne aurait purgé « ce qui a
 * plus de cent ans », c'est-à-dire rien aujourd'hui et tout un jour.
 */
export function coupurePour(mois: number | null, maintenant: Date): Date | null {
  if (mois === null) return null;

  const coupure = new Date(
    Date.UTC(
      maintenant.getUTCFullYear(),
      maintenant.getUTCMonth() - mois,
      maintenant.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  return coupure;
}

// ---------------------------------------------------------------------------
// Le rapport d'un passage — CA-1
// ---------------------------------------------------------------------------

/** Ce qu'une catégorie a donné lors d'un passage. */
export interface LigneRapportRetention {
  categorie: CategorieRetention;
  traitement: TraitementRetention;
  /** `null` : catégorie non réglée, donc non parcourue. */
  coupure: string | null;
  lignes: number;
}

/**
 * Le rapport d'un passage (`CA-1`).
 *
 * **Dérivé, jamais stocké** (`HRP-038`, `HRP-088`, même arbitrage) : il décrit
 * ce que *ce* passage a fait, et c'est l'entrée d'audit qui le conserve. Une
 * table « rapports de rétention » aurait été un second registre à tenir à
 * côté de celui qu'un contrôle vient lire.
 */
export interface RapportRetention {
  execute: string;
  categories: readonly LigneRapportRetention[];
  /** Total, pour que « le passage a-t-il fait quelque chose ? » se lise d'un coup. */
  total: number;
}

export function totalDuRapport(lignes: readonly LigneRapportRetention[]): number {
  return lignes.reduce((somme, ligne) => somme + ligne.lignes, 0);
}

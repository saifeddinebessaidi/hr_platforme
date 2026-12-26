/**
 * Demande de poste : entrée et projections (HRP-106, `EXI-POS-01`).
 *
 * **Le budget n'est pas un champ qu'on vide, c'est une clé qu'on n'écrit
 * pas** (`CA-7`). `budget` est optionnel dans le type, et absent de la
 * réponse quand la permission manque — `HRP-040` l'avait posé pour les
 * coordonnées, et la raison est la même : un `null` renvoyé tel quel par un
 * formulaire effacerait une fourchette que son auteur n'a jamais vue.
 * `budgetLisible` dit laquelle des deux situations on regarde.
 *
 * **Les schémas sont `.strict()`** : un sélecteur inconnu est **refusé**, pas
 * ignoré (`HRP-072`, `HRP-081`) — le client qui l'envoie croit qu'il sert.
 */

import { z } from 'zod';
import { dateCivileSchema } from '../employes/employe.schema';
import { paginationQuerySchema } from '../api/pagination';
import { idStructureSchema } from '../organisation/structure.schema';
import { EXIGENCES_COMPETENCE } from '../competences/referentiel';
import {
  MOTIFS_DEMANDE_POSTE,
  MOTIF_REFUS_POSTE_MIN,
  STATUTS_DEMANDE_POSTE,
  TYPES_CONTRAT,
  type GesteDemandePoste,
  type StatutDemandePoste,
} from './demande';

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Un montant, en **chaîne décimale** et jamais en nombre.
 *
 * C'est de l'argent : un flottant n'entre nulle part dans le produit
 * (ADR 0001, `HRP-083`), et `JSON.parse` en ferait un dès la désérialisation
 * si le contrat portait un `number`.
 */
const montantSchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}(?:[.,]\d{1,2})?$/);

const exigenceSchema = z
  .object({
    competenceId: idStructureSchema,
    exigence: z.enum(EXIGENCES_COMPETENCE),
    /** Niveau minimal attendu, sur l'échelle de l'entreprise (`HRP-105`). */
    niveauMin: z.number().int().min(1).max(10),
  })
  .strict();

const corpsDemandeSchema = z
  .object({
    intitule: z.string().trim().min(2).max(160),
    departementId: idStructureSchema,
    managerRecruteurId: idStructureSchema,
    typeContrat: z.enum(TYPES_CONTRAT),
    motif: z.enum(MOTIFS_DEMANDE_POSTE),
    /** Jour civil, pas un instant (`HRP-059`). */
    dateSouhaitee: dateCivileSchema.nullish(),
    experienceMinAnnees: z.number().int().min(0).max(50).nullish(),
    /**
     * Les missions, copiées d'un modèle puis ajustées (`HRP-109`, `CA-1`).
     *
     * Un **bloc rédactionnel** et non une liste structurée : « une fiche de
     * poste est un point de départ rédactionnel, pas une grille de calcul »
     * (`HRP-109`), et une liste aurait demandé un ordre et une clé pour une
     * donnée que personne ne requête.
     */
    missions: z.string().trim().max(4000).nullish(),
    /**
     * Le modèle dont cette demande est née (`HRP-109`, `CA-1`).
     *
     * **Une provenance, jamais un lien vivant.** Le serveur copie le contenu
     * du modèle à la création et inscrit sa version ; modifier le modèle
     * ensuite ne touche à rien. La colonne répond à « avec quelle fiche ce
     * poste a-t-il été ouvert ? » dix-huit mois plus tard, et c'est tout ce
     * qu'elle fait.
     *
     * À la **modification**, il n'est plus accepté : changer de modèle sur un
     * brouillon existant écraserait ce qu'on vient d'ajuster, et la
     * provenance d'une demande ne se réécrit pas après coup.
     */
    modeleId: idStructureSchema.nullish(),
    budgetMin: montantSchema.nullish(),
    budgetMax: montantSchema.nullish(),
    competences: z.array(exigenceSchema).max(30).default([]),
  })
  .strict();

export const creerDemandePosteSchema = corpsDemandeSchema;
export type CreerDemandePosteInput = z.infer<typeof creerDemandePosteSchema>;

/**
 * La modification réécrit la demande **entière**, jamais un delta.
 *
 * Même engagement qu'`HRP-024` et `HRP-098` : un jeu partiel aurait fait de
 * l'absence d'une compétence une ambiguïté — « retirée » ou « pas touchée » —
 * et c'est la lecture indulgente qu'on aurait retenue.
 */
export const modifierDemandePosteSchema = corpsDemandeSchema.omit({ modeleId: true });
export type ModifierDemandePosteInput = z.infer<typeof modifierDemandePosteSchema>;

/** Le motif d'un refus d'étape (`CA-3`). */
export const refuserEtapePosteSchema = z
  .object({ motif: z.string().trim().min(MOTIF_REFUS_POSTE_MIN).max(1000) })
  .strict();

export type RefuserEtapePosteInput = z.infer<typeof refuserEtapePosteSchema>;

/** Une approbation d'étape ne porte qu'un commentaire, facultatif. */
export const approuverEtapePosteSchema = z
  .object({ commentaire: z.string().trim().min(1).max(1000).nullish() })
  .strict();

export type ApprouverEtapePosteInput = z.infer<typeof approuverEtapePosteSchema>;

/** La clôture dit pourquoi : « pourvue » et « abandonnée » ne se relisent pas pareil. */
export const cloreDemandePosteSchema = z
  .object({ motif: z.string().trim().min(MOTIF_REFUS_POSTE_MIN).max(1000) })
  .strict();

export type CloreDemandePosteInput = z.infer<typeof cloreDemandePosteSchema>;

/**
 * L'aperçu de faisabilité interne (`HRP-107`, `CA-3`).
 *
 * **Les exigences seules, et rien d'autre** : ni département, ni site, ni
 * grade. Un sélecteur de population aurait fait de ce compteur une **sonde**
 * — « combien de gens du département X savent faire Y ? », resserrée jusqu'à
 * en désigner un —, alors qu'un compte global sur les seules compétences ne
 * se resserre pas. C'est la confidentialité posée comme une **forme**
 * (`HRP-072`, `HRP-090`) plutôt que comme un seuil à recalculer.
 *
 * Il ne porte **pas** d'identifiant de demande : l'aperçu se calcule sur la
 * saisie en cours, avant tout enregistrement, et l'attacher à un brouillon
 * aurait obligé à l'enregistrer pour savoir s'il vaut la peine de l'écrire.
 */
export const previsualiserCandidatsSchema = z
  .object({ competences: z.array(exigenceSchema).max(30) })
  .strict();
export type PrevisualiserCandidatsInput = z.infer<typeof previsualiserCandidatsSchema>;

/**
 * Le résultat de l'aperçu — **un compte, jamais une liste** (`CA-3`).
 *
 * Le ticket le dit : « sans nommer les personnes à ce stade ». Ce n'est pas
 * une consigne de relecture mais la forme du type : il n'existe aucun champ
 * où un dossier pourrait entrer (`HRP-090`, `HRP-091`, même technique), et la
 * liste nominative est le sujet de `HRP-111`, derrière sa propre permission.
 */
export interface ApercuCandidatsInterne {
  /** Dossiers franchissant le seuil, ou `null` si le poste n'exige rien. */
  candidatsCount: number | null;
  /** Effectif regardé — ce qui rend le compte lisible plutôt que brut. */
  effectifConsidere: number;
  /** Le seuil appliqué, en centièmes de pour cent : 7000 pour 70 %. */
  seuilCentiemes: number;
  /**
   * Les compétences requises retenues pour ce calcul.
   *
   * Rendu parce que le seuil ne porte **que** sur elles (`HRP-110` leur donne
   * 50 % quand les souhaitées en valent 20) : un compte dont on ignore la
   * base se compare à tort à un autre (`HRP-084`, `HRP-094` — ce qui nuance
   * un chiffre voyage avec lui).
   */
  requisesCount: number;
}

/**
 * Filtres de la liste (`HRP-108`, `CA-2`). `.strict()` : rien d'autre ne
 * sélectionne la population.
 *
 * **La période porte sur la création** et non sur le statut courant : « les
 * postes ouverts ce trimestre » se lit en combinant la période et le filtre
 * de statut, là où une période posée sur le jalon de l'état aurait changé de
 * colonne selon le statut filtré — deux lignes du même tableau n'auraient
 * alors pas été datées de la même façon. Les **bornes sont incluses**, dit
 * par un littéral plutôt que par un commentaire (`HRP-095`).
 */
export const listerDemandesPosteSchema = paginationQuerySchema.extend({
  statut: z.enum(STATUTS_DEMANDE_POSTE).optional(),
  departementId: idStructureSchema.optional(),
  managerRecruteurId: idStructureSchema.optional(),
  creeeDu: dateCivileSchema.optional(),
  creeeAu: dateCivileSchema.optional(),
});

export type ListerDemandesPosteInput = z.infer<typeof listerDemandesPosteSchema>;

/** Les bornes de la période, dites et non devinées (`HRP-095`). */
export const BORNES_PERIODE_POSTES = 'INCLUSES' as const;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/** Une exigence de compétence, telle que l'écran la reçoit. */
export interface ExigencePosteFiche {
  competenceId: string;
  libelle: string;
  exigence: (typeof EXIGENCES_COMPETENCE)[number];
  niveauMin: number;
}

/**
 * Une décision portée sur une étape du circuit (`CA-6`).
 *
 * **Une table et non une lecture du journal d'audit** : l'historique du
 * circuit se montre au manager qui a déposé la demande, et il ne détient pas
 * `securite.journal.consulter` — le lui ouvrir pour cela aurait été ouvrir
 * tout le journal, en projeter une vue en aurait fait un second registre. Et
 * le journal est **purgeable par catégorie** (`HRP-099`) : un historique qui
 * n'y vivrait que disparaîtrait à l'échéance, sous une demande encore là.
 */
export interface DecisionPosteFiche {
  position: number;
  decision: 'APPROUVEE' | 'REFUSEE';
  /** Nom de la personne qui a tranché, ou `null` si son dossier a disparu. */
  decideParNom: string | null;
  decideLe: string;
  /** Obligatoire au refus, facultatif à l'approbation (`CA-3`). */
  motif: string | null;
}

/** L'étape attendue, telle que l'écran la reçoit. */
export interface EtapeAttenduePoste {
  position: number;
  /** Qui est attendu : une personne nommée, ou une population. */
  libelle: string;
  echeanceLe: string | null;
}

/** Une demande de poste, telle que l'écran la reçoit. */
export interface DemandePosteFiche {
  id: string;
  intitule: string;
  departement: { id: string; libelle: string };
  managerRecruteur: { id: string; nom: string };
  typeContrat: (typeof TYPES_CONTRAT)[number];
  motif: (typeof MOTIFS_DEMANDE_POSTE)[number];
  dateSouhaitee: string | null;
  experienceMinAnnees: number | null;
  missions: string | null;
  /**
   * D'où vient cette demande (`HRP-109`, `CA-1`), ou `null`.
   *
   * L'intitulé est **celui du modèle au moment de la copie** et non celui
   * qu'il porte aujourd'hui : c'est une provenance, et la relire par une
   * jointure vivante ferait dire à l'écran qu'un poste de 2026 est né d'une
   * fiche renommée en 2028.
   */
  provenance: { modeleId: string; version: number } | null;
  statut: StatutDemandePoste;
  /**
   * La **fourchette, ou rien** (`CA-7`).
   *
   * Clé absente et non valeurs nulles : la différence est ce qui permet à un
   * formulaire de renvoyer la fiche sans effacer ce qu'il n'a pas vu.
   */
  budget?: { min: string | null; max: string | null; devise: string };
  /** Dit laquelle des deux situations on regarde, sans la deviner. */
  budgetLisible: boolean;
  competences: readonly ExigencePosteFiche[];
  /** Version du circuit figée à la soumission, ou `null` en brouillon. */
  circuit: { id: string; version: number } | null;
  etapeAttendue: EtapeAttenduePoste | null;
  historique: readonly DecisionPosteFiche[];
  /** Les gestes offerts **ici et maintenant**, calculés par le serveur. */
  actions: readonly GesteDemandePoste[];
  creeLe: string;
  majLe: string;
}

/** Une demande, telle que la liste la reçoit. */
export type DemandePosteLigne = Pick<
  DemandePosteFiche,
  'id' | 'intitule' | 'statut' | 'typeContrat' | 'dateSouhaitee' | 'creeLe'
> & {
  departement: { id: string; libelle: string };
  managerRecruteur: { id: string; nom: string };
};

/**
 * La même ligne, **avec ce que le pilotage y ajoute** (`HRP-108`).
 *
 * Un type qui **étend** la ligne plutôt qu'un second endpoint servant une
 * seconde projection : « une demande de poste en liste » n'a pas deux formes
 * selon qui regarde, et deux endpoints auraient fini par ne plus filtrer la
 * même population (`HRP-097`, `HRP-106`, même engagement). Ce qui diffère
 * d'un lecteur à l'autre est la **portée** et le **budget**, tous deux posés
 * au serveur — pas la liste des colonnes.
 */
/**
 * Ce qu'il faut de la structure pour rédiger ou filtrer une demande : des
 * noms, rien d'autre. L'écran de configuration garde sa propre permission.
 */
export interface ReferentielDemandePoste {
  departements: readonly { id: string; nom: string }[];
  roles: readonly { nom: string; departementId: string }[];
}

export interface PostePilotageLigne extends DemandePosteLigne {
  /** Depuis quand elle est dans son état courant (`CA-1`). */
  entreDansLEtatLe: string;
  /** Jours pleins écoulés depuis, **calculés au serveur** (`HRP-046`). */
  ancienneteDansLEtatJours: number;
  /** `CA-3` — validée, jamais ouverte, et le seuil est atteint. */
  sansOuvertureSignalee: boolean;
  /**
   * Le délai de recrutement d'un poste pourvu, en **centièmes de jour
   * entiers** (`CA-5`, `HRP-092`), ou `null`.
   *
   * **Rien de pourvu n'est pas zéro** (`HRP-083`, `HRP-092`, `HRP-109`) :
   * zéro ferait du poste que personne n'a pourvu le plus rapide du tableau.
   */
  delaiRecrutementCentiemesDeJour: number | null;
  /** `CA-1` — compté, jamais stocké (`HRP-075`, `HRP-109`). */
  candidaturesInternesCount: number;
  /** `CA-6` — la clé est absente sans le droit, pas vide (`HRP-040`). */
  budget?: { min: string | null; max: string | null; devise: string };
  budgetLisible: boolean;
}

/*
 * `ouvrirExterneSchema` a vécu ici le temps de `HRP-113`. `HRP-114` l'a
 * **fondu dans `enregistrerPublicationSchema`** : ouvrir en externe et
 * déclarer où le poste est publié sont le même geste (`RG-POS-03`), et deux
 * corps pour un geste auraient laissé passer l'ouverture sans l'offre.
 */

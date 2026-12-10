/**
 * Modèle d'évaluation, critères et échelle (HRP-075, `EXI-PER-01`,
 * `RG-EVA-03`, `RG-EVA-05`).
 *
 * Le versionnement est ici une **exigence métier**, pas une commodité
 * technique : une évaluation faite en mars avec une grille à quatre critères
 * pondérés 40/25/20/15 doit rester lisible et recalculable dix-huit mois
 * plus tard, alors que l'entreprise en est à sa troisième grille. C'est ce
 * qui dicte presque tout ce fichier.
 *
 * Quatre décisions le portent.
 *
 * **L'immuabilité est conditionnelle, à la différence de `HRP-056` et
 * `HRP-067`.** Une règle d'acquisition ou un circuit de validation ne se
 * modifient jamais — ici, un modèle **en brouillon se modifie librement**
 * (`CA-4`), et c'est seulement l'usage qui le fige (`CA-1`). La raison est
 * qu'une grille se construit à plusieurs mains avant d'être publiée ;
 * exiger une version à chaque virgule corrigée aurait rendu l'écran de
 * `HRP-077` inutilisable, et aurait surtout noyé les vraies versions — celles
 * qui marquent un changement de politique — dans le bruit des brouillons.
 *
 * **Ce qui fige n'est pas la publication, c'est l'usage.** Un modèle publié
 * que personne n'a encore utilisé reste modifiable : rien ne s'y rattache
 * qu'on puisse rendre illisible. La frontière est « une campagne lancée s'en
 * sert », parce que c'est exactement le moment où une évaluation peut
 * exister.
 *
 * **Les pondérations sont des entiers, en centièmes de pour cent.** Le
 * flottant est interdit partout dans ce produit, et une somme de
 * pondérations est l'endroit où il s'invite : `33.33 + 33.33 + 33.34` ne
 * vaut pas 100 en virgule flottante. En centièmes, 100 % s'écrit `10000` et
 * la somme est une égalité d'entiers — `RG-EVA-03` tient par construction au
 * lieu d'être approchée.
 *
 * **Les notes vivent en demi-points entiers**, comme les congés vivent en
 * demi-journées. Une échelle de 1 à 5 par demi-points va donc de `2` à `10`,
 * et `CA-3` — refuser 3,7 — n'est pas une validation qu'on ajoute : c'est
 * une valeur qui n'existe pas dans le vocabulaire. Le pas est une
 * **énumération** (`ENTIER`, `DEMI_POINT`) et non un nombre : un pas de 0,3
 * n'a aucun sens pour une grille d'évaluation, et l'accepter en base aurait
 * obligé chaque lecteur à se demander quoi en faire.
 */

import { z } from 'zod';
import { nomStructureSchema } from '../organisation/structure.schema';
import type { CampagneBloquante } from './campagne.schema';

// ---------------------------------------------------------------------------
// Statuts
// ---------------------------------------------------------------------------

/**
 * Cycle de vie d'un modèle. Miroir de l'énumération PostgreSQL.
 *
 * `ARCHIVE` **ne supprime pas** : les campagnes passées continuent de s'y
 * rattacher, comme un département archivé reste cité par les dossiers qui le
 * portent (`HRP-033`).
 */
export const STATUTS_MODELE = ['BROUILLON', 'PUBLIE', 'ARCHIVE'] as const;

export type StatutModele = (typeof STATUTS_MODELE)[number];

export const statutModeleSchema = z.enum(STATUTS_MODELE);

/** Pas de l'échelle. Une énumération, jamais un nombre — voir l'en-tête. */
export const PAS_ECHELLE = ['ENTIER', 'DEMI_POINT'] as const;

export type PasEchelle = (typeof PAS_ECHELLE)[number];

export const pasEchelleSchema = z.enum(PAS_ECHELLE);

// ---------------------------------------------------------------------------
// Pondérations — RG-EVA-03
// ---------------------------------------------------------------------------

/** 100 %, en centièmes de pour cent. La somme attendue d'un modèle. */
export const PONDERATION_TOTALE = 10_000;

/** Bornes d'une pondération : au moins 0,01 %, au plus 100 %. */
export const PONDERATION_MIN = 1;
export const PONDERATION_MAX = PONDERATION_TOTALE;

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/** Codes portés par `details[].rule`, pour que l'écran dise *pourquoi*. */
export const REFUS_MODELE = {
  /** Le modèle sert une campagne lancée : il ne se modifie plus (`CA-1`). */
  MODELE_UTILISE: 'modele-utilise',
  /** Le modèle est archivé : ni modification, ni nouvelle campagne. */
  MODELE_ARCHIVE: 'modele-archive',
  /** La somme des pondérations ne fait pas exactement 100 % (`RG-EVA-03`). */
  PONDERATIONS_HORS_CENT: 'ponderations-hors-cent',
  /** Un modèle sans critère ne mesure rien. */
  AUCUN_CRITERE: 'modele-sans-critere',
  /** L'échelle est vide ou inversée. */
  ECHELLE_INVALIDE: 'echelle-invalide',
  /** La note n'appartient pas à l'échelle configurée (`RG-EVA-05`, `CA-3`). */
  NOTE_HORS_ECHELLE: 'note-hors-echelle',
} as const;

// ---------------------------------------------------------------------------
// Échelle — RG-EVA-05
// ---------------------------------------------------------------------------

/**
 * Nombre de paliers admis : de deux (binaire) à vingt et un (1 à 11 par
 * demis). Nommés `ECHELON_*` et non `PALIER_*` : un palier d'ancienneté
 * existe déjà dans les congés, et deux constantes homonymes dans le même
 * espace d'exportation finissent par être importées l'une pour l'autre.
 */
export const ECHELONS_MIN = 2;
export const ECHELONS_MAX = 21;

/**
 * Une échelle de notation.
 *
 * `minimum` et `maximum` sont des **points entiers** — « de 1 à 5 » —, et le
 * pas dit si les demi-points sont admis. Les stocker en demi-points aurait
 * rendu la lecture de la table ésotérique pour un gain nul : c'est la
 * *note*, pas l'échelle, qu'on manipule en arithmétique.
 */
export const echelleSchema = z
  .object({
    minimum: z.int().min(0).max(100),
    maximum: z.int().min(1).max(100),
    pas: pasEchelleSchema,
    /**
     * Libellés par palier — « Insuffisant », « Dépasse les attentes »…
     *
     * Facultatifs et **indexés par la valeur en demi-points**, pour qu'un
     * libellé posé sur 3,5 ne se perde pas le jour où l'on relit la grille.
     * Une échelle sans libellé reste lisible : les chiffres parlent.
     */
    libelles: z.record(z.string(), z.string().trim().min(1).max(80)).optional(),
  })
  .superRefine((echelle, ctx) => {
    if (echelle.maximum <= echelle.minimum) {
      ctx.addIssue({
        code: 'custom',
        path: ['maximum'],
        params: { rule: REFUS_MODELE.ECHELLE_INVALIDE },
        message: REFUS_MODELE.ECHELLE_INVALIDE,
      });
      return;
    }

    const echelons = valeursDeLEchelle(echelle).length;
    if (echelons < ECHELONS_MIN || echelons > ECHELONS_MAX) {
      ctx.addIssue({
        code: 'custom',
        path: ['maximum'],
        params: { rule: REFUS_MODELE.ECHELLE_INVALIDE, echelons },
        message: REFUS_MODELE.ECHELLE_INVALIDE,
      });
    }
  });

export type Echelle = z.infer<typeof echelleSchema>;

/** L'échelle, telle que la base la porte et telle que les fonctions la lisent. */
export interface EchelleLue {
  minimum: number;
  maximum: number;
  pas: PasEchelle;
  libelles?: Record<string, string> | undefined;
}

/**
 * Les valeurs admises par une échelle, **en demi-points entiers**.
 *
 * C'est la seule définition de « quelles notes existent », et elle est
 * partagée par la validation (`HRP-076`), la saisie (`HRP-082`) et le calcul
 * (`HRP-083`) : trois listes écrites séparément auraient divergé sur le
 * dernier palier, au premier changement de pas.
 */
export function valeursDeLEchelle(echelle: EchelleLue): number[] {
  if (echelle.maximum <= echelle.minimum) return [];

  const incrementDemiPoints = echelle.pas === 'DEMI_POINT' ? 1 : 2;
  const valeurs: number[] = [];
  for (
    let valeur = echelle.minimum * 2;
    valeur <= echelle.maximum * 2;
    valeur += incrementDemiPoints
  ) {
    valeurs.push(valeur);
  }
  return valeurs;
}

/**
 * Traduit une note décimale en demi-points entiers, ou `null` (`CA-3`).
 *
 * `null` pour 3,7 : la valeur ne s'exprime pas dans le vocabulaire, et il n'y
 * a donc rien à comparer à l'échelle. Rendre `7.4` puis l'arrondir aurait
 * enregistré 3,5 à la place de ce que l'évaluateur a saisi — un chiffre que
 * personne n'a écrit, dans un document qu'on relit deux ans plus tard.
 */
export function demiPointsDepuis(note: number): number | null {
  if (!Number.isFinite(note)) return null;
  const demiPoints = note * 2;
  return Number.isInteger(demiPoints) ? demiPoints : null;
}

/** La note, en points, telle qu'elle s'affiche. */
export function pointsDepuis(demiPoints: number): number {
  return demiPoints / 2;
}

/** La note appartient-elle à l'échelle (`RG-EVA-05`, `CA-3`) ? */
export function noteValide(echelle: EchelleLue, demiPoints: number): boolean {
  return valeursDeLEchelle(echelle).includes(demiPoints);
}

// ---------------------------------------------------------------------------
// Critères — CA-5
// ---------------------------------------------------------------------------

export const LIBELLE_CRITERE_MAX = 160;
export const CONSIGNE_CRITERE_MAX = 1_000;
export const CRITERES_MAX = 20;

export const critereSchema = z.object({
  libelle: z.string().trim().min(1).max(LIBELLE_CRITERE_MAX),
  /**
   * Consigne d'évaluation, **facultative** (`CA-5`).
   *
   * C'est ce qui fait la différence entre deux managers notant « Autonomie »
   * — l'un sur la capacité à décider, l'autre sur le fait de ne pas poser de
   * questions. Facultative parce qu'une grille se crée souvent sans, et que
   * l'exiger ferait écrire n'importe quoi.
   */
  consigne: z.string().trim().max(CONSIGNE_CRITERE_MAX).nullish(),
  /** Pondération en **centièmes de pour cent** : 40 % s'écrit `4000`. */
  ponderation: z.int().min(PONDERATION_MIN).max(PONDERATION_MAX),
  /** Rang d'affichage et de saisie. */
  ordre: z.int().min(0).max(CRITERES_MAX),
  /**
   * `RG-EVA-04` : tous les critères sont obligatoires **par défaut**.
   */
  obligatoire: z.boolean().default(true),
  /**
   * `HRP-084` — ce critère peut-il être écarté comme **sans objet** ?
   *
   * **Faux par défaut, et c'est le garde-fou** : « encadrement d'équipe » n'a
   * pas de sens pour un contributeur individuel, mais « qualité du travail »
   * en a pour tout le monde. Ouvrir l'exclusion partout reviendrait à laisser
   * chaque manager composer sa propre grille, et deux évaluations ne se
   * compareraient plus.
   *
   * **Facultatif plutôt que `.default(false)`** : la valeur absente est alors
   * celle de la colonne, et non une seconde déclaration du même défaut — deux
   * endroits où le changer, dont un qu'on oublierait.
   */
  exclusionAutorisee: z.boolean().optional(),
});

export type CritereInput = z.infer<typeof critereSchema>;

export interface CritereFiche {
  id: string;
  libelle: string;
  consigne: string | null;
  ponderation: number;
  ordre: number;
  obligatoire: boolean;
  /** `HRP-084` — le critère peut être écarté comme sans objet. */
  exclusionAutorisee: boolean;
}

/**
 * La somme des pondérations vaut-elle exactement 100 % (`RG-EVA-03`) ?
 *
 * Une **égalité d'entiers**, et c'est tout l'intérêt des centièmes : en
 * virgule flottante, `33.33 + 33.33 + 33.34` ne vaut pas 100, et la règle
 * aurait réclamé une tolérance — c'est-à-dire une grille dont les poids ne
 * font pas tout à fait cent.
 */
export function ponderationsCompletes(criteres: readonly { ponderation: number }[]): boolean {
  return sommeDesPonderations(criteres) === PONDERATION_TOTALE;
}

export function sommeDesPonderations(criteres: readonly { ponderation: number }[]): number {
  return criteres.reduce((total, critere) => total + critere.ponderation, 0);
}

/**
 * Où en est la grille (HRP-076, `CA-1`, `CA-2`).
 *
 * **Une seule fonction pour l'indicateur et pour le refus.** L'écran affiche
 * le total courant et l'écart restant pendant qu'on construit la grille ; la
 * publication refuse sur le même calcul. Deux calculs séparés auraient fini
 * par se contredire — l'indicateur annonçant « il reste 0 » devant un bouton
 * qui refuse, ce qui est exactement le moment où l'utilisateur appelle les
 * RH.
 *
 * `ecart` est **signé** : négatif, il manque ; positif, on a dépassé. Un
 * écart absolu aurait obligé l'écran à recalculer le sens pour le dire.
 */
export interface EtatPonderations {
  /** Somme, en centièmes de pour cent. */
  total: number;
  /** `total − 10 000`. Négatif : il manque. Positif : on dépasse. */
  ecart: number;
  /** Nombre de critères, pour distinguer « vide » de « incomplet » (`CA-5`). */
  criteres: number;
  /** La grille est publiable en l'état. */
  complet: boolean;
}

export function etatPonderations(criteres: readonly { ponderation: number }[]): EtatPonderations {
  const total = sommeDesPonderations(criteres);
  return {
    total,
    ecart: total - PONDERATION_TOTALE,
    criteres: criteres.length,
    complet: criteres.length > 0 && total === PONDERATION_TOTALE,
  };
}

// ---------------------------------------------------------------------------
// Le modèle
// ---------------------------------------------------------------------------

export const DESCRIPTION_MODELE_MAX = 1_000;

const champsModele = {
  nom: nomStructureSchema,
  description: z.string().trim().max(DESCRIPTION_MODELE_MAX).nullish(),
  echelle: echelleSchema,
  /**
   * Les critères. **Une liste vide est acceptée en brouillon** (`CA-2`,
   * `CA-5`) : une grille commence vide, et c'est la publication qui exige
   * qu'elle mesure quelque chose.
   */
  criteres: z.array(critereSchema).max(CRITERES_MAX),
};

/**
 * Création d'un modèle.
 *
 * Il naît **en brouillon** : le statut n'est pas dans le corps, parce qu'en
 * sortir est un geste tracé (`publier`) et non un état qu'on choisit — même
 * raisonnement que le dossier employé (`HRP-036`).
 *
 * **La somme des pondérations n'est pas exigée ici** (HRP-076, `CA-2`) : une
 * grille se construit critère par critère, et refuser l'enregistrement tant
 * qu'elle ne fait pas cent obligerait à la saisir d'un trait ou à inventer
 * des poids provisoires qu'on oublierait de corriger. Le total est **affiché
 * en direct** pendant la construction, et c'est la **publication** qui
 * refuse (`CA-1`).
 *
 * Chaque pondération reste bornée à l'unité près (`CA-6`) : zéro ou négatif
 * ne décrit aucune grille, même en cours d'écriture.
 */
export const creerModeleSchema = z.object(champsModele);

export type CreerModeleInput = z.infer<typeof creerModeleSchema>;

/**
 * Modification d'un brouillon (`CA-4` de `HRP-075`, `CA-2` d'ici).
 *
 * Les critères s'envoient **en entier**, jamais par delta : la somme se juge
 * sur la liste complète, et un delta obligerait à la recomposer pour
 * l'évaluer — c'est-à-dire à l'envoyer. Même raisonnement que le jeu de
 * rôles de `HRP-024`.
 *
 * Pas de somme exigée ici non plus : c'est la publication qui tranche.
 */
export const modifierModeleSchema = z.object(champsModele).partial();

export type ModifierModeleInput = z.infer<typeof modifierModeleSchema>;

/** Identifiant d'un modèle, tel que les URL le portent. */
export const idModeleSchema = z.uuid();

/** Filtre de liste : les archivés sont masqués par défaut (`HRP-033`). */
export const modeleQuerySchema = z.object({
  inclureArchives: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform((valeur) => valeur === true || valeur === 'true')
    .optional(),
});

export type ModeleQuery = z.infer<typeof modeleQuerySchema>;

/**
 * Duplication (`CA-6` de `HRP-075`, `CA-7` de `HRP-077`).
 *
 * Le nom est **exigé** et non dérivé : « Entretien annuel (copie) » se
 * retrouve en production six mois plus tard, et personne ne sait plus
 * laquelle des deux fait foi.
 */
export const dupliquerModeleSchema = z.object({
  nom: nomStructureSchema,
});

export type DupliquerModeleInput = z.infer<typeof dupliquerModeleSchema>;

/** Un modèle, tel que l'API le rend. */
export interface ModeleFiche {
  id: string;
  nom: string;
  description: string | null;
  statut: StatutModele;
  /** Rang de la version, à partir de 1. */
  version: number;
  /** Version précédente, `null` pour la première. */
  parentId: string | null;
  echelle: EchelleLue;
  criteres: readonly CritereFiche[];
  /**
   * Une campagne lancée s'en sert-elle (`CA-1`) ?
   *
   * **Dérivé, jamais stocké** — comme l'organigramme et le retard d'une
   * demande : un drapeau « utilisé » poserait la question de qui le lève, et
   * se périmerait au premier lancement de campagne.
   */
  utilise: boolean;
  /**
   * Les campagnes qui le verrouillent, nommées (`HRP-080`, `CA-2`).
   *
   * Portée par la fiche et non seulement par le refus : l'écran annonce la
   * lecture seule **avant** qu'on saisisse, et « une campagne lancée » sans
   * son nom laisse chercher laquelle parmi douze. `utilise` en est la forme
   * courte — deux noms pour un même fait, mais l'un se teste et l'autre se
   * lit ; ils sont calculés ensemble, jamais séparément.
   */
  campagnesBloquantes: readonly CampagneBloquante[];
  creeLe: string;
}

// ---------------------------------------------------------------------------
// Immuabilité — CA-1, CA-4
// ---------------------------------------------------------------------------

/** Ce qu'il faut savoir d'un modèle pour décider s'il se modifie encore. */
export interface EtatModele {
  statut: StatutModele;
  /** Une campagne lancée s'en sert. */
  utilise: boolean;
}

/**
 * Le modèle se modifie-t-il encore, et sinon pourquoi (`CA-1`, `CA-4`) ?
 *
 * Fonction pure, et **le refus nomme sa raison** plutôt que de rendre un
 * booléen : « ce modèle sert une campagne lancée, créez-en une nouvelle
 * version » et « ce modèle est archivé » n'appellent pas le même geste, et
 * un écran qui ne pourrait pas les distinguer proposerait le mauvais bouton.
 *
 * L'ordre compte : l'archivage est regardé **avant** l'usage, parce qu'un
 * modèle archivé et utilisé est d'abord archivé — proposer d'en versionner
 * un qu'on a retiré du service serait une invitation à revenir en arrière.
 */
export function modeleModifiable(etat: EtatModele): { autorise: boolean; refus: string | null } {
  if (etat.statut === 'ARCHIVE') return { autorise: false, refus: REFUS_MODELE.MODELE_ARCHIVE };
  if (etat.utilise) return { autorise: false, refus: REFUS_MODELE.MODELE_UTILISE };
  return { autorise: true, refus: null };
}

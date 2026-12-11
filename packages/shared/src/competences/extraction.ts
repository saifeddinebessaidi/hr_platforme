import { z } from 'zod';
import type { CategorieDocument, SensibiliteDocument } from '../employes/document.schema';
import type { TypeFichier } from '../fichiers/fichier.schema';
import { CATEGORIES_COMPETENCE, NIVEAU_COMPETENCE_MIN } from './referentiel';

/**
 * Extraction de compétences assistée, avec vérification humaine (`HRP-130`).
 *
 * **Une proposition, jamais une association.** Le module ne sait pas écrire
 * une compétence : il rend des propositions, et la seule porte qui inscrit
 * quelque chose sur un dossier est celle de `HRP-105`, empruntée par une
 * personne qui décide ligne à ligne (`CA-1`). Une validation en bloc n'existe
 * pas — « tout accepter » serait la décision automatique que le ticket exclut,
 * à un clic de distance.
 */

// ---------------------------------------------------------------------------
// Fournisseur — CA-5
// ---------------------------------------------------------------------------

/**
 * Ce que l'administrateur doit savoir d'un fournisseur **avant** d'activer.
 *
 * Déclaré par le fournisseur lui-même et affiché tel quel : une région ou une
 * politique de conservation écrite dans l'écran aurait pu dire autre chose
 * que le code qui transmet. `transmissionExterne` est la question qui compte
 * — « le document quitte-t-il l'hébergement de la plateforme ? ».
 */
export interface DescripteurFournisseurExtraction {
  code: string;
  nom: string;
  /** Qui exécute l'analyse, et où. */
  hebergement: string;
  region: string;
  /** Ce que le fournisseur garde du texte transmis, et combien de temps. */
  conservation: string;
  transmissionExterne: boolean;
  /** Le modèle employé, quand il y en a un. */
  modele: string | null;
}

// ---------------------------------------------------------------------------
// Périmètre — ce qui s'analyse
// ---------------------------------------------------------------------------

/**
 * Les catégories de document qui s'analysent — **liste déclarée** (`HRP-080`).
 *
 * Un CV interne, un bilan, une fiche rédigée se rangent en « Diplôme » ou
 * « Autre » ; un contrat, un avenant ou une attestation portent un salaire,
 * une adresse, une date de naissance, et n'apprennent rien des compétences
 * qu'un CV ne dise mieux (`CA-8` : rien de non nécessaire ne part).
 */
export const CATEGORIES_DOCUMENT_ANALYSABLES: readonly CategorieDocument[] = ['DIPLOME', 'AUTRE'];

/**
 * `CONFIDENTIEL_RH` ne s'analyse pas : un document que le manager ne peut
 * jamais voir (`HRP-045`) ne part pas davantage vers un modèle.
 */
export const SENSIBILITES_DOCUMENT_ANALYSABLES: readonly SensibiliteDocument[] = [
  'NORMAL',
  'SENSIBLE',
];

/** Les formats dont la plateforme sait lire le texte, sans bibliothèque. */
export const TYPES_FICHIER_ANALYSABLES: readonly TypeFichier[] = ['PDF', 'DOCX', 'CSV', 'JSON'];

/** Au-delà, le texte est **borné et la réponse le dit** — jamais tronqué en silence. */
export const TEXTE_ANALYSE_MAX = 60_000;

/** L'extrait justificatif d'une proposition. */
export const EXTRAIT_MAX = 200;

/** Sous ce seuil de similarité (en %), aucun rapprochement n'est suggéré (`CA-2`). */
export const SIMILARITE_RAPPROCHEMENT_MIN = 45;

/** Sous ce niveau de confiance (en %), la proposition est dite **incertaine** (`CA-7`). */
export const CONFIANCE_INCERTAINE = 50;

/**
 * Une proposition non tranchée expire — son extrait est alors effacé.
 *
 * L'extrait est un morceau du document : le garder indéfiniment au motif que
 * personne n'a décidé ferait des propositions oubliées un second exemplaire
 * du CV (`HRP-099`).
 */
export const PROPOSITION_DUREE_JOURS = 30;

export const MOTIFS_DOCUMENT_NON_ANALYSABLE = ['CATEGORIE', 'SENSIBILITE', 'FORMAT'] as const;
export type MotifDocumentNonAnalysable = (typeof MOTIFS_DOCUMENT_NON_ANALYSABLE)[number];

/**
 * Le document s'analyse-t-il ? **Une fonction**, pour l'écran et le serveur :
 * un bouton offert sur un contrat que le serveur refuse serait une promesse
 * que personne ne tient (`HRP-070`).
 */
export function motifNonAnalysable(document: {
  categorie: CategorieDocument;
  sensibilite: SensibiliteDocument;
  type: TypeFichier | null;
}): MotifDocumentNonAnalysable | null {
  if (!CATEGORIES_DOCUMENT_ANALYSABLES.includes(document.categorie)) return 'CATEGORIE';
  if (!SENSIBILITES_DOCUMENT_ANALYSABLES.includes(document.sensibilite)) return 'SENSIBILITE';
  if (document.type !== null && !TYPES_FICHIER_ANALYSABLES.includes(document.type)) {
    return 'FORMAT';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Minimisation — CA-8
// ---------------------------------------------------------------------------

/** Ce que l'on sait de la personne, pour l'effacer du texte transmis. */
export interface IdentiteAEffacer {
  /** Prénom, nom, contact d'urgence, ville… — tout texte propre à la personne. */
  termes: readonly string[];
}

export const CATEGORIES_EFFACEMENT = [
  'IDENTITE',
  'COURRIEL',
  'TELEPHONE',
  'IBAN',
  'NUMERO',
  'DATE',
  'LIEN',
  'LIGNE_PERSONNELLE',
] as const;
export type CategorieEffacement = (typeof CATEGORIES_EFFACEMENT)[number];

export interface TexteMinimise {
  texte: string;
  effacements: Record<CategorieEffacement, number>;
  /** Le texte dépassait `TEXTE_ANALYSE_MAX` : la suite n'a pas été lue. */
  tronque: boolean;
}

/**
 * Les lignes qui ne disent rien d'une compétence et tout d'une personne.
 * Retirées **entières** : une adresse ne se reconnaît pas à sa forme, mais à
 * l'étiquette qui la précède.
 *
 * La fin d'étiquette est un **regard en avant sur les lettres Unicode** et non
 * `\b` : en JavaScript `\b` ne connaît que l'ASCII, si bien que
 * « Nationalité : … » — l'étiquette finissant par « é » — passait intacte.
 */
const ETIQUETTES_PERSONNELLES =
  /^\s*(adresse|domicile|n[ée]e? le|date de naissance|lieu de naissance|nationalit[ée]|situation (familiale|matrimoniale)|[ée]tat civil|permis de conduire|num[ée]ro de s[ée]curit[ée] sociale|s[ée]curit[ée] sociale|nir|[âa]ge)(?![\p{L}\p{N}]).*$/gimu;

/**
 * Ordre déclaré : du plus structuré au plus vague. Un IBAN contient des
 * chiffres qu'un motif de numéro aurait mangés à moitié, et une adresse
 * électronique un point qu'un lien aurait réclamé.
 */
const MOTIFS: readonly [CategorieEffacement, RegExp][] = [
  ['COURRIEL', /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu],
  ['LIEN', /\b(?:https?:\/\/|www\.)\S+/giu],
  ['IBAN', /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?\b/gu],
  ['TELEPHONE', /(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{1,4}\)?[\s.-]?){2,5}\d{2,4}\b/gu],
  ['DATE', /\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})\b/gu],
  ['NUMERO', /\b\d{6,}\b/gu],
];

function echapper(terme: string): string {
  return terme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Le texte tel qu'il part vers le fournisseur (`CA-8`).
 *
 * **Fonction pure, appliquée quel que soit le fournisseur** : le local reçoit
 * exactement ce qu'un fournisseur distant recevrait, si bien qu'activer un
 * second fournisseur demain ne change pas ce qui sort — et qu'on peut
 * éprouver la règle sur un tableau de cas, sans réseau.
 *
 * Un téléphone se reconnaît à sa forme, pas à un indicatif : le motif est
 * **large à dessein** et efface parfois une suite de chiffres anodine. Le prix
 * est assumé — une compétence ne s'écrit pas en chiffres, une personne si.
 * Les années seules (« 2019 – 2023 ») restent : elles disent une durée
 * d'expérience, ce qui est une information de compétence.
 */
export function minimiserTexte(brut: string, identite: IdentiteAEffacer): TexteMinimise {
  const effacements = Object.fromEntries(CATEGORIES_EFFACEMENT.map((c) => [c, 0])) as Record<
    CategorieEffacement,
    number
  >;

  const tronque = brut.length > TEXTE_ANALYSE_MAX;
  let texte = (tronque ? brut.slice(0, TEXTE_ANALYSE_MAX) : brut).replace(/\r\n?/g, '\n');

  texte = texte.replace(ETIQUETTES_PERSONNELLES, () => {
    effacements.LIGNE_PERSONNELLE += 1;
    return '[ligne personnelle retirée]';
  });

  for (const [categorie, motif] of MOTIFS) {
    texte = texte.replace(motif, (trouve) => {
      // Moins de neuf chiffres n'est pas un téléphone : « 2019-2023 » est
      // une durée d'expérience, et elle reste.
      if (categorie === 'TELEPHONE' && trouve.replace(/\D/g, '').length < 9) return trouve;
      effacements[categorie] += 1;
      return `[${categorie.toLowerCase()}]`;
    });
  }

  // Les termes propres à la personne : du plus long au plus court, pour
  // qu'un prénom ne coupe pas un nom composé qui le contient.
  const termes = [
    ...new Set(identite.termes.map((t) => t.trim()).filter((t) => t.length >= 2)),
  ].sort((a, b) => b.length - a.length);
  for (const terme of termes) {
    const motif = new RegExp(`(?<![\\p{L}\\p{N}])${echapper(terme)}(?![\\p{L}\\p{N}])`, 'giu');
    texte = texte.replace(motif, () => {
      effacements.IDENTITE += 1;
      return '[personne]';
    });
  }

  return { texte, effacements, tronque };
}

// ---------------------------------------------------------------------------
// Rapprochement — CA-2
// ---------------------------------------------------------------------------

export interface CandidatRapprochement {
  competenceId: string;
  libelle: string;
  /** Similarité trigramme en pour cent, calculée par la base sur les libellés normalisés. */
  similarite: number;
}

export interface Rapprochement extends CandidatRapprochement {
  /** Libellés normalisés identiques : ce n'est plus une suggestion, c'est la même compétence. */
  exact: boolean;
}

/**
 * Le rapprochement retenu, **ou aucun** (`CA-2`).
 *
 * La base mesure, cette fonction décide : le seuil et le départage se
 * lisent ici et s'éprouvent sans base. Le départage est **total** — à
 * similarité égale, l'ordre alphabétique —, sinon deux lectures pourraient
 * suggérer deux compétences différentes pour le même mot.
 */
export function rapprochementRetenu(
  candidats: readonly CandidatRapprochement[],
): Rapprochement | null {
  const retenus = candidats
    .filter((c) => c.similarite >= SIMILARITE_RAPPROCHEMENT_MIN)
    .sort((a, b) => b.similarite - a.similarite || a.libelle.localeCompare(b.libelle, 'fr'));
  const meilleur = retenus[0];
  if (meilleur === undefined) return null;
  return { ...meilleur, exact: meilleur.similarite >= 100 };
}

// ---------------------------------------------------------------------------
// Activation — CA-5, CA-6
// ---------------------------------------------------------------------------

/**
 * Activer exige d'**accepter les conditions d'un fournisseur nommé** : une
 * case cochée sans dire lequel resterait valable le jour où le fournisseur
 * change, c'est-à-dire pour des conditions que personne n'a lues
 * (`HRP-087`, `HRP-098`, confirmation exigée au serveur).
 */
export const activationExtractionSchema = z
  .object({
    active: z.boolean(),
    fournisseur: z.string().trim().min(1).max(40).optional(),
    conditionsAcceptees: z.literal(true).optional(),
  })
  .strict()
  .superRefine((valeur, ctx) => {
    if (!valeur.active) return;
    if (valeur.fournisseur === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['fournisseur'],
        message: 'Le fournisseur dont on accepte les conditions.',
        params: { rule: 'extraction-fournisseur-requis' },
      });
    }
    if (valeur.conditionsAcceptees !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['conditionsAcceptees'],
        message: 'Les conditions du fournisseur doivent être acceptées.',
        params: { rule: 'extraction-conditions-non-acceptees' },
      });
    }
  });
export type ActivationExtractionInput = z.infer<typeof activationExtractionSchema>;

export interface PolitiqueExtraction {
  /** Activée **et** acceptée pour le fournisseur en service. */
  active: boolean;
  fournisseur: DescripteurFournisseurExtraction;
  /** Les conditions acceptées l'ont été pour un autre fournisseur : à relire. */
  conditionsARenouveler: boolean;
  activeeLe: string | null;
  activeeParNom: string | null;
}

// ---------------------------------------------------------------------------
// Lancement et décision — CA-1, CA-3
// ---------------------------------------------------------------------------

export const lancerExtractionSchema = z.object({ documentId: z.uuid() }).strict();
export type LancerExtractionInput = z.infer<typeof lancerExtractionSchema>;

const niveau = z.number().int().min(NIVEAU_COMPETENCE_MIN);

/**
 * Trois décisions, **une par proposition**.
 *
 * `VALIDER` désigne une compétence du référentiel — celle qu'on suggère ou
 * une autre : le rapprochement est une suggestion, pas une décision.
 * `CREER` ajoute au référentiel, et le service refuse un libellé déjà pris
 * (`HRP-105`) : la création ne contourne pas le rapprochement (`CA-2`).
 */
export const deciderPropositionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('VALIDER'), competenceId: z.uuid(), niveau }).strict(),
  z
    .object({
      decision: z.literal('CREER'),
      libelle: z.string().trim().min(2).max(120),
      categorie: z.enum(CATEGORIES_COMPETENCE),
      niveau,
    })
    .strict(),
  z.object({ decision: z.literal('REJETER') }).strict(),
]);
export type DeciderPropositionInput = z.infer<typeof deciderPropositionSchema>;

export const STATUTS_EXTRACTION = ['TERMINEE', 'ECHEC'] as const;
export type StatutExtraction = (typeof STATUTS_EXTRACTION)[number];

export const MOTIFS_ECHEC_EXTRACTION = [
  'FORMAT_NON_LISIBLE',
  'TEXTE_ILLISIBLE',
  'FOURNISSEUR_INDISPONIBLE',
] as const;
export type MotifEchecExtraction = (typeof MOTIFS_ECHEC_EXTRACTION)[number];

export const STATUTS_PROPOSITION = ['PROPOSEE', 'VALIDEE', 'REJETEE', 'EXPIREE'] as const;
export type StatutProposition = (typeof STATUTS_PROPOSITION)[number];

export interface PropositionCompetence {
  id: string;
  libelleDetecte: string;
  /** Le passage qui justifie la proposition — **effacé** une fois tranchée. */
  extrait: string | null;
  confiance: number;
  incertaine: boolean;
  rapprochement: Rapprochement | null;
  /** La personne détient déjà la compétence rapprochée : valider en réécrit le niveau. */
  dejaDetenue: { niveau: number } | null;
  statut: StatutProposition;
  decideeParNom: string | null;
  decideeLe: string | null;
}

export interface ExtractionCompetences {
  id: string;
  documentId: string | null;
  documentTitre: string;
  fournisseur: string;
  statut: StatutExtraction;
  motifEchec: MotifEchecExtraction | null;
  lanceeParNom: string | null;
  lanceeLe: string;
  /** Ce qui a été retiré du texte avant transmission (`CA-8`), par catégorie. */
  effacements: Partial<Record<CategorieEffacement, number>>;
  caracteresTransmis: number;
  tronque: boolean;
  propositions: PropositionCompetence[];
}

export interface ExtractionsDuDossier {
  politique: PolitiqueExtraction;
  niveauMax: number;
  /** Tranché au serveur : le propre dossier de l'appelant ne s'analyse pas par lui. */
  lancementPossible: boolean;
  extractions: ExtractionCompetences[];
}

/** Ce que l'employé lit de ce qui a été fait sur ses documents (`CA-4`). */
export interface AnalyseSurMonDocument {
  id: string;
  documentTitre: string;
  realiseeLe: string;
  statut: StatutExtraction;
  propositionsValidees: number;
  propositionsRejetees: number;
}

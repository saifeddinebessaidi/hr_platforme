import { z } from 'zod';
import { EMPLOYE_STATUTS } from '../employes/employe.schema';
import { SEUIL_JUSTIFICATION_PAR_DEFAUT } from './recommandation';
import {
  BASES_PRIME,
  CENTIEMES_DE_POUR_CENT,
  MULTIPLICATEUR_MAX,
  NOM_POLITIQUE_MAX,
  NOM_POLITIQUE_MIN,
  REFUS_POLITIQUE_PRIME,
  SCORE_BAREME_MAX,
  SCORE_BAREME_MIN,
  TAUX_CIBLE_MAX,
  TRANCHES_MAX,
  TYPES_PLAFOND,
  etatBareme,
  type TrancheMultiplicateur,
} from './politique';

/**
 * Politique de primes : contrat d'écriture (HRP-117, `EXI-PRI-01`).
 *
 * **Le jeu s'envoie en entier, jamais par delta** (`HRP-024`, `HRP-098`,
 * `HRP-110`, `HRP-113`, même engagement) : une politique à moitié appliquée
 * est ce qu'on ne rattrape pas à l'œil, et le barème n'a de sens que comme
 * un tout — ajouter une tranche sans retoucher ses voisines ouvre
 * exactement le recouvrement que `CA-2` refuse.
 *
 * **Le barème est vérifié ici et au service** (`HRP-035`, `HRP-076`,
 * `HRP-106`, `HRP-110`) : l'écran n'est pas le seul chemin d'écriture, et
 * `etatBareme` est la **même fonction** des deux côtés — deux implantations
 * auraient fini par ne pas refuser les mêmes barèmes.
 */

const trancheSchema = z
  .object({
    scoreMin: z.number().int().min(SCORE_BAREME_MIN).max(SCORE_BAREME_MAX),
    scoreMax: z.number().int().min(SCORE_BAREME_MIN).max(SCORE_BAREME_MAX),
    multiplicateur: z.number().int().min(0).max(MULTIPLICATEUR_MAX),
  })
  .strict()
  // Une tranche vide ou renversée n'est pas un recouvrement ni un trou : elle
  // n'est pas une tranche. La dire ici évite de la faire remonter comme
  // l'un des deux, ce qui enverrait corriger la mauvaise borne.
  .refine((tranche) => tranche.scoreMin < tranche.scoreMax, {
    message: 'La borne basse doit être strictement inférieure à la borne haute.',
    path: ['scoreMax'],
  });

export const populationPrimeSchema = z
  .object({
    departementIds: z.array(z.string().uuid()).max(100).default([]),
    gradeIds: z.array(z.string().uuid()).max(100).default([]),
    siteIds: z.array(z.string().uuid()).max(100).default([]),
    ancienneteMinMois: z.number().int().min(0).max(600).default(0),
    // Une liste **vide** veut dire « quel que soit le statut » : c'est
    // l'absence de critère, et non une population fermée (`HRP-099`, « zéro
    // n'est pas jamais »). `HRP-113` refusait au contraire une liste vide,
    // parce que là-bas elle aurait muré la porte ; ici elle l'ouvre.
    statuts: z.array(z.enum(EMPLOYE_STATUTS)).default([]),
  })
  .strict();

/**
 * Le **contenu** d'une politique : tout sauf son nom.
 *
 * Il est écrit une fois parce que la **simulation prend exactement ce que
 * l'enregistrement prend** (`HRP-118`) — une politique qui se simule est une
 * politique qui s'enregistre, et deux formes voisines auraient fini par ne
 * plus porter les mêmes champs, celle qui en porterait un de moins rendant
 * un coût qui n'est pas celui qu'on publiera.
 */
const contenuPolitiqueShape = {
  population: populationPrimeSchema,
  base: z.enum(BASES_PRIME),
  /** Centimes ; exigé par `MONTANT_FIXE`, refusé par `SALAIRE_ELIGIBLE`. */
  montantFixe: z.number().int().min(0).max(1_000_000_00).nullish(),
  tauxCible: z.number().int().min(0).max(TAUX_CIBLE_MAX),
  typePlafond: z.enum(TYPES_PLAFOND),
  plafond: z.number().int().min(0),
  /**
   * `CA-2` de `HRP-121` — l'écart toléré avant qu'une justification soit
   * exigée, en centièmes de pour cent du montant suggéré. Zéro signifie
   * « tout écart se motive », qui est la règle que `HRP-120` avait posée.
   */
  seuilJustification: z
    .number()
    .int()
    .min(0)
    .max(CENTIEMES_DE_POUR_CENT)
    .default(SEUIL_JUSTIFICATION_PAR_DEFAUT),
  tranches: z.array(trancheSchema).min(1).max(TRANCHES_MAX),
};

/** Ce que les contrôles regardent, et rien d'autre. */
interface ContenuControle {
  base: (typeof BASES_PRIME)[number];
  montantFixe?: number | null | undefined;
  tranches: TrancheMultiplicateur[];
}

/*
 * `CA-1` — la base et sa valeur ne voyagent pas l'une sans l'autre. Un
 * montant forfaitaire absent ferait une prime de zéro sans que la politique
 * le dise, et un montant posé sous `SALAIRE_ELIGIBLE` serait un chiffre que
 * rien ne lit — celui qu'on viendrait corriger en vain.
 */
const baseCoherente = (politique: ContenuControle): boolean =>
  politique.base === 'MONTANT_FIXE'
    ? politique.montantFixe !== null && politique.montantFixe !== undefined
    : politique.montantFixe === null || politique.montantFixe === undefined;

/*
 * `CA-2` et `CA-3`, posés **dès le schéma** : un barème qui se recouvre
 * n'est pas une saisie à compléter plus tard, c'est une politique qui
 * rendrait deux multiplicateurs pour un même score. Le service le redit,
 * avec les bornes en cause.
 */
const baremeSansRecouvrement = (politique: ContenuControle): boolean =>
  etatBareme(politique.tranches).recouvrements.length === 0;

const baremeSansTrou = (politique: ContenuControle): boolean =>
  etatBareme(politique.tranches).trous.length === 0;

/**
 * `HRP-118`, `CA-1` — simuler ce qui est **saisi**, et non ce qui est
 * enregistré.
 *
 * Écart assumé avec la spécification, qui prévoyait
 * `POST /primes/politiques/:id/simuler` : prendre la politique par son
 * identifiant aurait obligé à l'enregistrer avant de pouvoir en voir le
 * coût, c'est-à-dire exactement l'inverse de « vérifier son coût avant de
 * l'appliquer ». La politique en service se simule de la même façon, son
 * contenu voyageant dans le corps.
 */
export const simulerPrimeSchema = z
  .object(contenuPolitiqueShape)
  .strict()
  .refine(baseCoherente, {
    message: REFUS_POLITIQUE_PRIME.BASE_INCOHERENTE,
    params: { rule: REFUS_POLITIQUE_PRIME.BASE_INCOHERENTE },
    path: ['montantFixe'],
  })
  .refine(baremeSansRecouvrement, {
    message: REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT,
    params: { rule: REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT },
    path: ['tranches'],
  })
  .refine(baremeSansTrou, {
    message: REFUS_POLITIQUE_PRIME.BAREME_TROU,
    params: { rule: REFUS_POLITIQUE_PRIME.BAREME_TROU },
    path: ['tranches'],
  });

export type SimulerPrimeInput = z.infer<typeof simulerPrimeSchema>;

export const enregistrerPolitiquePrimeSchema = z
  .object({
    nom: z.string().trim().min(NOM_POLITIQUE_MIN).max(NOM_POLITIQUE_MAX),
    ...contenuPolitiqueShape,
  })
  .strict()
  .refine(baseCoherente, {
    message: REFUS_POLITIQUE_PRIME.BASE_INCOHERENTE,
    params: { rule: REFUS_POLITIQUE_PRIME.BASE_INCOHERENTE },
    path: ['montantFixe'],
  })
  .refine(baremeSansRecouvrement, {
    message: REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT,
    params: { rule: REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT },
    path: ['tranches'],
  })
  .refine(baremeSansTrou, {
    message: REFUS_POLITIQUE_PRIME.BAREME_TROU,
    params: { rule: REFUS_POLITIQUE_PRIME.BAREME_TROU },
    path: ['tranches'],
  });

export type EnregistrerPolitiquePrimeInput = z.infer<typeof enregistrerPolitiquePrimeSchema>;

/** Ce qu'une duplication demande : un nom, et rien d'autre (`HRP-098`). */
export const dupliquerPolitiquePrimeSchema = z
  .object({ nom: z.string().trim().min(NOM_POLITIQUE_MIN).max(NOM_POLITIQUE_MAX) })
  .strict();
export type DupliquerPolitiquePrimeInput = z.infer<typeof dupliquerPolitiquePrimeSchema>;

/**
 * La liste ne rend que la **dernière version de chaque lignée** par défaut
 * (`HRP-109`, même choix) : les précédentes s'atteignent par
 * `GET /primes/politiques/:id/versions`, et les montrer toutes ferait d'un
 * catalogue de quatre politiques une liste de quarante lignes.
 */
export const listerPolitiquesPrimeSchema = z
  .object({ archivees: z.coerce.boolean().default(false) })
  .strict();
export type ListerPolitiquesPrimeInput = z.infer<typeof listerPolitiquesPrimeSchema>;

import { z } from 'zod';
import type { DescripteurFournisseurExtraction } from '../competences/extraction';
import type {
  CodeIndicateur,
  PerimetreApplique,
  PeriodeAppliquee,
  ReferenceIndicateur,
  TableauDeBord,
  UniteIndicateur,
} from './indicateurs';

/**
 * Synthèse écrite des indicateurs (`HRP-131`).
 *
 * **Le modèle ne lit que le tableau de bord que l'appelant lit déjà.** La
 * charge transmise est **dérivée** de `TableauDeBord` — la réponse de
 * `HRP-096`, calculée sous la portée de la porte empruntée (`HRP-095`) et
 * déjà passée au seuil de ré-identification par `construireResultat`. Il n'y
 * a donc ni second calcul ni second filtre : `CA-1` et `CA-4` sont tenus en
 * amont, par le moteur qui sert l'écran, et le reste de ce fichier ne fait
 * qu'**écarter** ce que le moteur a masqué.
 *
 * **`CA-3` et `CA-6` sont une forme** (`HRP-072`, `HRP-090`, même
 * technique) : `FaitTransmis` n'a aucun champ où un nom, un identifiant de
 * dossier ou une population entrerait. Un modèle qui ne reçoit aucun nom ne
 * peut en écrire aucun — c'est ce que le ticket appelle « impossible par
 * construction ».
 */

/** Le fournisseur se décrit comme celui de `HRP-130` : même lecture pour l'administrateur. */
export type DescripteurFournisseurSynthese = DescripteurFournisseurExtraction;

// ---------------------------------------------------------------------------
// La charge transmise — CA-3, CA-4, CA-6
// ---------------------------------------------------------------------------

/**
 * Les répartitions dont les **libellés de ligne** partent avec la charge —
 * **liste déclarée** et non « toutes » (`HRP-080`) : un département et une
 * tranche de score ne désignent personne, mais un indicateur ajouté demain
 * pourrait ranger ses lignes par dossier, et c'est alors une décision à
 * prendre, pas une ligne qui part d'office.
 */
export const REPARTITIONS_TRANSMISES: readonly CodeIndicateur[] = [
  'repartition_departement',
  'distribution_scores',
];

/**
 * Une valeur transmise au modèle, et la **référence** que chaque phrase
 * citera (`CA-2`).
 *
 * `ref` est l'identifiant que le modèle reprend — `F3` pour un indicateur,
 * `F3.2` pour une ligne de sa répartition. Aucun champ ne porte une
 * population : un « 4 personnes » rapproché d'un libellé de département
 * suffit à désigner quelqu'un, et le seuil l'a déjà jugé.
 */
export interface FaitTransmis {
  ref: string;
  code: CodeIndicateur;
  libelle: string;
  /** Le libellé de la ligne de répartition, `null` pour la valeur d'ensemble. */
  ligne: string | null;
  unite: UniteIndicateur;
  valeur: number;
  reference: ReferenceIndicateur;
  definition: string;
}

export interface ChargeSynthese {
  porte: PorteSynthese;
  periode: PeriodeAppliquee;
  instant: string;
  /** Les **noms** du resserrement — d'organisation, jamais de personne. */
  perimetre: { departement: string | null; site: string | null };
  faits: readonly FaitTransmis[];
}

export const PORTES_SYNTHESE = ['ENTREPRISE', 'EQUIPE'] as const;
export type PorteSynthese = (typeof PORTES_SYNTHESE)[number];

export const MOTIFS_EXCLUSION = ['EFFECTIF_INSUFFISANT', 'NON_DISPONIBLE'] as const;
export type MotifExclusion = (typeof MOTIFS_EXCLUSION)[number];

/** Ce qui **n'est pas parti**, dit avec sa raison (`CA-4`). */
export interface IndicateurExclu {
  code: CodeIndicateur;
  libelle: string;
  motif: MotifExclusion;
}

export interface ChargeEtExclusions {
  charge: ChargeSynthese;
  exclus: readonly IndicateurExclu[];
  /** Les lignes de répartition masquées par le seuil, comptées sans être nommées. */
  lignesExclues: number;
}

/**
 * La charge, en fonction pure — **la seule** façon de la construire.
 *
 * Un indicateur masqué n'est pas transmis « vide », il n'est **pas transmis**
 * (`CA-4`) : une ligne `null` laisserait le modèle écrire « aucune donnée
 * sur le département X », c'est-à-dire révéler qu'il est petit.
 */
export function chargeDeSynthese(bord: TableauDeBord, porte: PorteSynthese): ChargeEtExclusions {
  const faits: FaitTransmis[] = [];
  const exclus: IndicateurExclu[] = [];
  let lignesExclues = 0;
  let rang = 0;

  for (const section of bord.sections) {
    for (const indicateur of section.indicateurs) {
      if (indicateur.masque) {
        exclus.push({
          code: indicateur.code,
          libelle: indicateur.libelle,
          motif: 'EFFECTIF_INSUFFISANT',
        });
        continue;
      }
      const lignes = REPARTITIONS_TRANSMISES.includes(indicateur.code)
        ? indicateur.series.filter((ligne) => {
            const transmise = !ligne.masque && ligne.valeur !== null;
            if (!transmise) lignesExclues += 1;
            return transmise;
          })
        : [];
      if (indicateur.valeur === null && lignes.length === 0) {
        exclus.push({
          code: indicateur.code,
          libelle: indicateur.libelle,
          motif: 'NON_DISPONIBLE',
        });
        continue;
      }

      rang += 1;
      const base = {
        code: indicateur.code,
        libelle: indicateur.libelle,
        unite: indicateur.unite,
        reference: indicateur.reference,
        definition: indicateur.definition,
      };
      if (indicateur.valeur !== null) {
        faits.push({ ...base, ref: `F${String(rang)}`, ligne: null, valeur: indicateur.valeur });
      }
      lignes.forEach((ligne, index) => {
        faits.push({
          ...base,
          ref: `F${String(rang)}.${String(index + 1)}`,
          ligne: ligne.libelle,
          // Filtrée juste au-dessus : une ligne masquée ne passe pas.
          valeur: ligne.valeur ?? 0,
        });
      });
    }
  }

  return {
    charge: {
      porte,
      periode: bord.periode,
      instant: bord.instant,
      perimetre: {
        departement: bord.perimetre.departement?.nom ?? null,
        site: bord.perimetre.site?.nom ?? null,
      },
      faits,
    },
    exclus,
    lignesExclues,
  };
}

// ---------------------------------------------------------------------------
// Ce que le modèle rend — CA-2
// ---------------------------------------------------------------------------

/** Une affirmation, et les faits qui la fondent. */
export interface PhraseSynthese {
  texte: string;
  references: readonly string[];
}

/** Au-delà, la synthèse n'est plus une synthèse. */
export const PHRASES_MAX = 12;
export const PHRASE_LONGUEUR_MAX = 400;

/**
 * Ne garde que les phrases **vérifiables** (`CA-2`) : au moins une
 * référence, et toutes connues de la charge.
 *
 * Une phrase sans source, ou qui cite un fait que le modèle n'a pas reçu,
 * est **écartée et comptée** plutôt que montrée — « chaque affirmation
 * renvoie à l'indicateur source » ne se tient pas en espérant que le modèle
 * l'ait fait, il se tient en refusant ce qu'il n'a pas fait.
 */
export function phrasesVerifiables(
  phrases: readonly PhraseSynthese[],
  charge: ChargeSynthese,
): { retenues: PhraseSynthese[]; ecartees: number } {
  const connues = new Set(charge.faits.map((fait) => fait.ref));
  const retenues: PhraseSynthese[] = [];
  let ecartees = 0;
  for (const phrase of phrases) {
    const texte = phrase.texte.trim();
    const references = [...new Set(phrase.references)];
    const valide =
      texte.length > 0 &&
      texte.length <= PHRASE_LONGUEUR_MAX &&
      references.length > 0 &&
      references.every((ref) => connues.has(ref));
    if (valide && retenues.length < PHRASES_MAX) retenues.push({ texte, references });
    else ecartees += 1;
  }
  return { retenues, ecartees };
}

// ---------------------------------------------------------------------------
// Lecture d'une valeur — partagée par le rédacteur local et l'écran
// ---------------------------------------------------------------------------

const DECIMAL_FR = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const ENTIER_FR = new Intl.NumberFormat('fr-FR');

/**
 * Une valeur du registre, lue en français — **table déclarée** par unité
 * (`HRP-080`) : une unité ajoutée demain exige qu'on décide de sa lecture.
 */
export function valeurLisible(valeur: number, unite: UniteIndicateur): string {
  switch (unite) {
    case 'CENTIEMES_POURCENT':
      return `${DECIMAL_FR.format(valeur / 100)} %`;
    case 'CENTIEMES_JOUR':
      return `${DECIMAL_FR.format(valeur / 100)} j`;
    case 'CENTIEMES_DEMI_JOURNEE':
      return `${DECIMAL_FR.format(valeur / 200)} j`;
    case 'PERSONNES':
    case 'ABSENCES':
    case 'DOCUMENTS':
    case 'EVALUATIONS':
    case 'DEMANDES':
      return ENTIER_FR.format(valeur);
  }
}

// ---------------------------------------------------------------------------
// La réponse — CA-5, CA-9
// ---------------------------------------------------------------------------

export const STATUTS_SYNTHESE = ['GENEREE', 'ECHEC'] as const;
export type StatutSynthese = (typeof STATUTS_SYNTHESE)[number];

/**
 * Trois échecs et non un (`HRP-061`, `HRP-070`) : « rien à synthétiser »
 * appelle un autre périmètre, « le service n'a pas répondu » un nouvel essai,
 * « rien de vérifiable » un signalement — le modèle a parlé sans citer.
 */
export const MOTIFS_ECHEC_SYNTHESE = [
  'AUCUN_INDICATEUR',
  'FOURNISSEUR_INDISPONIBLE',
  'AUCUNE_PHRASE_VERIFIABLE',
] as const;
export type MotifEchecSynthese = (typeof MOTIFS_ECHEC_SYNTHESE)[number];

export interface SyntheseRapport {
  id: string;
  statut: StatutSynthese;
  motifEchec: MotifEchecSynthese | null;
  /**
   * `CA-5` — un **littéral** et non un booléen qu'on pourrait passer à faux :
   * une synthèse est toujours générée automatiquement, et l'écran affiche la
   * mention sans condition.
   */
  generationAutomatique: true;
  fournisseur: string;
  genereeLe: string;
  porte: PorteSynthese;
  periode: PeriodeAppliquee;
  instant: string;
  perimetre: PerimetreApplique;
  phrases: readonly PhraseSynthese[];
  /** La charge **telle que transmise** — inspectable par le lecteur (`CA-3`). */
  sources: readonly FaitTransmis[];
  exclus: readonly IndicateurExclu[];
  lignesExclues: number;
  /** Phrases rendues par le modèle mais écartées faute de source vérifiable. */
  phrasesEcartees: number;
}

// ---------------------------------------------------------------------------
// Activation — CA-7
// ---------------------------------------------------------------------------

/**
 * Activer exige d'accepter les conditions d'un **fournisseur nommé**, au
 * serveur (`HRP-130`, même règle) : en changer suspend la fonction.
 */
export const activationSyntheseSchema = z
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
        params: { rule: 'synthese-fournisseur-requis' },
      });
    }
    if (valeur.conditionsAcceptees !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['conditionsAcceptees'],
        message: 'Les conditions du fournisseur doivent être acceptées.',
        params: { rule: 'synthese-conditions-non-acceptees' },
      });
    }
  });
export type ActivationSyntheseInput = z.infer<typeof activationSyntheseSchema>;

export interface PolitiqueSynthese {
  active: boolean;
  fournisseur: DescripteurFournisseurSynthese;
  conditionsARenouveler: boolean;
  activeeLe: string | null;
  activeeParNom: string | null;
}

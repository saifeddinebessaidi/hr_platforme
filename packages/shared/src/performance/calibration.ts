/**
 * Validation N+2 et calibration entre managers (`HRP-135`, `EXI-PER-11`).
 *
 * Deux mécanismes distincts, **désactivés par défaut** — une PME de vingt
 * personnes n'en a pas l'usage, et une entreprise qui n'a rien décidé garde
 * le circuit de R1 sans qu'une ligne change (`CA-8`).
 *
 * - **La validation N+2 n'est pas un statut de plus**, c'est une condition
 *   posée sur la finalisation : une évaluation soumise attend la validation
 *   de son N+2 (ou des RH) avant que les RH puissent l'arrêter. Un statut
 *   aurait demandé de réécrire chaque table indexée par le statut
 *   (`REOUVERTURES`, `GESTES_CHANGEMENT_MANAGER_PAR_STATUT`…) et le verrou en
 *   base, pour décrire un fait qui tient en deux colonnes.
 * - **La calibration ajuste un score déjà rendu**, en séance, avec une
 *   justification et une trace avant / après — jamais une note, jamais une
 *   évaluation arrêtée (`CA-6`), et jamais par une distribution imposée.
 */

import { z } from 'zod';
import { arrondirDivision } from '../calculs/arrondi';
import type { ScoreEvaluation } from './evaluation.schema';
import { MOTIF_REOUVERTURE_MIN } from './reouverture';

// ---------------------------------------------------------------------------
// Paramètres d'entreprise
// ---------------------------------------------------------------------------

export const parametresEvaluationSchema = z
  .object({
    /** Une étape N+2 entre la soumission et la finalisation (`CA-1`, `CA-2`). */
    validationN2: z.boolean(),
    /** Les sessions de calibration (`CA-3` à `CA-9`). */
    calibration: z.boolean(),
  })
  .strict();

export type ParametresEvaluation = z.infer<typeof parametresEvaluationSchema>;

export const REFUS_CALIBRATION = {
  VALIDATION_ATTENDUE: 'evaluation-validation-n2-attendue',
  EN_CALIBRATION: 'evaluation-en-calibration',
  DEJA_VALIDEE: 'evaluation-deja-validee',
  CALIBRATION_DESACTIVEE: 'calibration-desactivee',
  SESSION_CLOSE: 'calibration-session-close',
  EVALUATION_FINALISEE: 'calibration-evaluation-finalisee',
  EVALUATION_NON_SOUMISE: 'calibration-evaluation-non-soumise',
  EVALUATION_HORS_SESSION: 'calibration-evaluation-hors-session',
  EVALUATION_DEJA_EN_SESSION: 'calibration-evaluation-deja-en-session',
  AUTRE_CAMPAGNE: 'calibration-autre-campagne',
  SCORE_HORS_ECHELLE: 'calibration-score-hors-echelle',
  SCORE_INCHANGE: 'calibration-score-inchange',
  PROPRE_EVALUATION: 'calibration-propre-evaluation',
  AUCUNE_EVALUATION: 'calibration-aucune-evaluation',
} as const;

// ---------------------------------------------------------------------------
// Validation N+2
// ---------------------------------------------------------------------------

export const SOURCES_VALIDATION = ['N2', 'RH'] as const;
export type SourceValidation = (typeof SOURCES_VALIDATION)[number];

export interface CandidatN2 {
  /** Dossier du manager de l'évaluateur. */
  employeId: string;
  /** Son compte, s'il en a un et qu'il est utilisable. */
  compteActif: boolean;
}

/**
 * Qui valide (`CA-1`, `CA-2`) — **le manager de l'évaluateur**, lu à la
 * soumission et figé avec elle, à défaut **les RH comme population** et non
 * comme personne (`HRP-063`, même arbitrage). Le N+2 est écarté quand il
 * n'a pas de compte utilisable, et quand il **est** l'évalué ou l'évaluateur
 * — la situation ne devrait pas exister (`HRP-037` refuse les boucles), mais
 * « ne devrait pas » n'est pas une décision (`HRP-085`).
 */
export function resoudreValideurN2(
  candidat: CandidatN2 | null,
  evalueId: string,
  evaluateurId: string | null,
): { source: 'N2'; employeId: string } | { source: 'RH' } {
  if (
    candidat === null ||
    !candidat.compteActif ||
    candidat.employeId === evalueId ||
    candidat.employeId === evaluateurId
  ) {
    return { source: 'RH' };
  }
  return { source: 'N2', employeId: candidat.employeId };
}

/**
 * Ce qui retient une évaluation soumise avant sa finalisation — **une seule
 * fonction** pour la finalisation par les RH et pour la clôture de campagne,
 * qui sans elle auraient fini par ne pas retenir les mêmes copies.
 */
export function retenueAvantFinalisation(etat: {
  validationExigee: boolean;
  valideeLe: string | Date | null;
  enCalibrationOuverte: boolean;
}): null | 'VALIDATION_ATTENDUE' | 'EN_CALIBRATION' {
  if (etat.validationExigee && etat.valideeLe === null) return 'VALIDATION_ATTENDUE';
  if (etat.enCalibrationOuverte) return 'EN_CALIBRATION';
  return null;
}

export const DECISIONS_VALIDATION = ['VALIDER', 'RENVOYER'] as const;
export type DecisionValidation = (typeof DECISIONS_VALIDATION)[number];

/**
 * Valider ou renvoyer. **Renvoyer est le pas en arrière de `HRP-087`**
 * (`SOUMISE → BROUILLON`), emprunté tel quel avec son motif de vingt
 * caractères : un second chemin aurait fini par ne pas défaire les mêmes
 * colonnes.
 */
export const decisionValidationSchema = z
  .object({
    decision: z.enum(DECISIONS_VALIDATION),
    motif: z.string().trim().max(1000).optional(),
  })
  .strict()
  .superRefine((valeur, ctx) => {
    if (valeur.decision === 'RENVOYER' && (valeur.motif ?? '').length < MOTIF_REOUVERTURE_MIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['motif'],
        message: 'Motif requis',
        params: { rule: 'motif-trop-court', min: MOTIF_REOUVERTURE_MIN },
      });
    }
  });

export type DecisionValidationInput = z.infer<typeof decisionValidationSchema>;

export interface ValidationAttendue {
  evaluationId: string;
  campagne: { id: string; nom: string };
  evalue: { id: string; nom: string; departement: string | null };
  evaluateur: { id: string; nom: string } | null;
  source: SourceValidation;
  soumiseLe: string;
  scoreCentiemes: number | null;
  echelle: { min: number; max: number };
}

/**
 * La copie que le N+2 relit avant de valider. **Son propre écran** et non
 * `PERF-REV-002`, que `HRP-089` ferme aux managers : le N+2 lit la copie
 * qu'on lui confie, pas la distribution de toute une notation. Le score est
 * celui du moteur (`HRP-083`), la grille se relit dans ses contributions.
 */
export interface CopieAValider {
  attendue: ValidationAttendue;
  score: ScoreEvaluation;
  pointsForts: string | null;
  axesAmelioration: string | null;
}

// ---------------------------------------------------------------------------
// Calibration
// ---------------------------------------------------------------------------

export const JUSTIFICATION_CALIBRATION_MIN = 20;
export const EVALUATEURS_CALIBRATION_MAX = 50;

export const creerSessionCalibrationSchema = z
  .object({
    campagneId: z.uuid(),
    nom: z.string().trim().min(1).max(160),
    /**
     * Les managers réunis — « d'un même niveau » est la décision des RH, pas
     * une règle du produit. La session inclut leurs copies **soumises**, et
     * eux seuls y participent (`CA-9`).
     */
    evaluateurs: z
      .array(z.uuid())
      .min(1)
      .max(EVALUATEURS_CALIBRATION_MAX)
      .refine((liste) => new Set(liste).size === liste.length, {
        params: { rule: 'evaluateurs-en-double' },
      }),
  })
  .strict();

export type CreerSessionCalibrationInput = z.infer<typeof creerSessionCalibrationSchema>;

export const inclureEvaluationSchema = z.object({ evaluationId: z.uuid() }).strict();

export const ajustementCalibrationSchema = z
  .object({
    evaluationId: z.uuid(),
    /** Le score retenu, en centièmes de point (`HRP-083`) — un entier. */
    scoreCentiemes: z.number().int(),
    justification: z.string().trim().min(JUSTIFICATION_CALIBRATION_MIN).max(2000),
  })
  .strict();

export type AjustementCalibrationInput = z.infer<typeof ajustementCalibrationSchema>;

export const statutsSessionCalibration = ['OUVERTE', 'CLOSE'] as const;
export type StatutSessionCalibration = (typeof statutsSessionCalibration)[number];

/** Une ligne lue par la distribution : une copie, son évaluateur, le département de l'évalué. */
export interface LigneDistribution {
  evaluateurId: string | null;
  evaluateurNom: string;
  departementId: string | null;
  departementNom: string;
  scoreCentiemes: number | null;
}

export interface GroupeDistribution {
  cle: string | null;
  libelle: string;
  effectif: number;
  /** Copies portant un score — une copie sans score ne compte pas pour zéro (`HRP-083`). */
  notees: number;
  moyenneCentiemes: number | null;
  minCentiemes: number | null;
  maxCentiemes: number | null;
  /** Moyenne du groupe moins moyenne du périmètre — signée, en centièmes de point. */
  ecartCentiemes: number | null;
}

export interface DistributionCalibration {
  effectif: number;
  moyenneCentiemes: number | null;
  parEvaluateur: GroupeDistribution[];
  parDepartement: GroupeDistribution[];
}

/**
 * `CA-3` — la distribution par manager et par département, avec l'écart à
 * la moyenne **du périmètre de la session**, pas de l'entreprise : on
 * compare des managers réunis pour se comparer. **Arithmétique entière**,
 * arrondi au seul résultat (ADR 0001, `HRP-083`) ; et la distribution
 * **situe sans juger** (`HRP-089`) — elle ne propose aucun ajustement, une
 * distribution imposée étant hors périmètre.
 */
export function distributionCalibration(
  lignes: readonly LigneDistribution[],
): DistributionCalibration {
  const notees = lignes.flatMap((l) => (l.scoreCentiemes === null ? [] : [l.scoreCentiemes]));
  const moyenne =
    notees.length === 0
      ? null
      : arrondirDivision(
          notees.reduce((a, b) => a + b, 0),
          notees.length,
        );

  const grouper = (
    cle: (l: LigneDistribution) => string | null,
    libelle: (l: LigneDistribution) => string,
  ): GroupeDistribution[] => {
    const groupes = new Map<
      string,
      { cle: string | null; libelle: string; lignes: LigneDistribution[] }
    >();
    for (const ligne of lignes) {
      const k = cle(ligne);
      const id = k ?? '∅';
      const groupe = groupes.get(id) ?? { cle: k, libelle: libelle(ligne), lignes: [] };
      groupe.lignes.push(ligne);
      groupes.set(id, groupe);
    }
    return [...groupes.values()]
      .map((groupe) => {
        const scores = groupe.lignes.flatMap((l) =>
          l.scoreCentiemes === null ? [] : [l.scoreCentiemes],
        );
        const moy =
          scores.length === 0
            ? null
            : arrondirDivision(
                scores.reduce((a, b) => a + b, 0),
                scores.length,
              );
        return {
          cle: groupe.cle,
          libelle: groupe.libelle,
          effectif: groupe.lignes.length,
          notees: scores.length,
          moyenneCentiemes: moy,
          minCentiemes: scores.length === 0 ? null : Math.min(...scores),
          maxCentiemes: scores.length === 0 ? null : Math.max(...scores),
          ecartCentiemes: moy === null || moyenne === null ? null : moy - moyenne,
        };
      })
      .sort((a, b) => a.libelle.localeCompare(b.libelle, 'fr'));
  };

  return {
    effectif: lignes.length,
    moyenneCentiemes: moyenne,
    parEvaluateur: grouper(
      (l) => l.evaluateurId,
      (l) => l.evaluateurNom,
    ),
    parDepartement: grouper(
      (l) => l.departementId,
      (l) => l.departementNom,
    ),
  };
}

export interface CopieCalibree {
  evaluationId: string;
  evalue: { id: string; nom: string; departement: string | null };
  evaluateur: { id: string; nom: string } | null;
  statut: string;
  scoreCentiemes: number | null;
  /** Le score calculé à la soumission, avant tout ajustement. */
  scoreCalculeCentiemes: number | null;
  ajustee: boolean;
}

export interface AjustementCalibration {
  id: string;
  evaluationId: string;
  evalue: string;
  scoreAvantCentiemes: number;
  scoreApresCentiemes: number;
  justification: string;
  acteur: string | null;
  le: string;
}

export interface SessionCalibrationResume {
  id: string;
  nom: string;
  campagne: { id: string; nom: string };
  statut: StatutSessionCalibration;
  ouverteLe: string;
  closeLe: string | null;
  evaluations: number;
  ajustements: number;
}

export interface SessionCalibrationDetail extends SessionCalibrationResume {
  ouvertePar: string | null;
  closePar: string | null;
  echelle: { min: number; max: number };
  participants: { userId: string; nom: string }[];
  copies: CopieCalibree[];
  distribution: DistributionCalibration;
  ajustementsDetail: AjustementCalibration[];
  /** Vu des RH : ajuster et clore ; vu d'un participant : rien (`CA-9`). */
  actions: { ajuster: boolean; cloturer: boolean; inclure: boolean };
}

export interface SessionCalibrationCreee {
  session: SessionCalibrationDetail;
  /** Copies des managers réunis laissées hors de la session, par motif (`CA-6`). */
  nonIncluses: { finalisees: number; nonSoumises: number; dejaEnSession: number };
}

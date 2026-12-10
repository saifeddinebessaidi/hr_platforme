import { REFUS_CALIBRATION } from '@hrp/shared';
import type { Traduire } from '@/components/common/ressources';
import { ApiError } from '@/lib/api';

/**
 * Un score en centièmes de point, affiché **sans flottant** (ADR 0001) :
 * « 4,11 » se compose de deux entiers.
 */
export function scoreLisible(centiemes: number | null): string {
  if (centiemes === null) return '—';
  const signe = centiemes < 0 ? '-' : '';
  const absolu = Math.abs(centiemes);
  return `${signe}${String(Math.trunc(absolu / 100))},${String(absolu % 100).padStart(2, '0')}`;
}

/** Un écart signé, toujours précédé de son signe. */
export function ecartLisible(centiemes: number | null): string {
  if (centiemes === null) return '—';
  return centiemes > 0 ? `+${scoreLisible(centiemes)}` : scoreLisible(centiemes);
}

/**
 * « 3,75 » → 375, **par la chaîne et non par un flottant** : `parseFloat`
 * aurait rendu 374,99999 pour certaines saisies. Au plus deux décimales ;
 * toute autre forme rend `null`.
 */
export function centiemesDepuisSaisie(saisie: string): number | null {
  const correspondance = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*$/u.exec(saisie);
  if (!correspondance) return null;
  const entier = Number(correspondance[1]);
  const decimales = (correspondance[2] ?? '').padEnd(2, '0');
  return entier * 100 + Number(decimales);
}

const CLES_REFUS: Readonly<Record<string, string>> = {
  [REFUS_CALIBRATION.VALIDATION_ATTENDUE]: 'refus.validationAttendue',
  [REFUS_CALIBRATION.EN_CALIBRATION]: 'refus.enCalibration',
  [REFUS_CALIBRATION.DEJA_VALIDEE]: 'refus.dejaValidee',
  [REFUS_CALIBRATION.CALIBRATION_DESACTIVEE]: 'refus.calibrationDesactivee',
  [REFUS_CALIBRATION.SESSION_CLOSE]: 'refus.sessionClose',
  [REFUS_CALIBRATION.EVALUATION_FINALISEE]: 'refus.evaluationFinalisee',
  [REFUS_CALIBRATION.EVALUATION_NON_SOUMISE]: 'refus.evaluationNonSoumise',
  [REFUS_CALIBRATION.EVALUATION_HORS_SESSION]: 'refus.evaluationHorsSession',
  [REFUS_CALIBRATION.EVALUATION_DEJA_EN_SESSION]: 'refus.evaluationDejaEnSession',
  [REFUS_CALIBRATION.AUTRE_CAMPAGNE]: 'refus.autreCampagne',
  [REFUS_CALIBRATION.SCORE_HORS_ECHELLE]: 'refus.scoreHorsEchelle',
  [REFUS_CALIBRATION.SCORE_INCHANGE]: 'refus.scoreInchange',
  [REFUS_CALIBRATION.PROPRE_EVALUATION]: 'refus.propreEvaluation',
  [REFUS_CALIBRATION.AUCUNE_EVALUATION]: 'refus.aucuneEvaluation',
  'motif-trop-court': 'refus.motifTropCourt',
};

/** Un refus traduit par son **code**, jamais par le message technique (ADR 0002). */
export function messagesDeRefus(cause: unknown, t: Traduire): string[] {
  if (!(cause instanceof ApiError)) return [t('refus.reseau')];
  const details = cause.details ?? [];
  if (details.length === 0) return [t('refus.inattendu')];
  return details.map((d) => {
    const cle = CLES_REFUS[d.rule];
    if (cle === undefined) return t('refus.inattendu');
    const params: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(d.params ?? {})) {
      // Seules les bornes d'échelle sont des scores ; le minimum d'un motif
      // est un nombre de caractères.
      params[k] =
        d.rule === REFUS_CALIBRATION.SCORE_HORS_ECHELLE && typeof v === 'number'
          ? scoreLisible(v)
          : String(v);
    }
    return t(cle, params);
  });
}

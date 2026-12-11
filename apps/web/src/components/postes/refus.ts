'use client';

import {
  REFUS_DEMANDE_POSTE,
  REFUS_MODELE_POSTE,
  REFUS_POURVOI,
  type ApiErrorDetail,
} from '@hrp/shared';
import { type Traduire } from '@/components/common/ressources';
import { ApiError, RESEAU } from '@/lib/api';

/**
 * Traduction des refus du domaine « postes » (`HRP-107`).
 *
 * Écrit sur le modèle de `employes/commun.ts` (`HRP-039`) et pour la même
 * raison, qui est tout l'objet de `CA-7` :
 *
 *  • un refus se lit par son **code** (`details[].rule`), jamais par le
 *    message technique de l'API (ADR 0002, `HRP-097`) ;
 *  • un refus **désigne un champ** (`details[].field`), et c'est sous ce
 *    champ qu'il s'affiche. Un bandeau « saisie invalide » au-dessus d'un
 *    formulaire de quinze champs laisse chercher lequel — ce que `CA-7`
 *    interdit en demandant que la soumission refusée **désigne** le champ.
 */

/** Refus de l'API, ramené au couple « champ → phrase ». */
export function refusParChamp(cause: unknown, t: Traduire): Record<string, string> {
  if (!(cause instanceof ApiError) || !cause.details) return {};

  const refus: Record<string, string> = {};
  for (const detail of cause.details) {
    const champ = detail.field;
    if (!champ || refus[champ]) continue;
    refus[champ] = phrase(detail, t);
  }
  return refus;
}

/**
 * Message de bandeau, pour ce qui ne se rattache à aucun champ.
 *
 * Une panne réseau, un 403, un conflit d'état : rien de tout cela ne se pose
 * sous une étiquette de formulaire.
 */
export function messageGeneral(cause: unknown, t: Traduire, tErreurs: Traduire): string | null {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');
  if (cause.code === RESEAU) return tErreurs('RESEAU');

  // Un refus déjà posé sous son champ ne se répète pas en haut de l'écran.
  if (cause.details?.some((detail) => detail.field && estDeChamp(detail))) {
    return t('erreurs.corriger');
  }

  const detail = cause.details?.[0];
  return detail?.rule ? phrase(detail, t) : tErreurs(cause.code);
}

/**
 * Ce refus se pose-t-il sous un champ du formulaire ?
 *
 * Les refus de **situation** portent `field: 'statut'` — une demande figée,
 * une transition interdite — et « statut » n'est pas une case qu'on corrige :
 * ils restent en bandeau. Les confondre aurait affiché « cette demande est
 * figée » sous un menu déroulant, où personne ne va le chercher.
 */
function estDeChamp(detail: ApiErrorDetail): boolean {
  return detail.field !== 'statut' && detail.field !== 'acteur';
}

function phrase(detail: Pick<ApiErrorDetail, 'rule' | 'params'>, t: Traduire): string {
  const parametres = detail.params ?? {};
  const statut = String(parametres['statut'] ?? '');

  switch (detail.rule) {
    case REFUS_DEMANDE_POSTE.BUDGET_REQUIS:
      return t('erreurs.budgetRequis');
    case REFUS_DEMANDE_POSTE.BUDGET_INCOHERENT:
      return t('erreurs.budgetIncoherent');
    case REFUS_DEMANDE_POSTE.COMPETENCE_EN_DOUBLE:
      return t('erreurs.competenceEnDouble');
    case REFUS_DEMANDE_POSTE.NIVEAU_HORS_ECHELLE:
      return t('erreurs.niveauHorsEchelle', { maximum: String(parametres['maximum'] ?? '') });
    case REFUS_DEMANDE_POSTE.DEMANDE_FIGEE:
      return t('erreurs.demandeFigee');
    case REFUS_DEMANDE_POSTE.TRANSITION_INTERDITE:
      return t('erreurs.transitionInterdite', { statut: statutLisible(statut, t) });
    case REFUS_DEMANDE_POSTE.OUVERTURE_SANS_VALIDATION:
      return t('erreurs.ouvertureSansValidation');
    case REFUS_DEMANDE_POSTE.PARTIE_PRENANTE:
      return t('erreurs.partiePrenante');
    case REFUS_DEMANDE_POSTE.MOTIF_REQUIS:
      return t('erreurs.motifRequis');
    case REFUS_DEMANDE_POSTE.PAS_SON_ETAPE:
      return t('erreurs.pasSonEtape');
    case REFUS_MODELE_POSTE.MODELE_INDISPONIBLE:
      return t('erreurs.modeleIndisponible');
    // `HRP-115` — quatre refus et non un : ils n'appellent pas la même
    // correction, et « saisie refusée » les aurait tous confondus.
    case REFUS_POURVOI.EMPLOYE_REQUIS:
      return t('erreurs.recruteRequis');
    case REFUS_POURVOI.EMPLOYE_INATTENDU:
      return t('erreurs.recruteInattendu');
    case REFUS_POURVOI.EMPLOYE_INDISPONIBLE:
      return t('erreurs.recruteIndisponible');
    case REFUS_POURVOI.DEJA_RATTACHE:
      return t('erreurs.dejaRattache');
    case REFUS_POURVOI.POSTE_NON_POURVU:
      return t('erreurs.posteNonPourvu');
    default:
      // `CA-7` — à défaut d'une phrase propre, « ce champ est invalide »
      // reste posé **sous le champ** : c'est lui qu'on vient corriger.
      return t('erreurs.saisie');
  }
}

function statutLisible(statut: string, t: Traduire): string {
  return statut === '' ? '' : t(`statuts.${statut.toLowerCase()}`);
}

'use client';

import { REFUS_EMPLOYE, type ApiErrorDetail } from '@hrp/shared';
import { ApiError, RESEAU } from '@/lib/api';
import { type Traduire } from '@/components/common/ressources';

/**
 * Traduction des refus du dossier employé (HRP-039).
 *
 * Deux choses à en retenir, et la seconde est la raison d'être du fichier :
 *
 *  • un refus se lit par son **code** (`details[].rule`), jamais par le
 *    message technique de l'API (`ADR 0002`) ;
 *  • un refus désigne un **champ** (`details[].field`), et c'est sous ce
 *    champ qu'il s'affiche. Un bandeau « saisie invalide » en haut d'un
 *    formulaire de trente champs laisse chercher lequel.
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
  const cible = cause.details?.find((detail) => detail.field);
  if (cible) return t('erreurs.corriger');

  const regle = cause.details?.[0]?.rule;
  return regle ? phrase({ rule: regle }, t) : tErreurs(cause.code);
}

function phrase(detail: Pick<ApiErrorDetail, 'rule' | 'params'>, t: Traduire): string {
  const parametres = detail.params ?? {};

  switch (detail.rule) {
    case REFUS_EMPLOYE.BOUCLE_MANAGER:
      // La chaîne est **nommée** : « relation circulaire détectée » laisserait
      // chercher laquelle sur un organigramme de trois cents personnes.
      return t('erreurs.boucleManager', { chemin: String(parametres['chemin'] ?? '') });
    case REFUS_EMPLOYE.HIERARCHIE_ANORMALE:
      return t('erreurs.hierarchieAnormale');
    case REFUS_EMPLOYE.MANAGER_SOI_MEME:
      return t('erreurs.managerSoiMeme');
    case REFUS_EMPLOYE.MATRICULE_EN_DOUBLE:
      return t('erreurs.matriculeEnDouble');
    case REFUS_EMPLOYE.EMAIL_PRO_EN_DOUBLE:
      return t('erreurs.emailProEnDouble');
    case REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE:
      return t('erreurs.rattachementArchive');
    case REFUS_EMPLOYE.TRANSITION_REFUSEE:
      return t('erreurs.transitionRefusee');
    case REFUS_EMPLOYE.DATE_EMBAUCHE_HORS_BORNES:
      return t('erreurs.dateEmbaucheHorsBornes');
    case REFUS_EMPLOYE.DATE_NAISSANCE_INCOHERENTE:
      return t('erreurs.dateNaissanceIncoherente');
    case REFUS_EMPLOYE.EQUIPE_HORS_DEPARTEMENT:
      return t('erreurs.equipeHorsDepartement');
    case REFUS_EMPLOYE.ROLE_HORS_EQUIPE:
      return t('erreurs.roleHorsEquipe');
    default:
      return t('erreurs.saisie');
  }
}

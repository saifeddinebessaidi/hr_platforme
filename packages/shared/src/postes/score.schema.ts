/**
 * Pondérations de la correspondance interne : entrée et sortie (`HRP-110`).
 *
 * **La somme est exigée par le schéma** (`CA-3`), c'est-à-dire **avant** le
 * service et avant la base — et reposée par un `CHECK` ensuite, parce que
 * l'écran n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-076`,
 * `HRP-084`, `HRP-106`). Un jeu dont la somme ne fait pas cent produirait des
 * scores qu'on ne peut pas expliquer, ce qui est exactement ce que ce ticket
 * existe pour empêcher.
 */

import { z } from 'zod';
import { PONDERATION_TOTALE } from '../performance/modele.schema';
import {
  COMPOSANTES_CORRESPONDANCE,
  etatPonderationsCorrespondance,
  type PonderationsCorrespondance,
} from './score';

/** Un refus par cause : « vide » et « il manque 5 % » ne se corrigent pas pareil. */
export const REFUS_PONDERATIONS_CORRESPONDANCE = {
  SOMME_INVALIDE: 'ponderations-correspondance-somme',
} as const;

const ponderationSchema = z.number().int().min(0).max(PONDERATION_TOTALE);

/**
 * Les quatre pondérations, **toutes exigées**.
 *
 * Un jeu partiel aurait fait de l'absence d'une composante une ambiguïté —
 * « remise à zéro » ou « inchangée » — et c'est la lecture indulgente qu'on
 * aurait retenue (`HRP-024`, `HRP-098`, même engagement).
 */
export const ponderationsCorrespondanceSchema = z
  .object(
    Object.fromEntries(
      COMPOSANTES_CORRESPONDANCE.map((composante) => [composante, ponderationSchema]),
    ) as Record<keyof PonderationsCorrespondance, typeof ponderationSchema>,
  )
  .strict()
  .refine((ponderations) => etatPonderationsCorrespondance(ponderations).complet, {
    message: REFUS_PONDERATIONS_CORRESPONDANCE.SOMME_INVALIDE,
  });

export type PonderationsCorrespondanceInput = z.infer<typeof ponderationsCorrespondanceSchema>;

/**
 * Les pondérations en vigueur, **avec leur provenance**.
 *
 * `parDefaut` dit laquelle des deux situations on regarde : une entreprise
 * qui n'a rien configuré suit les 50/20/20/10 du produit, et l'**absence de
 * configuration est une configuration** (`HRP-067`, même forme). Sans ce
 * drapeau, l'écran de `HRP-111` ne pourrait pas distinguer « nous avons
 * choisi ces chiffres » de « nous n'avons jamais regardé ».
 */
export interface PonderationsCorrespondanceFiche {
  ponderations: PonderationsCorrespondance;
  parDefaut: boolean;
  majLe: string | null;
}

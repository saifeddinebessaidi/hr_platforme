/**
 * Rythme de travail d'un employé (HRP-059).
 *
 * Dans `employes/` et non dans `conges/`, bien que le décompte d'une absence
 * en soit le seul lecteur à ce jour : c'est un champ du **dossier**, au même
 * titre que le site ou le grade, et le ranger avec le module qui s'en sert le
 * premier aurait rendu le dossier dépendant des congés. Le fichier ne dépend
 * d'ailleurs de rien — ce qui est aussi ce qui évite le cycle entre la fiche
 * employé et le décompte, qui le lisent tous deux.
 *
 * **Hors périmètre produit : les horaires et le temps de travail.** La seule
 * question posée ici est « ce jour-là, cette personne aurait-elle travaillé,
 * et combien de demi-journées ? ».
 */

import { z } from 'zod';

/** Jours d'une semaine. Index 0 = lundi, 6 = dimanche (ISO 8601). */
export const JOURS_SEMAINE = 7;

/** Demi-journées d'une journée pleine. L'unité du produit (`HRP-058`). */
export const DEMI_JOURNEES_PAR_JOUR = 2;

/**
 * Demi-journées travaillées pour chaque jour de la semaine, du lundi au
 * dimanche.
 *
 * Des demi-journées et non un booléen par jour : la semaine de quatre jours
 * et demi existe, et un booléen aurait obligé à l'arrondir d'un côté ou de
 * l'autre. `1` se lit **matin** — une convention, mais une convention écrite,
 * sans quoi « poser l'après-midi d'un mercredi à mi-temps » n'aurait pas de
 * réponse.
 */
export type RythmeTravail = readonly number[];

/** Le rythme par défaut : du lundi au vendredi, journées pleines. */
export const RYTHME_COMPLET: RythmeTravail = [2, 2, 2, 2, 2, 0, 0];

/**
 * Un rythme entièrement chômé est **refusé**, pas accepté comme « ne
 * travaille jamais ».
 *
 * Une absence vaudrait alors zéro quelle que soit sa durée, et le dossier
 * consommerait des congés sans jamais entamer son solde. Le cas réel — un
 * contrat suspendu — est un statut, pas un rythme.
 */
export const rythmeTravailSchema = z
  .array(z.int().min(0).max(DEMI_JOURNEES_PAR_JOUR))
  .length(JOURS_SEMAINE)
  .refine(
    (rythme) => rythme.some((demi) => demi > 0),
    'Un rythme de travail compte au moins une demi-journée travaillée.',
  );

/**
 * La copie d'un modèle dans une demande (`HRP-109`, `CA-1`).
 *
 * **Une fonction pure, et un seul auteur de la copie.** L'écran de `HRP-107`
 * pré-remplit son formulaire avec elle, et le serveur l'exécute à la
 * création de la demande : une copie faite au navigateur aurait été la
 * seconde vérité — celle qu'on lit au moment de décider —, et une copie faite
 * au seul serveur aurait laissé le manager soumettre sans avoir vu ce qu'il
 * envoie. C'est l'engagement de `HRP-082` sur le score en direct, repris ici.
 *
 * **Le modèle cède, la saisie l'emporte.** « Le manager ajuste » (`HRP-107`)
 * : tout ce que la saisie porte est gardé tel quel, et le modèle ne remplit
 * que les champs restés vides. L'ordre inverse aurait réécrit, au premier
 * choix de modèle, ce qu'on venait de taper.
 *
 * **La copie est un instantané, pas un lien** (`CA-1`). Rien dans la demande
 * ne pointe vers le contenu vivant du modèle : `modeleId` et `modeleVersion`
 * sont une **provenance**, inscrite pour la traçabilité que la spécification
 * demande, et modifier le modèle ensuite ne touche à rien.
 */

import type { ExigenceCompetence } from '../competences/referentiel';
import type { CreerDemandePosteInput } from './demande.schema';

/** Le contenu d'un modèle, réduit à ce qu'une demande en reprend. */
export interface ContenuModelePoste {
  intitule: string;
  missions: string | null;
  experienceMinAnnees: number | null;
  competences: readonly {
    competenceId: string;
    exigence: ExigenceCompetence;
    niveauMin: number;
  }[];
}

/**
 * Applique un modèle à une saisie, sans jamais écraser ce qui est déjà là.
 *
 * **Une liste vide est une absence, pas une décision** : à la création, le
 * formulaire part sans compétences, et distinguer « je n'ai rien saisi » de
 * « j'ai tout retiré » demanderait un troisième état que personne ne saisit.
 * Le prix, assumé : choisir un modèle après avoir vidé la liste la
 * repeuple — ce qui est le geste qu'on vient de faire.
 */
export function appliquerModelePoste(
  modele: ContenuModelePoste,
  saisie: CreerDemandePosteInput,
): CreerDemandePosteInput {
  return {
    ...saisie,
    intitule: nonVide(saisie.intitule) ?? modele.intitule,
    missions: nonVide(saisie.missions) ?? modele.missions,
    experienceMinAnnees: saisie.experienceMinAnnees ?? modele.experienceMinAnnees,
    competences:
      saisie.competences.length > 0
        ? saisie.competences
        : modele.competences.map((exigence) => ({ ...exigence })),
  };
}

function nonVide(valeur: string | null | undefined): string | null {
  if (valeur === null || valeur === undefined) return null;
  const propre = valeur.trim();
  return propre === '' ? null : propre;
}

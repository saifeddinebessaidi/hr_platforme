import { STATUTS_ANNOTABLES } from '@hrp/shared';
import type { EvaluationWhereInput } from '../generated/prisma/models/Evaluation';
import { STATUT_BASE } from './statuts';

/**
 * Les évaluations qu'un dossier peut **ouvrir** (HRP-081, HRP-088).
 *
 * **Une condition de requête, écrite une fois.** `HRP-081` avait posé que le
 * filtre est dans le `where` — l'évaluation d'autrui n'est pas lue puis
 * refusée, elle n'est pas lue, et c'est ce qui fait le **404**. `HRP-088`
 * ajoute une seconde relation, celle du successeur, et la question « cette
 * évaluation m'est-elle ouverte ? » se pose désormais à quatre endroits : la
 * fiche, le score, la file et l'ajout d'une note. Quatre `where` recopiés
 * auraient fini par ne plus dire la même chose, et le plus permissif des
 * quatre aurait été la fuite.
 *
 * **Deux relations et non une portée** (`HRP-081`, inchangé) : `Evaluation`
 * n'entre pas dans `SCOPED_MODELS`. Une portée `equipe` aurait suivi
 * l'équipe **du jour**, là où `RG-EVA-01` fige l'évaluateur au lancement —
 * et c'est précisément l'écart entre les deux que `RG-EVA-07` arbitre.
 *
 * - **l'évaluateur figé** : la sienne, celle qu'il rédige ;
 * - **le successeur** : le manager du jour, sur une copie **rendue**. Il ne
 *   la rédige pas — la saisie est fermée pour tout le monde dès la
 *   soumission (`etatSaisie`) — il la lit et l'annote (`CA-2`, `CA-6`).
 *   Ouvrir la lecture sans ouvrir l'écriture n'est donc pas un équilibre à
 *   tenir : les deux fenêtres sont disjointes par construction.
 *
 * L'évalué n'y figure jamais : sa propre évaluation lui est fermée
 * (`RG-EVA-02`), et le refus est un **403 consigné** et non un 404
 * (`HRP-085`, `AccesEvaluationService`).
 */
export function ouEvaluationLisible(acteurId: string): EvaluationWhereInput {
  return {
    OR: [
      { evaluatorId: acteurId },
      {
        status: { in: STATUTS_ANNOTABLES.map((statut) => STATUT_BASE[statut]) },
        // Le manager **du jour**, lu sur le dossier de l'évalué : c'est la
        // seule vérité sur « qui est mon responsable » (`RG-EVA-01`), et la
        // recopier sur l'évaluation en aurait fait une seconde, périmée dès
        // la mutation suivante (`HRP-038`, `HRP-087`).
        employee: { managerId: acteurId },
      },
    ],
  };
}

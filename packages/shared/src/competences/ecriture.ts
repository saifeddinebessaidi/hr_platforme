import type { RelationAuDossier } from '../employes/document.schema';
import type { MotifLectureSeuleCompetence } from './competence.schema';
import type { SourceCompetence } from './referentiel';

/**
 * Qui peut écrire la compétence de qui (`HRP-105`, `CA-2`, `CA-3`, `CA-7`).
 *
 * **La relation décide, pas la portée** (`HRP-045`, `HRP-055`, même
 * arbitrage). `employes.competence.renseigner` est accordée à tout le monde
 * en portée `propre` : s'y fier ferait répondre 404 au responsable RH sur le
 * dossier d'autrui, et surtout la portée ne sait pas dire **à quel titre** on
 * ouvre un dossier — or c'est tout le sujet, puisque la source enregistrée
 * dépend précisément de ce titre.
 *
 * La relation est celle de `HRP-045`, **pas une seconde** : « à quel titre
 * j'ouvre ce dossier » est une question déjà posée et déjà résolue, et deux
 * définitions auraient fini par ne pas désigner le même manager. Son `equipe`
 * est l'équipe **directe**, ce qui est exactement ce que `CA-3` appelle « son
 * manager ».
 */

/**
 * La source à inscrire, déduite de la relation et **jamais reçue du client**.
 *
 * Un client qui pourrait s'annoncer « MANAGER » transformerait une
 * auto-déclaration en validation, c'est-à-dire exactement ce que `CA-3`
 * existe pour distinguer.
 *
 * L'ordre suit celui de `HRP-045`, du plus large au plus étroit : un
 * responsable RH qui est aussi manager inscrit « RH ». C'est le titre le plus
 * fort qui décrit le mieux ce qui s'est passé, et surtout ses droits ne
 * doivent pas se restreindre selon la personne consultée.
 */
export function sourcePour(relation: RelationAuDossier): SourceCompetence | null {
  switch (relation) {
    case 'tous':
      return 'RH';
    case 'equipe':
      return 'MANAGER';
    case 'propre':
      return 'EMPLOYE';
    case 'aucune':
      return null;
  }
}

/** L'état d'une ligne existante, pour décider si elle se réécrit. */
export interface LigneExistante {
  readonly source: SourceCompetence;
  readonly confirmeeParUnManager: boolean;
}

export interface VerdictEcriture {
  autorise: boolean;
  motif: MotifLectureSeuleCompetence | null;
}

/**
 * `CA-7` : l'employé déclare, **mais ne retouche pas un niveau validé par son
 * manager**.
 *
 * La règle est posée sur la **confirmation** et non sur la source : une ligne
 * que l'employé a déclarée puis que son manager a confirmée garde la source
 * `EMPLOYE` — c'est bien lui qui l'a déclarée, et `CA-3` demande que les deux
 * faits restent lisibles. Tester la source aurait donc laissé l'employé
 * réécrire exactement la ligne que son manager venait de valider.
 *
 * Un manager ou les RH réécrivent sans condition : défaire une confirmation
 * est leur geste, et le leur interdire aurait figé une erreur pour toujours.
 */
export function peutEcrire(
  relation: RelationAuDossier,
  existante: LigneExistante | null,
): VerdictEcriture {
  if (relation === 'aucune') return { autorise: false, motif: 'DROIT_MANQUANT' };
  if (relation === 'tous' || relation === 'equipe') return { autorise: true, motif: null };

  // Reste le titulaire, et lui seul.
  if (existante?.confirmeeParUnManager === true) {
    return { autorise: false, motif: 'CONFIRMEE_PAR_MANAGER' };
  }
  return { autorise: true, motif: null };
}

/**
 * Qui peut **confirmer** une déclaration (`CA-3`).
 *
 * Jamais le titulaire : confirmer sa propre déclaration ne confirme rien, et
 * ferait apparaître dans une décision de mobilité une validation qui n'a
 * demandé l'avis de personne (`HRP-085`, `HRP-063`, même famille de refus).
 */
export function peutConfirmer(relation: RelationAuDossier): boolean {
  return relation === 'tous' || relation === 'equipe';
}

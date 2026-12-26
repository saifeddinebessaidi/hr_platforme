import type { RelationAuDossier } from '../employes/document.schema';
import type { MotifLectureSeuleCompetence } from './competence.schema';
import type { SourceCompetence } from './referentiel';

/**
 * Qui peut écrire la compétence de qui (`HRP-105`, `CA-2`, `CA-3`, `CA-7`).
 *
 * **La relation décide, pas la portée** (`HRP-045`, `HRP-055`, même
 * arbitrage) : la portée ne sait pas dire **à quel titre** on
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

export interface VerdictEcriture {
  autorise: boolean;
  motif: MotifLectureSeuleCompetence | null;
}

/**
 * Seuls le manager direct et les RH écrivent. L'employé consulte ses
 * compétences, il n'en déclare plus : décision de décembre 2026, qui l'emporte
 * sur `CA-7`. Les lignes déclarées avant gardent leur source `EMPLOYE`.
 */
export function peutEcrire(relation: RelationAuDossier): VerdictEcriture {
  if (relation === 'aucune') return { autorise: false, motif: 'DROIT_MANQUANT' };
  if (relation === 'tous' || relation === 'equipe') return { autorise: true, motif: null };

  // Reste le titulaire : il lit, il n'écrit pas (retour de test, décembre 2026).
  return { autorise: false, motif: 'DROIT_MANQUANT' };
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

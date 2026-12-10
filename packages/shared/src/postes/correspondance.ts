/**
 * Couverture des compétences d'un poste par un dossier (`HRP-107`, `CA-3`).
 *
 * **Écrit ici et non dans `HRP-110`, mais écrit pour `HRP-110`.** L'aperçu de
 * faisabilité interne a besoin de la question « ce dossier couvre-t-il les
 * exigences, et dans quelle mesure ? », qui est la **première composante** du
 * score explicable de `HRP-110` — celle qui pèse la moitié. L'écrire deux
 * fois aurait produit deux réponses : l'aperçu annonçant huit candidats, la
 * correspondance détaillée en classant six, sans que personne sache laquelle
 * croire. `HRP-110` ajoutera les trois autres composantes et les pondérations
 * **par-dessus** cette fonction, sans la réécrire.
 *
 * **La règle de niveau partiel est celle de `HRP-110`**, prise au mot :
 * `min(niveau_detenu / niveau_requis, 1)`. Un employé de niveau 2 sur une
 * exigence de niveau 3 ne compte ni pour zéro — il sait faire une partie du
 * travail — ni pour un, et l'écart est **dit** plutôt que fondu dans un
 * chiffre (`CA-5` de `HRP-110`).
 *
 * **Arithmétique entière de bout en bout** (ADR 0001, `HRP-083`) : la
 * couverture voyage en **centièmes de pour cent**, comme les pondérations
 * d'une grille d'évaluation (`HRP-075`). Un seuil comparé en flottant aurait
 * fait passer ou refuser un candidat à 69,999 %.
 */

import { arrondirDivision } from '../calculs/arrondi';
import type { ExigenceCompetence } from '../competences/referentiel';

/** Une exigence du poste, réduite à ce que la couverture regarde. */
export interface ExigencePourCorrespondance {
  competenceId: string;
  exigence: ExigenceCompetence;
  niveauMin: number;
}

/** Une compétence détenue, réduite à ce que la couverture regarde. */
export interface CompetencePourCorrespondance {
  competenceId: string;
  niveau: number;
}

/** Un écart de niveau, **nommé** et non fondu dans le score (`HRP-110`). */
export interface EcartNiveau {
  competenceId: string;
  niveauRequis: number;
  niveauDetenu: number;
}

export interface CouvertureCompetences {
  /**
   * Couverture des exigences **requises**, en centièmes de pour cent, ou
   * `null` quand le poste n'exige rien.
   *
   * **Rien d'exigé n'est pas tout le monde** (`HRP-083`, `HRP-092`, même
   * famille) : un formulaire encore vide annoncerait sinon que l'entreprise
   * entière convient, ce qui est le contraire d'une aide à la décision.
   */
  couvertureCentiemes: number | null;
  competencesPresentes: readonly string[];
  competencesManquantes: readonly string[];
  ecartsNiveau: readonly EcartNiveau[];
}

/**
 * Le seuil de l'aperçu : **70 %**, en centièmes de pour cent (`CA-3`).
 *
 * Une **constante** et non un réglage d'entreprise (`HRP-046`, `HRP-066`,
 * même arbitrage) : aucun critère n'en demande le paramétrage, et une table
 * sans écran est une promesse vide.
 */
export const SEUIL_CANDIDAT_INTERNE_CENTIEMES = 7000;

/**
 * Dans quelle mesure ce dossier couvre-t-il les exigences du poste ?
 *
 * **Les souhaitées n'entrent pas dans la couverture** — écart assumé avec la
 * lettre de `CA-3`, qui dit « des exigences ». Les compter à égalité aurait
 * contredit `HRP-110`, qui leur donne 20 % quand les requises en valent 50 :
 * un candidat qui remplit toutes les requises **correspond** au poste, et le
 * faire tomber sous le seuil parce qu'il lui manque un « souhaité » aurait
 * fait de l'aperçu un compteur de profils parfaits. Elles sont rendues à
 * part, pour que `HRP-110` les pondère sans rien recalculer.
 */
export function couvertureCompetences(
  exigences: readonly ExigencePourCorrespondance[],
  detenues: readonly CompetencePourCorrespondance[],
): CouvertureCompetences {
  const niveaux = new Map(
    detenues.map((competence) => [competence.competenceId, competence.niveau]),
  );
  const requises = exigences.filter((exigence) => exigence.exigence === 'REQUISE');

  const presentes: string[] = [];
  const manquantes: string[] = [];
  const ecarts: EcartNiveau[] = [];
  let acquis = 0;

  for (const exigence of exigences) {
    const detenu = niveaux.get(exigence.competenceId);

    if (detenu === undefined) {
      manquantes.push(exigence.competenceId);
      continue;
    }

    presentes.push(exigence.competenceId);
    if (detenu < exigence.niveauMin) {
      ecarts.push({
        competenceId: exigence.competenceId,
        niveauRequis: exigence.niveauMin,
        niveauDetenu: detenu,
      });
    }

    // Seules les requises portent la couverture ; les souhaitées sont
    // rendues (présentes, écarts) sans peser sur le seuil.
    if (exigence.exigence !== 'REQUISE') continue;

    /*
     * `min(detenu / requis, 1)`, en **dix-millièmes** pour rester entier.
     * Un niveau minimal nul n'existe pas (`CHECK min_level >= 1`), mais la
     * division est gardée : une fonction pure ne suppose pas sa base.
     */
    acquis +=
      exigence.niveauMin <= 0
        ? PLEIN
        : Math.min(arrondirDivision(detenu * PLEIN, exigence.niveauMin), PLEIN);
  }

  return {
    couvertureCentiemes: requises.length === 0 ? null : arrondirDivision(acquis, requises.length),
    competencesPresentes: presentes,
    competencesManquantes: manquantes,
    ecartsNiveau: ecarts,
  };
}

/** Ce dossier franchit-il le seuil de l'aperçu (`CA-3`) ? */
export function estCandidatInterne(couverture: CouvertureCompetences): boolean {
  return (
    couverture.couvertureCentiemes !== null &&
    couverture.couvertureCentiemes >= SEUIL_CANDIDAT_INTERNE_CENTIEMES
  );
}

/** Cent pour cent, en centièmes de pour cent. */
const PLEIN = 10_000;

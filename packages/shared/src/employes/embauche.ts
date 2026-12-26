/**
 * Date d'embauche saisie à la main : une date passée est admise — on reprend
 * aussi à la main des personnes recrutées il y a des années, et leur vraie
 * date fait leur ancienneté, donc leurs congés. Le plafond est la fin de
 * l'année suivante ; le plancher n'écarte qu'une année mal saisie.
 */
export const EMBAUCHE_PLANCHER = '1950-01-01';

export interface BornesEmbauche {
  min: string;
  max: string;
}

export function bornesEmbauche(aujourdhui: string): BornesEmbauche {
  const annee = Number(aujourdhui.slice(0, 4));
  return { min: EMBAUCHE_PLANCHER, max: `${String(annee + 1)}-12-31` };
}

export function dateEmbaucheAdmise(date: string, aujourdhui: string): boolean {
  const { min, max } = bornesEmbauche(aujourdhui);
  return date >= min && date <= max;
}

/** Âge minimal à l'embauche : il écarte surtout une année mal saisie. */
export const AGE_MINIMAL_EMBAUCHE = 16;

/** La personne a-t-elle l'âge requis le jour de son embauche ? */
export function naissanceCoherente(naissance: string, embauche: string): boolean {
  const annee = Number(embauche.slice(0, 4)) - AGE_MINIMAL_EMBAUCHE;
  return naissance >= '1900-01-01' && naissance <= `${String(annee)}${embauche.slice(4)}`;
}

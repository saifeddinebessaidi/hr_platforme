/**
 * Dates civiles du sélecteur : toujours `AAAA-MM-JJ`, sans fuseau. Tout calcul
 * passe par UTC, pour qu'un changement d'heure ne décale jamais un jour.
 */

const JOUR_MS = 86_400_000;

export function versIso(annee: number, mois: number, jour: number): string | null {
  if (annee < 1900 || annee > 2199) return null;
  const date = new Date(Date.UTC(annee, mois - 1, jour));
  const existe = date.getUTCMonth() === mois - 1 && date.getUTCDate() === jour;
  return existe ? date.toISOString().slice(0, 10) : null;
}

/** Lit `25/12/2026`, `25-12-2026`, `25122026` ou `2026-12-25`. `null` : pas une date. */
export function lireDate(texte: string): string | null {
  const saisie = texte.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(saisie);
  if (iso) return versIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const fr =
    /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})$/.exec(saisie) ??
    /^(\d{2})(\d{2})(\d{4})$/.exec(saisie);
  return fr ? versIso(Number(fr[3]), Number(fr[2]), Number(fr[1])) : null;
}

export function ajouterJours(iso: string, jours: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + jours * JOUR_MS).toISOString().slice(0, 10);
}

/** Même jour, `mois` plus loin, ramené au dernier jour quand il n'existe pas. */
export function decalerMois(iso: string, mois: number): string {
  const [annee = 0, moisCourant = 1, jour = 1] = iso.split('-').map(Number);
  const dernier = new Date(Date.UTC(annee, moisCourant + mois, 0));
  dernier.setUTCDate(Math.min(jour, dernier.getUTCDate()));
  return dernier.toISOString().slice(0, 10);
}

/** Les semaines du mois, lundi d'abord, complétées par les jours voisins. */
export function semainesDuMois(mois: string): string[][] {
  const premier = `${mois}-01`;
  const rang = (new Date(`${premier}T00:00:00Z`).getUTCDay() + 6) % 7;
  let jour = ajouterJours(premier, -rang);
  const semaines: string[][] = [];
  do {
    semaines.push(Array.from({ length: 7 }, (_, index) => ajouterJours(jour, index)));
    jour = ajouterJours(jour, 7);
  } while (jour.startsWith(mois));
  return semaines;
}

/** Aujourd'hui sur le poste de l'utilisateur. */
export function aujourdhui(): string {
  const date = new Date();
  const deux = (n: number): string => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${deux(date.getMonth() + 1)}-${deux(date.getDate())}`;
}

export function borner(iso: string, min?: string, max?: string): string {
  if (min && iso < min) return min;
  if (max && iso > max) return max;
  return iso;
}

/**
 * Arithmétique de mois pour les calendriers de l'écran des congés.
 *
 * Tout est en **dates civiles** `AAAA-MM-JJ` calculées en UTC : une date de
 * congé est un jour et non un instant (`HRP-059`), et un calcul en heure
 * locale décalerait une case autour d'un changement d'heure.
 */

export interface CaseJour {
  date: string;
  dansLeMois: boolean;
}

const MOIS = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function moisValide(mois: string | null | undefined): mois is string {
  return typeof mois === 'string' && MOIS.test(mois);
}

function versIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function premierDuMois(mois: string): Date {
  const [annee, numero] = mois.split('-').map(Number);
  return new Date(Date.UTC(annee ?? 1970, (numero ?? 1) - 1, 1));
}

/** Le mois du jour, selon le poste — c'est celui qu'on veut voir en entrant. */
export function moisDuJour(maintenant: Date = new Date()): string {
  return `${String(maintenant.getFullYear())}-${String(maintenant.getMonth() + 1).padStart(2, '0')}`;
}

/** La date du jour `AAAA-MM-JJ`, selon le poste. */
export function jourDuJour(maintenant: Date = new Date()): string {
  return `${moisDuJour(maintenant)}-${String(maintenant.getDate()).padStart(2, '0')}`;
}

export function decalerMois(mois: string, decalage: number): string {
  const date = premierDuMois(mois);
  date.setUTCMonth(date.getUTCMonth() + decalage);
  return versIso(date).slice(0, 7);
}

/**
 * Les semaines affichées pour un mois : du lundi qui précède le 1ᵉʳ au
 * dimanche qui suit le dernier jour, par rangées de sept.
 */
export function semainesDuMois(mois: string): CaseJour[][] {
  const debut = premierDuMois(mois);
  const fin = new Date(debut);
  fin.setUTCMonth(fin.getUTCMonth() + 1);
  fin.setUTCDate(0);

  // Lundi = 0 : `getUTCDay` compte depuis dimanche.
  const curseur = new Date(debut);
  curseur.setUTCDate(curseur.getUTCDate() - ((debut.getUTCDay() + 6) % 7));
  const dernier = new Date(fin);
  dernier.setUTCDate(dernier.getUTCDate() + ((7 - fin.getUTCDay()) % 7));

  const semaines: CaseJour[][] = [];
  while (curseur <= dernier) {
    const semaine: CaseJour[] = [];
    for (let i = 0; i < 7; i += 1) {
      semaine.push({ date: versIso(curseur), dansLeMois: versIso(curseur).startsWith(mois) });
      curseur.setUTCDate(curseur.getUTCDate() + 1);
    }
    semaines.push(semaine);
  }
  return semaines;
}

/** Une absence couvre-t-elle ce jour ? Bornes incluses des deux côtés. */
export function couvre(absence: { debut: string; fin: string }, date: string): boolean {
  return absence.debut <= date && date <= absence.fin;
}

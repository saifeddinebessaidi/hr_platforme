/**
 * Arithmétique des **jours civils** (`HRP-112`).
 *
 * Une date civile est un jour, jamais un instant (`HRP-059`) : du 5 au
 * 9 janvier il y a cinq jours partout dans le monde, et le fuseau n'entre
 * dans aucun calcul d'ici. Tout y voyage en `AAAA-MM-JJ`, se compare par
 * ordre lexicographique et se décale en UTC — la seule convention qui ne
 * fasse pas sauter une heure deux fois l'an.
 *
 * Ce fichier existe pour la raison qui a fait naître `arrondi.ts`
 * (`HRP-095`) : `decalerDeJours` vivait dans les congés depuis `HRP-061`, et
 * la mobilité interne a eu besoin du même décalage. L'y laisser aurait fait
 * dépendre le domaine des postes de celui des absences pour une addition —
 * exactement ce que `HRP-106` a refusé en sortant le moteur de circuits des
 * congés. Il n'y a donc pas deux décalages, il y en a un, et il a changé de
 * maison.
 */

/** Une date civile décalée de `jours`, en UTC. Même convention partout. */
export function decalerDeJours(date: string, jours: number): string {
  const [annee, mois, jour] = date.split('-').map(Number);
  const base = Date.UTC(annee ?? 0, (mois ?? 1) - 1, jour ?? 1);
  return new Date(base + jours * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Une date civile décalée de `mois`, **le quantième conservé ou ramené à la
 * fin du mois**.
 *
 * Le 31 janvier plus un mois est le 28 février, pas le 3 mars : ajouter des
 * mois à `Date` déborde sur le mois suivant, et c'est ce débordement qui
 * ferait dire à un écran qu'un salarié embauché un 31 devient éligible le
 * 1er. La règle choisie est celle que lit un contrat de travail — « douze
 * mois d'ancienneté », comptés de quantième à quantième.
 */
export function ajouterMois(date: string, mois: number): string {
  const [annee, moisDeBase, jour] = date.split('-').map(Number) as [number, number, number];

  const total = annee * 12 + (moisDeBase - 1) + mois;
  const anneeCible = Math.floor(total / 12);
  const moisCible = total - anneeCible * 12;

  // Le dernier jour du mois visé : le jour 0 du mois suivant, en UTC.
  const dernierJour = new Date(Date.UTC(anneeCible, moisCible + 1, 0)).getUTCDate();
  const jourCible = Math.min(jour, dernierJour);

  return new Date(Date.UTC(anneeCible, moisCible, jourCible)).toISOString().slice(0, 10);
}

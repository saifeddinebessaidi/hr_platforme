/**
 * Jeu de données d'organigramme, reproductible (HRP-053, `CA-6`).
 *
 * Deux mille dossiers sur six niveaux, **à graine fixe** : deux exécutions du
 * test de performance décrivent la même organisation, sinon un seuil franchi
 * un jour sur deux ne dirait rien — ni une régression, ni le hasard d'un
 * arbre plus profond.
 *
 * Générateur **sans dépendance** : le poste est hors ligne (ADR 0003), et une
 * suite pseudo-aléatoire de quelques lignes suffit. `mulberry32` est
 * déterministe, rapide, et sa qualité statistique n'a aucune importance ici —
 * on veut une forme plausible, pas du bruit cryptographique.
 *
 * Les identifiants sont **dérivés du rang** et non tirés au sort : ils sont
 * donc stables d'une exécution à l'autre, ce qui permet de viser un nœud
 * précis dans une assertion.
 */

/** Niveaux de hiérarchie, racine comprise (`CA-6`). */
export const NIVEAUX_JEU = 6;

/** Effectif visé par `NFR-PER-02`. */
export const EFFECTIF_JEU = 2000;

/** Graine par défaut. Changer cette valeur change le jeu : c'est le but. */
export const GRAINE_JEU = 20_531;

export interface EmployeGenere {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  jobTitle: string;
  managerId: string | null;
  /** Rang dans la hiérarchie, 0 pour une racine. */
  niveau: number;
}

export interface JeuHierarchie {
  employes: EmployeGenere[];
  /** Les employés groupés par niveau, dans l'ordre d'insertion possible. */
  parNiveau: EmployeGenere[][];
}

/** Suite pseudo-aléatoire déterministe. */
function mulberry32(graine: number): () => number {
  let etat = graine >>> 0;

  return () => {
    etat = (etat + 0x6d2b79f5) >>> 0;
    let valeur = Math.imul(etat ^ (etat >>> 15), 1 | etat);
    valeur = (valeur + Math.imul(valeur ^ (valeur >>> 7), 61 | valeur)) ^ valeur;
    return ((valeur ^ (valeur >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Identifiant stable pour un rang donné.
 *
 * Forme d'un UUID v7 : la colonne est typée `uuid`, et un identifiant lisible
 * aide à lire une assertion qui échoue.
 */
function identifiant(rang: number): string {
  const suffixe = rang.toString(16).padStart(12, '0');
  return `01940000-0000-7000-8000-${suffixe}`;
}

/**
 * Une hiérarchie plausible : peu de racines, un éventail qui s'élargit, des
 * feuilles en majorité.
 *
 * La répartition n'est pas uniforme — une organisation réelle ne l'est pas,
 * et un arbre parfaitement équilibré masquerait justement le cas qui coûte :
 * la branche large.
 */
export function genererHierarchie(
  effectif: number = EFFECTIF_JEU,
  niveaux: number = NIVEAUX_JEU,
  graine: number = GRAINE_JEU,
): JeuHierarchie {
  const tirer = mulberry32(graine);
  const parNiveau: EmployeGenere[][] = Array.from({ length: niveaux }, () => []);
  const employes: EmployeGenere[] = [];

  const ajouter = (niveau: number, manager: EmployeGenere | null): EmployeGenere => {
    const rang = employes.length;
    const employe: EmployeGenere = {
      id: identifiant(rang),
      employeeNumber: `PERF-${String(rang).padStart(5, '0')}`,
      firstName: `Prénom${String(rang)}`,
      lastName: `Nom${String(rang)}`,
      workEmail: `perf${String(rang)}@a.tn`,
      jobTitle: niveau === 0 ? 'Direction' : `Poste niveau ${String(niveau)}`,
      managerId: manager?.id ?? null,
      niveau,
    };

    employes.push(employe);
    parNiveau[niveau]?.push(employe);
    return employe;
  };

  // Trois racines : `RG-ORG-03` autorise plusieurs sommets, et c'est le cas
  // qu'un arbre à racine unique ne couvrirait pas.
  for (let index = 0; index < 3; index += 1) ajouter(0, null);

  let niveau = 1;
  while (employes.length < effectif && niveau < niveaux) {
    const parents = parNiveau[niveau - 1] ?? [];

    for (const parent of parents) {
      if (employes.length >= effectif) break;

      // Éventail de 2 à 7 : une branche large existe, et c'est celle qui
      // coûte au dépliage comme au rendu.
      const enfants = 2 + Math.floor(tirer() * 6);
      for (let index = 0; index < enfants && employes.length < effectif; index += 1) {
        ajouter(niveau, parent);
      }
    }

    niveau += 1;
  }

  // Le compte doit être exact : le dernier niveau absorbe le reste, faute de
  // quoi « 2 000 employés » serait une approximation et le seuil, négociable.
  let dernier = niveaux - 1;
  while (employes.length < effectif) {
    const parents = parNiveau[dernier - 1] ?? [];
    const parent = parents[employes.length % Math.max(1, parents.length)] ?? null;
    ajouter(dernier, parent);
    if (parents.length === 0) dernier = Math.max(1, dernier - 1);
  }

  return { employes, parNiveau };
}

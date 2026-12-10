/**
 * Hiérarchies : chaîne d'ancêtres et détection de boucle.
 *
 * **Une seule détection de boucle pour tout le produit.** Elle sert la
 * hiérarchie des départements (`HRP-033`, CA-1) et le lien manager
 * (`HRP-037`, `RG-EMP-02`) — deux arbres différents, une seule règle. C'est
 * ce que `HRP-033` annonçait, et la raison pour laquelle ce module ne connaît
 * ni département ni employé : seulement des identifiants et des parents.
 *
 * Écrit comme des **fonctions pures**, pour la même raison que
 * `tenant-scope.ts` et `scope-condition.ts` : une règle d'intégrité doit
 * pouvoir s'éprouver cas par cas, sans base. Les dix niveaux que demande
 * `HRP-037` se montent alors en une boucle de test, et non en dix insertions.
 */

/** Table `enfant → parent`. `null` désigne une racine. */
export type Parents = ReadonlyMap<string, string | null>;

/**
 * Profondeur au-delà de laquelle une chaîne est tenue pour **anormale**
 * (`HRP-037`).
 *
 * Ce n'est pas une limite fonctionnelle — aucune PME n'a cinquante niveaux de
 * management — mais un garde-fou : une chaîne plus longue signale une donnée
 * corrompue, pas une organisation ambitieuse. La traiter comme telle vaut
 * mieux que de la parcourir.
 */
export const PROFONDEUR_MAX = 50;

/** Ce qu'une remontée de chaîne rapporte. */
export interface Remontee {
  /** Ancêtres, du parent immédiat vers la racine. */
  chaine: string[];
  /** La remontée a-t-elle été arrêtée par `PROFONDEUR_MAX` ? */
  tronquee: boolean;
}

/**
 * Chaîne des ancêtres de `depart`, du parent immédiat vers la racine.
 *
 * S'arrête sur un identifiant déjà vu : les données peuvent porter une boucle
 * qu'un import brutal ou une migration auraient laissée, et une fonction
 * d'intégrité ne doit pas être ce qui fait tourner le serveur en rond. Le
 * nœud qui referme la boucle figure dans le résultat, une seule fois.
 */
export function ancetres(parents: Parents, depart: string): string[] {
  return remonter(parents, depart).chaine;
}

/**
 * Même remontée, en disant si elle a été **tronquée** par la profondeur
 * maximale.
 *
 * Deux sorties distinctes et non un tableau plus court : « cet employé n'a pas
 * d'autre ancêtre » et « on a cessé de chercher » ne s'interprètent pas
 * pareil. La seconde est une anomalie de données, que l'appelant doit pouvoir
 * refuser au lieu de conclure qu'il n'y a pas de boucle.
 */
export function remonter(
  parents: Parents,
  depart: string,
  profondeurMax: number = PROFONDEUR_MAX,
): Remontee {
  const chaine: string[] = [];
  const vus = new Set<string>([depart]);

  let courant = parents.get(depart) ?? null;
  while (courant !== null && !vus.has(courant)) {
    if (chaine.length >= profondeurMax) return { chaine, tronquee: true };
    chaine.push(courant);
    vus.add(courant);
    courant = parents.get(courant) ?? null;
  }

  return { chaine, tronquee: false };
}

/**
 * Rattacher `id` sous `nouveauParentId` refermerait-il la hiérarchie sur
 * elle-même ?
 *
 * Trois cas ferment : le parent est le département lui-même, le parent est
 * l'un de ses descendants — donc le département figure parmi les ancêtres du
 * parent — ou, en remontant, on retombe sur le département.
 *
 * `parents` décrit l'état **avant** le changement : c'est ce que la base
 * contient au moment où l'on décide.
 */
export function creeraitUneBoucle(
  parents: Parents,
  id: string,
  nouveauParentId: string | null,
): boolean {
  return cheminDeBoucle(parents, id, nouveauParentId).chemin !== null;
}

/**
 * Chemin de la boucle que `nouveauParentId` refermerait, ou `null`.
 *
 * Rend le **chemin** et non un booléen, parce que le refus doit nommer la
 * boucle (`HRP-037`, CA-1) : « B ne peut pas devenir le manager de A, car A
 * est déjà le manager de B » se construit à partir de cette liste, et
 * « relation circulaire détectée » n'aide personne à corriger. Le chemin part
 * du parent proposé et se termine sur `id`, dans l'ordre où on le lit à voix
 * haute.
 *
 * `tronquee` remonte telle quelle : une chaîne anormalement longue n'est pas
 * une absence de boucle, et l'appelant doit la refuser.
 */
export function cheminDeBoucle(
  parents: Parents,
  id: string,
  nouveauParentId: string | null,
  profondeurMax: number = PROFONDEUR_MAX,
): { chemin: string[] | null; tronquee: boolean } {
  if (nouveauParentId === null) return { chemin: null, tronquee: false };
  if (nouveauParentId === id) return { chemin: [id], tronquee: false };

  const { chaine, tronquee } = remonter(parents, nouveauParentId, profondeurMax);
  const position = chaine.indexOf(id);
  if (position === -1) return { chemin: null, tronquee };

  return { chemin: [nouveauParentId, ...chaine.slice(0, position + 1)], tronquee };
}

/** Construit la table `enfant → parent` à partir des lignes lues en base. */
export function tableDesParents(
  lignes: readonly { id: string; parentId: string | null }[],
): Parents {
  return new Map(lignes.map((ligne) => [ligne.id, ligne.parentId]));
}

/**
 * La branche d'un nœud : lui-même et tous ses descendants (`HRP-119`,
 * `CA-6`).
 *
 * **Ici, et non dans le module qui s'en sert** : ce fichier est déjà l'auteur
 * unique du parcours d'un arbre pour tout le produit — départements et lien
 * manager sont deux arbres et c'est la même règle (`HRP-033`, `HRP-037`), et
 * une seconde traversée écrite dans les primes aurait fini par ne pas
 * s'arrêter au même endroit sur un cycle.
 *
 * Le parcours est **borné par `profondeurMax`** et protégé par l'ensemble
 * des nœuds déjà vus : un cycle en base — que le refus de boucle rend
 * improbable sans le rendre impossible — ne doit pas faire tourner une
 * lecture de budget indéfiniment (`HRP-050`, même précaution).
 */
export function descendants(
  parents: Parents,
  racine: string,
  profondeurMax: number = PROFONDEUR_MAX,
): string[] {
  const enfants = new Map<string, string[]>();
  for (const [id, parent] of parents) {
    if (parent === null) continue;
    const fratrie = enfants.get(parent);
    if (fratrie) fratrie.push(id);
    else enfants.set(parent, [id]);
  }

  const branche: string[] = [];
  const vus = new Set<string>();
  let niveau: string[] = [racine];

  for (let profondeur = 0; profondeur <= profondeurMax && niveau.length > 0; profondeur += 1) {
    const suivant: string[] = [];
    for (const id of niveau) {
      if (vus.has(id)) continue;
      vus.add(id);
      branche.push(id);
      suivant.push(...(enfants.get(id) ?? []));
    }
    niveau = suivant;
  }

  return branche;
}

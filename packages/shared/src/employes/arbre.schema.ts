/**
 * Organigramme — vue arbre (HRP-050, écran `EMP-ORG-002`).
 *
 * Même source que la vue tableau (`RG-ORG-01`) : les liens `manager_id`, lus
 * à l'instant où on les demande. Ce que l'arbre ajoute, c'est une **forme** —
 * et trois exigences que cette forme impose :
 *
 *  • **plusieurs racines** (`RG-ORG-03`) : une entreprise à deux fondateurs
 *    n'a pas de sommet unique, et un import incomplet en produit
 *    temporairement plusieurs. Supposer une racine unique rendrait l'écran
 *    vide dans les deux cas ;
 *  • **un chargement par niveaux** : deux mille dossiers ne descendent pas
 *    d'un coup (`NFR-PER-02`) ;
 *  • **un cycle ne doit pas faire tourner le serveur en rond** (`CA-7`). Il
 *    est refusé à l'écriture (`HRP-037`), mais une reprise de données peut en
 *    laisser un, et c'est précisément quand les données sont anormales qu'on
 *    vient regarder l'organigramme.
 */

import { z } from 'zod';
import { employeStatutSchema, type EmployeStatut } from './employe.schema';

// ---------------------------------------------------------------------------
// Bornes
// ---------------------------------------------------------------------------

/** Niveaux rendus par défaut : la racine et ses collaborateurs (`CA-1`). */
export const PROFONDEUR_ARBRE_DEFAUT = 2;

/**
 * Profondeur maximale d'un appel.
 *
 * Même borne que le refus de boucle (`HRP-037`) : au-delà, la chaîne est
 * anormale, et continuer à descendre coûterait sans rien apprendre.
 */
export const PROFONDEUR_ARBRE_MAX = 50;

/**
 * Collaborateurs affichés avant repli (`CA-5`).
 *
 * Quarante noms dépliés d'un coup rendent la branche illisible et poussent
 * tout le reste hors de l'écran. Dix suffisent à reconnaître une équipe ; le
 * reste s'ouvre à la demande.
 */
export const ENFANTS_AVANT_REPLI = 10;

// ---------------------------------------------------------------------------
// Contrat
// ---------------------------------------------------------------------------

export const arbreQuerySchema = z.object({
  /**
   * Nœud de départ. Absent : **toutes les racines** — les employés sans
   * manager (`RG-ORG-03`).
   */
  racine: z.uuid().optional(),
  /**
   * N'afficher qu'une branche : celle d'un département (`HRP-051`, CA-3).
   *
   * La racine devient alors le **responsable du département** quand il est
   * désigné ; à défaut, les employés du département dont le manager est
   * ailleurs — ce sont les points d'entrée réels de la branche, et les
   * inventer autrement donnerait un arbre sans sommet.
   */
  departementId: z.uuid().optional(),
  /**
   * Statut recherché (`HRP-052`, CA-1).
   *
   * Le filtre de statut est le seul de la vue tableau qui s'applique **de la
   * même façon** dans l'arbre : il décrit une population, pas un découpage.
   * Absent, les partis sont masqués, comme dans le tableau — et comme lui,
   * un statut demandé **remplace** ce masquage plutôt que de s'y ajouter.
   *
   * Conséquence à ne pas perdre de vue : filtrer une population dans un
   * arbre en détache des branches. Les points d'entrée sont donc recalculés
   * sur la population filtrée — « est racine celui dont le manager n'en fait
   * pas partie » —, faute de quoi l'écran se viderait exactement quand on
   * resserre la sélection.
   */
  statut: employeStatutSchema.optional(),
  profondeur: z.coerce
    .number()
    .int()
    .min(1)
    .max(PROFONDEUR_ARBRE_MAX)
    .default(PROFONDEUR_ARBRE_DEFAUT),
});

export type ArbreQuery = z.infer<typeof arbreQuerySchema>;

/** Une ligne telle que la requête récursive la rend, avant mise en forme. */
export interface LigneArbre {
  id: string;
  managerId: string | null;
  prenom: string;
  nom: string;
  poste: string;
  departementId: string;
  siteId: string;
  statut: EmployeStatut;
  profondeur: number;
  /**
   * La ligne referme un cycle : elle est rendue **une fois** et ne descend
   * pas plus loin (`CA-7`).
   */
  cycle: boolean;
}

export interface NoeudArbre {
  id: string;
  prenom: string;
  nom: string;
  poste: string;
  departementId: string;
  siteId: string;
  statut: EmployeStatut;
  managerId: string | null;
  /**
   * Collaborateurs directs **au total**, y compris ceux que cet appel n'a pas
   * descendus. C'est ce nombre qui décide si le nœud est dépliable (`CA-1`),
   * et non la longueur de `enfants` — qui ne dit que ce qu'on a chargé.
   */
  nombreEnfants: number;
  enfants: NoeudArbre[];
}

export interface Arbre {
  /** Plusieurs, par construction (`RG-ORG-03`). */
  racines: NoeudArbre[];
  /**
   * Identifiants où la descente s'est arrêtée sur un cycle.
   *
   * Rendus plutôt que tus : l'écran doit pouvoir dire « ces données sont
   * anormales » au lieu d'afficher un arbre amputé sans explication.
   */
  anomalies: string[];
}

// ---------------------------------------------------------------------------
// Construction — CA-1, CA-2, CA-7
// ---------------------------------------------------------------------------

/**
 * Assemble les lignes plates en arbre.
 *
 * Fonction **pure** : la mise en forme d'une hiérarchie, et surtout son
 * comportement sur des données cycliques, doivent s'éprouver sans base.
 *
 * Quatre propriétés tenues ici :
 *
 *  • **une ligne de profondeur zéro est une racine**, quoi que dise son
 *    `managerId`. C'est ce que la requête a semé, et c'est ce qui rend le
 *    dépliage possible : le nœud demandé a un manager, qui n'est pas dans le
 *    lot. S'en remettre à « le parent est-il présent ? » suffirait d'ordinaire
 *    et échouerait exactement là où ça compte — sur un cycle, où chaque nœud
 *    trouve son parent et où plus rien n'est racine ;
 *  • **toute ligne dont le parent manque est une racine** elle aussi ;
 *  • **une ligne marquée cyclique n'est jamais rattachée** — l'y mettre
 *    ferait un arbre qui se contient lui-même ;
 *  • **aucune ligne n'est placée deux fois**, quel que soit l'ordre d'arrivée.
 */
export function construireLArbre(
  lignes: readonly LigneArbre[],
  nombreEnfants: Readonly<Record<string, number>> = {},
): Arbre {
  const noeuds = new Map<string, NoeudArbre>();
  const anomalies: string[] = [];

  for (const ligne of lignes) {
    if (ligne.cycle) {
      // Rendue une fois par la requête pour que l'anomalie soit visible, elle
      // n'entre pas dans l'arbre.
      if (!anomalies.includes(ligne.id)) anomalies.push(ligne.id);
      continue;
    }
    if (noeuds.has(ligne.id)) continue;

    noeuds.set(ligne.id, {
      id: ligne.id,
      prenom: ligne.prenom,
      nom: ligne.nom,
      poste: ligne.poste,
      departementId: ligne.departementId,
      siteId: ligne.siteId,
      statut: ligne.statut,
      managerId: ligne.managerId,
      nombreEnfants: nombreEnfants[ligne.id] ?? 0,
      enfants: [],
    });
  }

  /** Les semences de la requête : elles sont racines par construction. */
  const semences = new Set(lignes.filter((ligne) => ligne.profondeur === 0).map((l) => l.id));

  const racines: NoeudArbre[] = [];
  for (const noeud of noeuds.values()) {
    const parent =
      semences.has(noeud.id) || noeud.managerId === null || noeud.managerId === noeud.id
        ? undefined
        : noeuds.get(noeud.managerId);

    if (parent) parent.enfants.push(noeud);
    else racines.push(noeud);
  }

  const parNom = (a: NoeudArbre, b: NoeudArbre): number =>
    a.nom === b.nom ? a.prenom.localeCompare(b.prenom) : a.nom.localeCompare(b.nom);

  racines.sort(parNom);
  for (const noeud of noeuds.values()) noeud.enfants.sort(parNom);

  return { racines, anomalies };
}

/** Le nœud a-t-il des collaborateurs non encore chargés ? */
export function aDesEnfantsACharger(noeud: NoeudArbre): boolean {
  return noeud.nombreEnfants > noeud.enfants.length;
}

// ---------------------------------------------------------------------------
// Chemin hiérarchique — HRP-051
// ---------------------------------------------------------------------------

/**
 * Le chemin d'une personne jusqu'à sa racine, et de quoi l'afficher.
 *
 * `chemin` va de la **racine à la personne** : c'est l'ordre de lecture, et
 * celui dans lequel l'écran déplie. Il sert à la fois à ouvrir les branches
 * et à mettre en évidence (`CA-1`).
 *
 * `arbre` ne porte **que** les nœuds du chemin et leurs enfants directs
 * (`CA-4`) : afficher la position de quelqu'un au huitième niveau ne doit pas
 * faire descendre l'organisation entière.
 */
export interface CheminHierarchique {
  /** Identifiants, de la racine jusqu'à la personne trouvée. */
  chemin: string[];
  arbre: Arbre;
  /**
   * La remontée a été interrompue par un cycle (`HRP-050`, CA-7).
   *
   * Le chemin rendu s'arrête alors à l'endroit de l'anomalie, plutôt que de
   * tourner en rond.
   */
  tronque: boolean;
}

/** Le nœud fait-il partie du chemin mis en évidence ? */
export function estSurLeChemin(id: string, chemin: readonly string[]): boolean {
  return chemin.includes(id);
}

// ---------------------------------------------------------------------------
// Zoom — CA-6
// ---------------------------------------------------------------------------

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 150;
export const ZOOM_PAS = 10;

/**
 * Borne le zoom (`CA-6`).
 *
 * En deçà de 50 %, les libellés cessent d'être lisibles et l'arbre ne sert
 * plus à rien ; au-delà de 150 %, deux nœuds tiennent à l'écran et la vue
 * d'ensemble est perdue. Les deux bornes protègent le même usage.
 */
export function bornerLeZoom(valeur: number): number {
  if (!Number.isFinite(valeur)) return 100;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(valeur)));
}

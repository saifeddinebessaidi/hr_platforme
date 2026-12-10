/**
 * Organigramme en arbre — tenue de charge à 2 000 employés (HRP-053,
 * `NFR-PER-02`, `TST-008`).
 *
 * Un arbre rendu en composants imbriqués coûte un nœud du DOM par personne.
 * À deux mille dossiers, l'écran met plusieurs secondes à paraître et le
 * défilement saccade — non pas à cause des données, qui arrivent par
 * branches, mais à cause de ce qu'on demande au navigateur de peindre. La
 * réponse est de **ne rendre que ce qui se voit**, plus une marge.
 *
 * Cela suppose deux choses, et elles sont ici parce qu'elles sont **pures** :
 *
 *  • **aplatir** l'arbre déplié en une suite de rangées — on ne peut pas
 *    fenêtrer une structure imbriquée, seulement une liste ;
 *  • **calculer la fenêtre** à partir du défilement et de la hauteur
 *    visible.
 *
 * Les deux se vérifient sans navigateur, et c'est ce qui permet d'éprouver
 * `CA-4` — « seuls les nœuds visibles et leur marge sont rendus » — par une
 * assertion plutôt que par une impression.
 *
 * L'aplatissement **conserve la profondeur** : elle ne se déduit plus de
 * l'imbrication du DOM, c'est elle qui produit le décalage et le niveau
 * annoncé aux technologies d'assistance.
 */

import { ENFANTS_AVANT_REPLI, type NoeudArbre } from './arbre.schema';

// ---------------------------------------------------------------------------
// Bornes
// ---------------------------------------------------------------------------

/**
 * Hauteur d'une rangée, en pixels, à 100 % de zoom.
 *
 * Une **constante** et non une mesure : fenêtrer suppose de savoir où se
 * trouve la millième rangée sans l'avoir rendue. Toutes les rangées ont donc
 * la même hauteur, et le style la fixe — une rangée qui déborderait
 * décalerait tout ce qui la suit.
 */
export const HAUTEUR_RANGEE_ARBRE = 44;

/**
 * Rangées rendues de part et d'autre de la fenêtre visible.
 *
 * Sans marge, un défilement rapide montre du blanc le temps d'un rendu. Six
 * rangées suffisent à couvrir un coup de molette ; en rendre cinquante
 * reviendrait à ne pas fenêtrer.
 */
export const MARGE_RANGEES = 6;

/** Décalage horizontal par niveau, en pixels. */
export const RETRAIT_PAR_NIVEAU = 24;

// ---------------------------------------------------------------------------
// Aplatissement
// ---------------------------------------------------------------------------

export type RangeeArbre =
  | {
      type: 'noeud';
      cle: string;
      noeud: NoeudArbre;
      profondeur: number;
      ouvert: boolean;
      /** Rang et taille de la fratrie, pour `aria-posinset` / `aria-setsize`. */
      rang: number;
      fratrie: number;
    }
  | {
      type: 'reste';
      cle: string;
      parentId: string;
      profondeur: number;
      /** Collaborateurs chargés mais non affichés sous ce parent (`CA-5`). */
      nombre: number;
    };

export interface EtatDepliage {
  /** Nœuds dépliés (`HRP-050`, CA-4 : l'état vit dans l'URL). */
  ouverts: ReadonlySet<string>;
  /** Branches chargées à la demande, par identifiant de parent. */
  branches: Readonly<Record<string, readonly NoeudArbre[]>>;
  /** Nœuds dont la fratrie est montrée en entier, au-delà du repli. */
  fratriesEntieres: ReadonlySet<string>;
}

/**
 * Déroule l'arbre déplié en une suite de rangées, dans l'ordre d'affichage.
 *
 * Les enfants d'un nœud viennent de la réponse quand elle les porte, et de
 * la branche chargée à la demande sinon : c'est la même règle qu'à l'écran,
 * écrite une fois.
 *
 * La descente **retient le chemin** : des données cycliques (`HRP-050`,
 * CA-7) ne doivent pas faire tourner l'aplatissement en rond. Le serveur les
 * refuse déjà, mais une reprise de données peut en laisser, et c'est
 * précisément alors qu'on vient regarder l'organigramme.
 */
export function aplatirLArbre(racines: readonly NoeudArbre[], etat: EtatDepliage): RangeeArbre[] {
  const rangees: RangeeArbre[] = [];

  const descendre = (
    fratrie: readonly NoeudArbre[],
    profondeur: number,
    chemin: ReadonlySet<string>,
  ): void => {
    fratrie.forEach((noeud, index) => {
      if (chemin.has(noeud.id)) return;

      const ouvert = etat.ouverts.has(noeud.id);
      rangees.push({
        type: 'noeud',
        cle: `${noeud.id}@${String(profondeur)}`,
        noeud,
        profondeur,
        ouvert,
        rang: index + 1,
        fratrie: fratrie.length,
      });

      if (!ouvert) return;

      const enfants = noeud.enfants.length > 0 ? noeud.enfants : (etat.branches[noeud.id] ?? []);
      const visibles = etat.fratriesEntieres.has(noeud.id)
        ? enfants
        : enfants.slice(0, ENFANTS_AVANT_REPLI);

      descendre(visibles, profondeur + 1, new Set([...chemin, noeud.id]));

      const caches = enfants.length - visibles.length;
      if (caches > 0) {
        rangees.push({
          type: 'reste',
          cle: `reste:${noeud.id}`,
          parentId: noeud.id,
          profondeur: profondeur + 1,
          nombre: caches,
        });
      }
    });
  };

  descendre(racines, 0, new Set());

  return rangees;
}

// ---------------------------------------------------------------------------
// Fenêtre
// ---------------------------------------------------------------------------

export interface FenetreRangees {
  /** Première rangée rendue, incluse. */
  debut: number;
  /** Dernière rangée rendue, exclue. */
  fin: number;
  /** Hauteur à réserver avant la fenêtre, pour que la barre ne saute pas. */
  hauteurAvant: number;
  /** Hauteur à réserver après. */
  hauteurApres: number;
}

/**
 * Les rangées à rendre pour un défilement donné.
 *
 * Une **hauteur visible nulle rend tout** : c'est l'état d'avant la première
 * mesure, et aussi celui d'un environnement sans mise en page. Fenêtrer sur
 * une hauteur inconnue n'afficherait rien, ce qui se lirait comme une panne
 * plutôt que comme un chargement.
 */
export function fenetreRangees(
  nombre: number,
  defilement: number,
  hauteurVisible: number,
  hauteurRangee: number = HAUTEUR_RANGEE_ARBRE,
  marge: number = MARGE_RANGEES,
): FenetreRangees {
  const ligne = Math.max(1, Math.round(hauteurRangee));

  if (hauteurVisible <= 0) {
    return { debut: 0, fin: nombre, hauteurAvant: 0, hauteurApres: 0 };
  }

  const premiere = Math.floor(Math.max(0, defilement) / ligne);
  const debut = Math.max(0, premiere - marge);
  const fin = Math.min(nombre, debut + Math.ceil(hauteurVisible / ligne) + 2 * marge + 1);

  return {
    debut,
    fin,
    hauteurAvant: debut * ligne,
    hauteurApres: Math.max(0, nombre - fin) * ligne,
  };
}

// ---------------------------------------------------------------------------
// Navigation au clavier — HRP-054, motif ARIA `tree`
// ---------------------------------------------------------------------------

/**
 * Ce qu'une touche demande à l'arbre.
 *
 * Une **fonction pure** plutôt qu'un gestionnaire d'événements : le motif
 * ARIA `tree` est une table de correspondances touche → geste, et il vaut
 * mieux l'éprouver comme telle que par un clic simulé sur un écran monté.
 * Elle ne connaît ni le DOM ni React, seulement la liste aplatie — qui est
 * exactement ce que l'œil voit.
 */
export type ActionClavierArbre =
  | { type: 'deplacer'; index: number }
  | { type: 'deplier'; id: string }
  | { type: 'replier'; id: string }
  | { type: 'ouvrir'; id: string }
  | { type: 'voirLeReste'; parentId: string }
  | null;

/** Index de la rangée parente, ou `null` si la rangée est une racine. */
export function indexDuParent(rangees: readonly RangeeArbre[], index: number): number | null {
  const courante = rangees[index];
  if (courante === undefined || courante.profondeur === 0) return null;

  for (let rang = index - 1; rang >= 0; rang -= 1) {
    const candidate = rangees[rang];
    if (candidate !== undefined && candidate.profondeur < courante.profondeur) return rang;
  }

  return null;
}

/**
 * La correspondance touche → geste du motif ARIA `tree` (`CA-6`).
 *
 * Deux points méritent d'être dits, parce qu'ils ne se devinent pas :
 *
 *  • **Droite sur un nœud déjà déplié descend** au premier enfant, elle ne
 *    redéplie pas. C'est ce qui permet de parcourir une branche d'une seule
 *    touche, sans alterner avec Bas ;
 *  • **Gauche sur un nœud replié remonte** au parent. Sans cela, on ne
 *    pourrait sortir d'une branche profonde qu'en remontant nœud par nœud.
 *
 * La rangée « voir le reste » (`HRP-050`, CA-5) est **atteignable aux
 * flèches** : la laisser hors du parcours la rendrait inaccessible au
 * clavier, puisque l'arbre n'a qu'un seul arrêt de tabulation.
 */
export function actionPourTouche(
  touche: string,
  index: number,
  rangees: readonly RangeeArbre[],
): ActionClavierArbre {
  const courante = rangees[index];
  if (courante === undefined) return null;

  switch (touche) {
    case 'ArrowDown':
      return index + 1 < rangees.length ? { type: 'deplacer', index: index + 1 } : null;

    case 'ArrowUp':
      return index > 0 ? { type: 'deplacer', index: index - 1 } : null;

    case 'Home':
      return rangees.length > 0 ? { type: 'deplacer', index: 0 } : null;

    case 'End':
      return rangees.length > 0 ? { type: 'deplacer', index: rangees.length - 1 } : null;

    case 'ArrowRight': {
      if (courante.type !== 'noeud' || courante.noeud.nombreEnfants === 0) return null;
      if (!courante.ouvert) return { type: 'deplier', id: courante.noeud.id };
      return index + 1 < rangees.length ? { type: 'deplacer', index: index + 1 } : null;
    }

    case 'ArrowLeft': {
      if (courante.type === 'noeud' && courante.ouvert) {
        return { type: 'replier', id: courante.noeud.id };
      }
      const parent = indexDuParent(rangees, index);
      return parent === null ? null : { type: 'deplacer', index: parent };
    }

    case 'Enter':
      return courante.type === 'reste'
        ? { type: 'voirLeReste', parentId: courante.parentId }
        : { type: 'ouvrir', id: courante.noeud.id };

    default:
      return null;
  }
}

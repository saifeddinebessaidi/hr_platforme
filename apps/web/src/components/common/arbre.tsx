'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Arbre dépliable, dérivé d'une liste plate `enfant → parent` (HRP-034).
 *
 * Écrit générique à dessein : l'organigramme (`HRP-050`) montre la même chose
 * d'une autre table — des nœuds, un parent, une profondeur. La **construction**
 * de l'arbre est une fonction pure, éprouvée sans rendu ; le composant ne fait
 * qu'afficher ce qu'elle rend.
 *
 * Deux choix d'accessibilité qui ne se voient pas :
 *
 *  • le dépliage est un vrai `<button>` portant `aria-expanded`, et non un
 *    `div` cliquable : le clavier et le lecteur d'écran l'obtiennent sans
 *    qu'on écrive une seule ligne de gestion de touches ;
 *  • un nœud dont le parent est absent de la liste — filtré, archivé — est
 *    remonté à la racine plutôt que masqué. Une ligne qui disparaît parce
 *    qu'on a filtré son parent est une ligne qu'on croit supprimée.
 */

export interface NoeudArbre {
  id: string;
  parentId: string | null;
}

export interface NoeudRendu<T> {
  valeur: T;
  profondeur: number;
  aDesEnfants: boolean;
}

/**
 * Met une liste plate à plat *dans l'ordre de l'arbre* : chaque nœud suivi de
 * ses descendants, avec sa profondeur.
 *
 * `deplies` absent : tout est déplié. Une boucle de parenté — impossible côté
 * serveur (`HRP-033`, CA-1), pas impossible dans des données importées — est
 * arrêtée par le jeu des nœuds déjà visités.
 */
export function aplatirArbre<T extends NoeudArbre>(
  noeuds: readonly T[],
  deplies?: ReadonlySet<string>,
): NoeudRendu<T>[] {
  const connus = new Set(noeuds.map((noeud) => noeud.id));
  const enfantsDe = new Map<string | null, T[]>();

  for (const noeud of noeuds) {
    // Parent hors de la liste : le nœud devient une racine.
    const cle = noeud.parentId !== null && connus.has(noeud.parentId) ? noeud.parentId : null;
    const fratrie = enfantsDe.get(cle);
    if (fratrie) fratrie.push(noeud);
    else enfantsDe.set(cle, [noeud]);
  }

  const resultat: NoeudRendu<T>[] = [];
  const visites = new Set<string>();

  const descendre = (parentId: string | null, profondeur: number): void => {
    for (const noeud of enfantsDe.get(parentId) ?? []) {
      if (visites.has(noeud.id)) continue;
      visites.add(noeud.id);

      const enfants = enfantsDe.get(noeud.id) ?? [];
      resultat.push({ valeur: noeud, profondeur, aDesEnfants: enfants.length > 0 });

      if (enfants.length > 0 && (deplies === undefined || deplies.has(noeud.id))) {
        descendre(noeud.id, profondeur + 1);
      }
    }
  };

  descendre(null, 0);
  return resultat;
}

export interface ArbreProps<T extends NoeudArbre> {
  noeuds: readonly T[];
  /** Libellé de l'arbre, lu par les technologies d'assistance. */
  label: string;
  /** Rendu d'une ligne, hors chevron et indentation. */
  rendu: (noeud: T) => React.ReactNode;
  /** Nœuds dépliés. Non fourni, l'arbre est entièrement déplié. */
  deplies?: ReadonlySet<string> | undefined;
  onBasculer?: ((id: string) => void) | undefined;
  /** Libellés du bouton de dépliage, déjà traduits. */
  libelleDeplier: string;
  libelleReplier: string;
}

export function Arbre<T extends NoeudArbre>({
  noeuds,
  label,
  rendu,
  deplies,
  onBasculer,
  libelleDeplier,
  libelleReplier,
}: ArbreProps<T>): React.JSX.Element {
  const lignes = React.useMemo(() => aplatirArbre(noeuds, deplies), [noeuds, deplies]);

  return (
    <ul
      role="tree"
      aria-label={label}
      className="border-border-soft bg-card shadow-card divide-border divide-y rounded-xl border"
    >
      {lignes.map(({ valeur, profondeur, aDesEnfants }) => {
        const deplie = deplies === undefined || deplies.has(valeur.id);

        return (
          <li
            key={valeur.id}
            role="treeitem"
            aria-level={profondeur + 1}
            {...(aDesEnfants ? { 'aria-expanded': deplie } : {})}
            className="flex items-center gap-2 px-3 py-2"
            style={{ paddingLeft: `${String(0.75 + profondeur * 1.5)}rem` }}
          >
            {aDesEnfants && onBasculer ? (
              <button
                type="button"
                onClick={() => onBasculer(valeur.id)}
                aria-label={deplie ? libelleReplier : libelleDeplier}
                className="hover:bg-muted rounded p-0.5"
              >
                {deplie ? (
                  <ChevronDown className="size-4" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-4" aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className={cn('size-5', aDesEnfants ? '' : 'opacity-0')} aria-hidden="true" />
            )}

            <div className="flex flex-1 flex-wrap items-center gap-2">{rendu(valeur)}</div>
          </li>
        );
      })}
    </ul>
  );
}

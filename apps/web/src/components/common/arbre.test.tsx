import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Arbre, aplatirArbre } from './arbre';
import { render, screen } from '@/test/render';

/**
 * Arbre dépliable (HRP-034, réutilisé par l'organigramme de `HRP-050`).
 *
 * La mise à plat est une fonction pure : elle s'éprouve sans rendu, y compris
 * sur les cas qu'on ne sait pas produire à l'écran — un parent filtré, une
 * boucle venue d'un import.
 */

const NOEUDS = [
  { id: 'dir', parentId: null, nom: 'Direction' },
  { id: 'tech', parentId: 'dir', nom: 'Technique' },
  { id: 'plat', parentId: 'tech', nom: 'Plateforme' },
  { id: 'com', parentId: null, nom: 'Commerce' },
];

describe('aplatirArbre', () => {
  it('rend les nœuds dans l’ordre de l’arbre, avec leur profondeur', () => {
    expect(aplatirArbre(NOEUDS).map((ligne) => [ligne.valeur.id, ligne.profondeur])).toEqual([
      ['dir', 0],
      ['tech', 1],
      ['plat', 2],
      ['com', 0],
    ]);
  });

  it('accepte plusieurs racines', () => {
    const racines = aplatirArbre(NOEUDS).filter((ligne) => ligne.profondeur === 0);
    expect(racines.map((ligne) => ligne.valeur.id)).toEqual(['dir', 'com']);
  });

  it('masque les descendants d’un nœud replié', () => {
    const replie = aplatirArbre(NOEUDS, new Set(['dir']));
    expect(replie.map((ligne) => ligne.valeur.id)).toEqual(['dir', 'tech', 'com']);
  });

  it('remonte à la racine un nœud dont le parent est absent de la liste', () => {
    // Le parent a été filtré — archivé, par exemple. L'enfant doit rester
    // visible : une ligne qui disparaît est une ligne qu'on croit supprimée.
    const sansParent = aplatirArbre([NOEUDS[1]!, NOEUDS[2]!]);
    expect(sansParent.map((ligne) => [ligne.valeur.id, ligne.profondeur])).toEqual([
      ['tech', 0],
      ['plat', 1],
    ]);
  });

  it('ne tourne pas en rond sur une boucle de parenté', () => {
    const boucle = [
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ];
    expect(aplatirArbre(boucle)).toHaveLength(0);
  });
});

describe('Arbre', () => {
  const rendre = (deplies: ReadonlySet<string>, onBasculer = vi.fn()) =>
    render(
      <Arbre
        noeuds={NOEUDS}
        label="Départements"
        deplies={deplies}
        onBasculer={onBasculer}
        libelleDeplier="Déplier"
        libelleReplier="Replier"
        rendu={(noeud) => <span>{noeud.nom}</span>}
      />,
    );

  it('expose un arbre accessible, avec niveau et état de dépliage', () => {
    rendre(new Set(['dir', 'tech']));

    expect(screen.getByRole('tree', { name: 'Départements' })).toBeInTheDocument();

    const direction = screen.getByRole('treeitem', { name: /Direction/ });
    expect(direction).toHaveAttribute('aria-level', '1');
    expect(direction).toHaveAttribute('aria-expanded', 'true');

    expect(screen.getByRole('treeitem', { name: /Plateforme/ })).toHaveAttribute('aria-level', '3');
  });

  it('signale le repliage au clavier comme à la souris', async () => {
    const onBasculer = vi.fn();
    rendre(new Set(['dir', 'tech']), onBasculer);

    // Un vrai bouton : le clavier l'obtient sans gestion de touches à écrire.
    await userEvent.click(screen.getAllByRole('button', { name: 'Replier' })[0]!);
    expect(onBasculer).toHaveBeenCalledWith('dir');
  });

  it('n’offre pas de bouton de dépliage à une feuille', () => {
    rendre(new Set(['dir', 'tech']));

    const feuille = screen.getByRole('treeitem', { name: /Commerce/ });
    expect(feuille).not.toHaveAttribute('aria-expanded');
  });
});

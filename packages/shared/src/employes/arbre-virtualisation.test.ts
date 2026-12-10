import { describe, expect, it } from 'vitest';
import { ENFANTS_AVANT_REPLI, type NoeudArbre } from './arbre.schema';
import {
  HAUTEUR_RANGEE_ARBRE,
  MARGE_RANGEES,
  actionPourTouche,
  aplatirLArbre,
  fenetreRangees,
  indexDuParent,
  type EtatDepliage,
} from './arbre-virtualisation';

/**
 * Tenue de charge de l'arbre (HRP-053, `NFR-PER-02`).
 *
 * `CA-4` — « seuls les nœuds visibles et leur marge sont rendus » — est une
 * propriété de la fenêtre, et s'éprouve donc ici plutôt qu'à l'écran.
 */

const noeud = (id: string, partiel: Partial<NoeudArbre> = {}): NoeudArbre => ({
  id,
  prenom: `Prénom${id}`,
  nom: `Nom${id}`,
  poste: 'Développeuse',
  departementId: 'd-1',
  siteId: 's-1',
  statut: 'ACTIVE',
  managerId: null,
  nombreEnfants: partiel.enfants?.length ?? 0,
  enfants: [],
  ...partiel,
});

const etat = (partiel: Partial<EtatDepliage> = {}): EtatDepliage => ({
  ouverts: new Set(),
  branches: {},
  fratriesEntieres: new Set(),
  ...partiel,
});

describe('aplatirLArbre', () => {
  it('ne déroule que ce qui est déplié', () => {
    const arbre = [noeud('a', { enfants: [noeud('b')], nombreEnfants: 1 })];

    expect(aplatirLArbre(arbre, etat()).map((r) => r.cle)).toEqual(['a@0']);
    expect(aplatirLArbre(arbre, etat({ ouverts: new Set(['a']) })).map((r) => r.cle)).toEqual([
      'a@0',
      'b@1',
    ]);
  });

  it('conserve la profondeur, que l’imbrication du DOM ne porte plus', () => {
    const arbre = [
      noeud('a', {
        nombreEnfants: 1,
        enfants: [noeud('b', { nombreEnfants: 1, enfants: [noeud('c')] })],
      }),
    ];

    const rangees = aplatirLArbre(arbre, etat({ ouverts: new Set(['a', 'b']) }));

    expect(rangees.map((r) => r.profondeur)).toEqual([0, 1, 2]);
  });

  it('prend les enfants de la branche chargée à la demande', () => {
    const arbre = [noeud('a', { nombreEnfants: 1 })];
    const rangees = aplatirLArbre(
      arbre,
      etat({ ouverts: new Set(['a']), branches: { a: [noeud('b')] } }),
    );

    expect(rangees.map((r) => r.cle)).toEqual(['a@0', 'b@1']);
  });

  it('CA-5 de HRP-050 — replie au-delà de dix et annonce le reste', () => {
    const enfants = Array.from({ length: 14 }, (_, index) => noeud(`e${String(index)}`));
    const arbre = [noeud('a', { nombreEnfants: 14, enfants })];

    const rangees = aplatirLArbre(arbre, etat({ ouverts: new Set(['a']) }));
    const reste = rangees.at(-1);

    expect(rangees).toHaveLength(1 + ENFANTS_AVANT_REPLI + 1);
    expect(reste?.type).toBe('reste');
    expect(reste?.type === 'reste' ? reste.nombre : 0).toBe(4);
  });

  it('montre toute la fratrie quand on l’a demandé', () => {
    const enfants = Array.from({ length: 14 }, (_, index) => noeud(`e${String(index)}`));
    const arbre = [noeud('a', { nombreEnfants: 14, enfants })];

    const rangees = aplatirLArbre(
      arbre,
      etat({ ouverts: new Set(['a']), fratriesEntieres: new Set(['a']) }),
    );

    expect(rangees).toHaveLength(15);
    expect(rangees.some((r) => r.type === 'reste')).toBe(false);
  });

  it('numérote la fratrie pour les technologies d’assistance', () => {
    const arbre = [noeud('a'), noeud('b')];
    const rangees = aplatirLArbre(arbre, etat());

    expect(rangees.map((r) => (r.type === 'noeud' ? [r.rang, r.fratrie] : null))).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it('ne tourne pas en rond sur des données cycliques', () => {
    const boucle = noeud('a', { nombreEnfants: 1 });
    boucle.enfants = [noeud('b', { nombreEnfants: 1, enfants: [boucle] })];

    const rangees = aplatirLArbre([boucle], etat({ ouverts: new Set(['a', 'b']) }));

    expect(rangees.map((r) => r.cle)).toEqual(['a@0', 'b@1']);
  });
});

describe('fenetreRangees', () => {
  it('CA-4 — ne rend que la fenêtre et sa marge', () => {
    const { debut, fin } = fenetreRangees(2000, 0, 660);

    expect(debut).toBe(0);
    // 660 / 44 = 15 rangées visibles, plus la marge de part et d'autre.
    expect(fin).toBe(15 + 2 * MARGE_RANGEES + 1);
    expect(fin).toBeLessThan(2000);
  });

  it('suit le défilement et réserve la hauteur de part et d’autre', () => {
    const fenetre = fenetreRangees(2000, 100 * HAUTEUR_RANGEE_ARBRE, 440);

    expect(fenetre.debut).toBe(100 - MARGE_RANGEES);
    expect(fenetre.hauteurAvant).toBe((100 - MARGE_RANGEES) * HAUTEUR_RANGEE_ARBRE);
    expect(fenetre.hauteurAvant + fenetre.hauteurApres + (fenetre.fin - fenetre.debut) * 44).toBe(
      2000 * HAUTEUR_RANGEE_ARBRE,
    );
  });

  it('ne déborde pas en fin de liste', () => {
    const fenetre = fenetreRangees(20, 10_000, 440);

    expect(fenetre.fin).toBe(20);
    expect(fenetre.hauteurApres).toBe(0);
  });

  it('rend tout tant que la hauteur n’est pas mesurée', () => {
    expect(fenetreRangees(300, 0, 0)).toEqual({
      debut: 0,
      fin: 300,
      hauteurAvant: 0,
      hauteurApres: 0,
    });
  });

  it('suit le zoom : une rangée plus haute en montre moins', () => {
    const normal = fenetreRangees(2000, 0, 660, HAUTEUR_RANGEE_ARBRE);
    const agrandi = fenetreRangees(2000, 0, 660, HAUTEUR_RANGEE_ARBRE * 2);

    expect(agrandi.fin).toBeLessThan(normal.fin);
  });

  it('aplatit 2 000 nœuds et fenêtre en moins de 50 ms', () => {
    const arbre = Array.from({ length: 2000 }, (_, index) => noeud(`n${String(index)}`));

    const debut = performance.now();
    const rangees = aplatirLArbre(arbre, etat());
    const fenetre = fenetreRangees(rangees.length, 0, 660);
    const duree = performance.now() - debut;

    expect(rangees).toHaveLength(2000);
    expect(fenetre.fin - fenetre.debut).toBeLessThan(50);
    expect(duree).toBeLessThan(50);
  });
});

// ---------------------------------------------------------------------------
// HRP-054 — le motif ARIA `tree`
// ---------------------------------------------------------------------------

describe('actionPourTouche (CA-6)', () => {
  /** a ▸ (b ▸ c, d), e — b déplié, a déplié. */
  const arbre = [
    noeud('a', {
      nombreEnfants: 2,
      enfants: [noeud('b', { nombreEnfants: 1, enfants: [noeud('c')] }), noeud('d')],
    }),
    noeud('e'),
  ];
  const rangees = aplatirLArbre(arbre, etat({ ouverts: new Set(['a', 'b']) }));
  // a@0, b@1, c@2, d@1, e@0
  const cles = rangees.map((r) => r.cle);

  it('aplatit dans l’ordre attendu', () => {
    expect(cles).toEqual(['a@0', 'b@1', 'c@2', 'd@1', 'e@0']);
  });

  it('bas et haut parcourent les rangées visibles', () => {
    expect(actionPourTouche('ArrowDown', 0, rangees)).toEqual({ type: 'deplacer', index: 1 });
    expect(actionPourTouche('ArrowUp', 1, rangees)).toEqual({ type: 'deplacer', index: 0 });
  });

  it('ne sort pas de la liste aux extrémités', () => {
    expect(actionPourTouche('ArrowUp', 0, rangees)).toBeNull();
    expect(actionPourTouche('ArrowDown', rangees.length - 1, rangees)).toBeNull();
  });

  it('début et fin sautent aux extrémités', () => {
    expect(actionPourTouche('Home', 3, rangees)).toEqual({ type: 'deplacer', index: 0 });
    expect(actionPourTouche('End', 0, rangees)).toEqual({
      type: 'deplacer',
      index: rangees.length - 1,
    });
  });

  it('droite déplie un nœud replié', () => {
    const replie = aplatirLArbre(arbre, etat());
    expect(actionPourTouche('ArrowRight', 0, replie)).toEqual({ type: 'deplier', id: 'a' });
  });

  it('droite descend au premier enfant quand le nœud est déjà déplié', () => {
    expect(actionPourTouche('ArrowRight', 0, rangees)).toEqual({ type: 'deplacer', index: 1 });
  });

  it('droite ne fait rien sur une feuille', () => {
    expect(actionPourTouche('ArrowRight', 2, rangees)).toBeNull();
  });

  it('gauche replie un nœud déplié', () => {
    expect(actionPourTouche('ArrowLeft', 1, rangees)).toEqual({ type: 'replier', id: 'b' });
  });

  it('gauche remonte au parent depuis un nœud replié', () => {
    // c (index 2) est une feuille : gauche remonte à b (index 1).
    expect(actionPourTouche('ArrowLeft', 2, rangees)).toEqual({ type: 'deplacer', index: 1 });
    // d (index 3) est une feuille de profondeur 1 : gauche remonte à a.
    expect(actionPourTouche('ArrowLeft', 3, rangees)).toEqual({ type: 'deplacer', index: 0 });
  });

  it('gauche ne fait rien sur une racine repliée', () => {
    expect(actionPourTouche('ArrowLeft', 4, rangees)).toBeNull();
  });

  it('entrée ouvre la fiche', () => {
    expect(actionPourTouche('Enter', 2, rangees)).toEqual({ type: 'ouvrir', id: 'c' });
  });

  it('entrée sur « voir le reste » déplie la fratrie', () => {
    const enfants = Array.from({ length: 14 }, (_, index) => noeud(`e${String(index)}`));
    const large = aplatirLArbre([noeud('a', { nombreEnfants: 14, enfants })], {
      ouverts: new Set(['a']),
      branches: {},
      fratriesEntieres: new Set(),
    });

    expect(actionPourTouche('Enter', large.length - 1, large)).toEqual({
      type: 'voirLeReste',
      parentId: 'a',
    });
    // Et la rangée est atteignable aux flèches : l'arbre n'a qu'un arrêt de
    // tabulation, la laisser hors du parcours la rendrait inaccessible.
    expect(actionPourTouche('ArrowDown', large.length - 2, large)).toEqual({
      type: 'deplacer',
      index: large.length - 1,
    });
  });

  it('ignore les touches hors du motif', () => {
    expect(actionPourTouche('a', 0, rangees)).toBeNull();
    expect(actionPourTouche('Escape', 0, rangees)).toBeNull();
  });

  it('indexDuParent remonte d’un niveau, jamais plus', () => {
    expect(indexDuParent(rangees, 2)).toBe(1);
    expect(indexDuParent(rangees, 3)).toBe(0);
    expect(indexDuParent(rangees, 0)).toBeNull();
  });
});

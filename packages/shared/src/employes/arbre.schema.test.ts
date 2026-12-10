import { describe, expect, it } from 'vitest';
import {
  ENFANTS_AVANT_REPLI,
  PROFONDEUR_ARBRE_DEFAUT,
  ZOOM_MAX,
  ZOOM_MIN,
  aDesEnfantsACharger,
  arbreQuerySchema,
  bornerLeZoom,
  construireLArbre,
  estSurLeChemin,
  type LigneArbre,
} from './arbre.schema';

/**
 * Construction de l'arbre (HRP-050, CA-1, CA-2 et CA-7).
 *
 * Fonction pure : la mise en forme d'une hiérarchie — et surtout son
 * comportement sur des données cycliques — doit s'éprouver sans base.
 */

const ligne = (
  id: string,
  managerId: string | null,
  partiel: Partial<LigneArbre> = {},
): LigneArbre => ({
  id,
  managerId,
  prenom: `Prénom${id}`,
  nom: `Nom${id}`,
  poste: 'Développeuse',
  departementId: 'd-1',
  siteId: 's-1',
  statut: 'ACTIVE',
  profondeur: 0,
  cycle: false,
  ...partiel,
});

describe('CA-2 — plusieurs racines', () => {
  it('rend côte à côte les employés sans manager', () => {
    // Une entreprise à deux fondateurs n'a pas de sommet unique, et un import
    // incomplet en produit temporairement plusieurs.
    const arbre = construireLArbre([ligne('a', null), ligne('b', null), ligne('c', null)]);

    expect(arbre.racines).toHaveLength(3);
  });

  it('traite comme racine un nœud dont le parent est hors du lot', () => {
    // C'est le cas au dépliage : le nœud demandé a un manager, qui n'est pas
    // dans le lot. Ne le rendre que si son parent est présent laisserait la
    // branche vide.
    const arbre = construireLArbre([ligne('b', 'a')]);

    expect(arbre.racines.map((noeud) => noeud.id)).toEqual(['b']);
  });

  it('classe les racines et les enfants par nom', () => {
    const arbre = construireLArbre([
      { ...ligne('z', null), nom: 'Zouari' },
      { ...ligne('a', null), nom: 'Abidi' },
    ]);

    expect(arbre.racines.map((noeud) => noeud.nom)).toEqual(['Abidi', 'Zouari']);
  });
});

describe('CA-1 — la forme et le dépliable', () => {
  it('rattache chaque enfant à son parent', () => {
    const arbre = construireLArbre([
      ligne('a', null),
      ligne('b', 'a', { profondeur: 1 }),
      ligne('c', 'a', { profondeur: 1 }),
    ]);

    expect(arbre.racines).toHaveLength(1);
    expect(arbre.racines[0]?.enfants.map((noeud) => noeud.id).sort()).toEqual(['b', 'c']);
  });

  it('porte le nombre **total** d’enfants, pas celui des chargés', () => {
    // C'est lui qui décide si le nœud est dépliable : la longueur de
    // `enfants` ne dit que ce qu'on a descendu.
    const arbre = construireLArbre([ligne('a', null)], { a: 40 });

    expect(arbre.racines[0]?.nombreEnfants).toBe(40);
    expect(aDesEnfantsACharger(arbre.racines[0]!)).toBe(true);
  });

  it('ne déclare rien à charger quand tout est là', () => {
    const arbre = construireLArbre([ligne('a', null), ligne('b', 'a', { profondeur: 1 })], {
      a: 1,
    });

    expect(aDesEnfantsACharger(arbre.racines[0]!)).toBe(false);
  });

  it('ne place jamais deux fois la même ligne', () => {
    const arbre = construireLArbre([ligne('a', null), ligne('a', null)]);

    expect(arbre.racines).toHaveLength(1);
  });
});

describe('CA-7 — un cycle ne fait pas tourner l’arbre en rond', () => {
  it('écarte la ligne cyclique et la signale', () => {
    const arbre = construireLArbre([
      ligne('a', 'b'),
      ligne('b', 'a', { profondeur: 1 }),
      // La requête rend une fois la ligne qui referme le cycle, marquée.
      ligne('a', 'b', { profondeur: 2, cycle: true }),
    ]);

    expect(arbre.anomalies).toEqual(['a']);
    // L'y rattacher ferait un arbre qui se contient lui-même.
    expect(arbre.racines).toHaveLength(1);
    expect(arbre.racines[0]?.enfants[0]?.enfants).toEqual([]);
  });

  it('ne signale rien sur une hiérarchie saine', () => {
    expect(
      construireLArbre([ligne('a', null), ligne('b', 'a', { profondeur: 1 })]).anomalies,
    ).toEqual([]);
  });

  it('garde une racine même quand les nœuds chargés forment un cycle', () => {
    // Sans la règle « profondeur zéro = racine », chacun trouverait son
    // parent et l'arbre n'aurait plus aucune racine : l'écran serait vide
    // là où il faut justement voir l'anomalie.
    const arbre = construireLArbre([ligne('a', 'b'), ligne('b', 'a', { profondeur: 1 })]);

    expect(arbre.racines.map((noeud) => noeud.id)).toEqual(['a']);
    expect(arbre.racines[0]?.enfants.map((noeud) => noeud.id)).toEqual(['b']);
  });

  it('ne signale une anomalie qu’une fois', () => {
    const arbre = construireLArbre([
      ligne('a', null),
      ligne('a', 'b', { cycle: true }),
      ligne('a', 'c', { cycle: true }),
    ]);

    expect(arbre.anomalies).toEqual(['a']);
  });
});

describe('bornes', () => {
  it('ouvre sur deux niveaux', () => {
    expect(arbreQuerySchema.parse({}).profondeur).toBe(PROFONDEUR_ARBRE_DEFAUT);
  });

  it('refuse une profondeur au-delà de la chaîne admise', () => {
    // Même borne que le refus de boucle (`HRP-037`) : au-delà, la chaîne est
    // anormale.
    expect(arbreQuerySchema.safeParse({ profondeur: 51 }).success).toBe(false);
  });

  it('replie une équipe au-delà de dix collaborateurs', () => {
    // Quarante noms dépliés d'un coup poussent tout le reste hors de l'écran.
    expect(ENFANTS_AVANT_REPLI).toBe(10);
  });
});

describe('HRP-051 — chemin et zoom', () => {
  it('reconnaît un nœud du chemin mis en évidence (CA-1)', () => {
    expect(estSurLeChemin('b', ['a', 'b', 'c'])).toBe(true);
    expect(estSurLeChemin('z', ['a', 'b', 'c'])).toBe(false);
  });

  it('borne le zoom entre 50 et 150 % (CA-6)', () => {
    // En deçà, les libellés cessent d'être lisibles ; au-delà, la vue
    // d'ensemble est perdue.
    expect(bornerLeZoom(10)).toBe(ZOOM_MIN);
    expect(bornerLeZoom(400)).toBe(ZOOM_MAX);
    expect(bornerLeZoom(120)).toBe(120);
  });

  it('retombe sur 100 % devant une valeur qui n’en est pas une', () => {
    expect(bornerLeZoom(Number.NaN)).toBe(100);
  });
});

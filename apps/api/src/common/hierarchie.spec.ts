import {
  PROFONDEUR_MAX,
  ancetres,
  cheminDeBoucle,
  creeraitUneBoucle,
  remonter,
  tableDesParents,
} from './hierarchie';

/**
 * Détection de boucle, pour les départements (HRP-033, CA-1) comme pour le
 * lien manager (HRP-037, `RG-EMP-02`).
 *
 * Éprouvée **sans base**, et c'est tout l'intérêt d'avoir écrit la règle en
 * fonction pure : les dix niveaux que demande `HRP-037` se montent ici en une
 * boucle, là où un test d'intégration aurait demandé dix insertions et une
 * transaction.
 */
describe('Hiérarchie des départements', () => {
  // Direction ← Technique ← Plateforme : trois niveaux, et une branche à côté.
  const DIRECTION = 'd-direction';
  const TECHNIQUE = 'd-technique';
  const PLATEFORME = 'd-plateforme';
  const COMMERCE = 'd-commerce';

  const parents = tableDesParents([
    { id: DIRECTION, parentId: null },
    { id: TECHNIQUE, parentId: DIRECTION },
    { id: PLATEFORME, parentId: TECHNIQUE },
    { id: COMMERCE, parentId: DIRECTION },
  ]);

  describe('chaîne des ancêtres', () => {
    it('remonte du parent immédiat à la racine', () => {
      expect(ancetres(parents, PLATEFORME)).toEqual([TECHNIQUE, DIRECTION]);
    });

    it('rend une chaîne vide pour une racine', () => {
      expect(ancetres(parents, DIRECTION)).toEqual([]);
    });

    it("s'arrête sur une boucle déjà présente dans les données", () => {
      // Données abîmées — un import brutal, une migration à la main. La
      // fonction doit rendre la main, pas tourner en rond.
      const abimee = tableDesParents([
        { id: 'a', parentId: 'b' },
        { id: 'b', parentId: 'c' },
        { id: 'c', parentId: 'a' },
      ]);

      expect(ancetres(abimee, 'a')).toEqual(['b', 'c']);
    });
  });

  describe('refus de boucle', () => {
    it('accepte un rattachement à une racine', () => {
      expect(creeraitUneBoucle(parents, COMMERCE, DIRECTION)).toBe(false);
    });

    it('accepte le détachement', () => {
      expect(creeraitUneBoucle(parents, TECHNIQUE, null)).toBe(false);
    });

    it("refuse qu'un département soit son propre parent", () => {
      expect(creeraitUneBoucle(parents, TECHNIQUE, TECHNIQUE)).toBe(true);
    });

    it('refuse un rattachement à son enfant direct — CA-1', () => {
      expect(creeraitUneBoucle(parents, DIRECTION, TECHNIQUE)).toBe(true);
    });

    it('refuse un rattachement à un descendant éloigné de trois niveaux — CA-1', () => {
      // Direction sous Plateforme : la faute ne se voit pas à l'œil nu, c'est
      // exactement celle que la vérification doit attraper.
      expect(creeraitUneBoucle(parents, DIRECTION, PLATEFORME)).toBe(true);
    });

    it('accepte un déplacement vers une branche voisine', () => {
      expect(creeraitUneBoucle(parents, PLATEFORME, COMMERCE)).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Chemin de boucle et profondeur — HRP-037
// ---------------------------------------------------------------------------

describe('chemin de boucle (HRP-037)', () => {
  /** Construit une chaîne `n0 → n1 → … → n(k-1)`, chacun parent du suivant. */
  const chaine = (longueur: number): Map<string, string | null> =>
    new Map(
      Array.from({ length: longueur }, (_, rang) => [
        `n${String(rang)}`,
        rang === 0 ? null : `n${String(rang - 1)}`,
      ]),
    );

  it('CA-3 — se désigner soi-même est une boucle d’un seul nœud', () => {
    const { chemin } = cheminDeBoucle(chaine(3), 'n1', 'n1');
    expect(chemin).toEqual(['n1']);
  });

  it('CA-1 — nomme la boucle directe, du manager proposé vers l’employé', () => {
    // n0 est le parent de n1 ; faire de n1 le parent de n0 referme.
    const { chemin } = cheminDeBoucle(chaine(2), 'n0', 'n1');
    expect(chemin).toEqual(['n1', 'n0']);
  });

  it('CA-2 — détecte une boucle à travers une chaîne de quatre niveaux', () => {
    // n0 → n1 → n2 → n3 ; faire de n3 le parent de n0 referme la chaîne.
    const { chemin } = cheminDeBoucle(chaine(4), 'n0', 'n3');
    expect(chemin).toEqual(['n3', 'n2', 'n1', 'n0']);
  });

  it('ne voit pas de boucle là où il n’y en a pas', () => {
    const parents = new Map<string, string | null>([
      ['a', null],
      ['b', null],
    ]);
    expect(cheminDeBoucle(parents, 'a', 'b').chemin).toBeNull();
    expect(cheminDeBoucle(parents, 'a', null).chemin).toBeNull();
  });

  it('CA-4 — tranche une hiérarchie de dix niveaux sans la parcourir deux fois', () => {
    const parents = chaine(10);

    // Rattacher la racine sous la feuille referme les dix niveaux.
    expect(cheminDeBoucle(parents, 'n0', 'n9').chemin).toHaveLength(10);
    // Rattacher la feuille sous une autre branche ne ferme rien.
    expect(cheminDeBoucle(parents, 'n9', 'n4').chemin).toBeNull();
  });

  it('signale une chaîne anormalement longue plutôt que de conclure', () => {
    const { chemin, tronquee } = cheminDeBoucle(chaine(80), 'n0', 'n79');

    // On a cessé de chercher : « pas de boucle » serait une conclusion que la
    // remontée n'autorise pas.
    expect(chemin).toBeNull();
    expect(tronquee).toBe(true);
  });

  it('respecte la profondeur maximale déclarée', () => {
    expect(PROFONDEUR_MAX).toBe(50);
    expect(remonter(chaine(10), 'n9', 3)).toEqual({
      chaine: ['n8', 'n7', 'n6'],
      tronquee: true,
    });
  });

  it('ne tourne pas en rond sur des données déjà bouclées', () => {
    const boucle = new Map<string, string | null>([
      ['a', 'b'],
      ['b', 'a'],
    ]);

    // La remontée s'arrête sur le nœud déjà vu, sans le réinscrire : elle
    // rend ce qu'elle a traversé, pas une boucle infinie.
    expect(remonter(boucle, 'a')).toEqual({ chaine: ['b'], tronquee: false });
  });

  it('reste cohérent avec le booléen qu’utilise HRP-033', () => {
    const parents = chaine(4);

    for (const [id, parent] of [
      ['n0', 'n3'],
      ['n1', 'n1'],
      ['n3', 'n0'],
      ['n0', null],
    ] as const) {
      expect(creeraitUneBoucle(parents, id, parent)).toBe(
        cheminDeBoucle(parents, id, parent).chemin !== null,
      );
    }
  });
});

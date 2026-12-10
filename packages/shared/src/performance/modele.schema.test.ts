import { describe, expect, it } from 'vitest';
import {
  ECHELONS_MAX,
  PONDERATION_TOTALE,
  REFUS_MODELE,
  creerModeleSchema,
  demiPointsDepuis,
  modeleModifiable,
  noteValide,
  pointsDepuis,
  ponderationsCompletes,
  valeursDeLEchelle,
  type EchelleLue,
} from './modele.schema';

/**
 * Modèle d'évaluation (HRP-075, `RG-EVA-03`, `RG-EVA-05`).
 *
 * Trois règles s'y éprouvent sans base : ce qu'une échelle admet, ce qu'une
 * somme de pondérations exige, et quand un modèle cesse de se modifier.
 */

const ECHELLE_1_5: EchelleLue = { minimum: 1, maximum: 5, pas: 'ENTIER' };
const ECHELLE_DEMIS: EchelleLue = { minimum: 1, maximum: 5, pas: 'DEMI_POINT' };

const critere = (ponderation: number, ordre = 0) => ({
  libelle: `Critère ${String(ordre)}`,
  ponderation,
  ordre,
  obligatoire: true,
});

describe('valeursDeLEchelle — RG-EVA-05', () => {
  it('rend les points entiers, en demi-points', () => {
    // 1 à 5 par pas entier : cinq échelons, stockés en demi-points.
    expect(valeursDeLEchelle(ECHELLE_1_5)).toEqual([2, 4, 6, 8, 10]);
  });

  it('rend les demi-points quand le pas les admet', () => {
    expect(valeursDeLEchelle(ECHELLE_DEMIS)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('rend une liste vide pour une échelle inversée', () => {
    expect(valeursDeLEchelle({ minimum: 5, maximum: 1, pas: 'ENTIER' })).toEqual([]);
  });
});

describe('demiPointsDepuis et noteValide — CA-3', () => {
  it('refuse 3,7 : la valeur n’existe pas dans le vocabulaire', () => {
    // Pas « hors échelle » mais **inexprimable** : rendre 7,4 puis arrondir
    // aurait enregistré 3,5 à la place de ce que l'évaluateur a saisi.
    expect(demiPointsDepuis(3.7)).toBeNull();
  });

  it('accepte un demi-point et un entier', () => {
    expect(demiPointsDepuis(3.5)).toBe(7);
    expect(demiPointsDepuis(4)).toBe(8);
  });

  it('refuse un demi-point sur une échelle à pas entier', () => {
    expect(noteValide(ECHELLE_1_5, 7)).toBe(false);
    expect(noteValide(ECHELLE_DEMIS, 7)).toBe(true);
  });

  it('refuse une note hors des bornes', () => {
    expect(noteValide(ECHELLE_1_5, 12)).toBe(false);
    expect(noteValide(ECHELLE_1_5, 0)).toBe(false);
  });

  it('fait l’aller-retour sans perte', () => {
    expect(pointsDepuis(demiPointsDepuis(3.5) ?? 0)).toBe(3.5);
  });
});

describe('ponderationsCompletes — RG-EVA-03', () => {
  it('accepte 40 / 25 / 20 / 15, l’exemple de la documentation', () => {
    expect(
      ponderationsCompletes([critere(4000), critere(2500), critere(2000), critere(1500)]),
    ).toBe(true);
  });

  it('refuse 95 % — CA-EVA-03', () => {
    expect(ponderationsCompletes([critere(9500)])).toBe(false);
  });

  it('accepte trois tiers, ce qu’un flottant aurait refusé', () => {
    // `33.33 + 33.33 + 33.34` ne vaut pas 100 en virgule flottante : c'est
    // tout l'intérêt des centièmes de pour cent.
    expect(ponderationsCompletes([critere(3333), critere(3333), critere(3334)])).toBe(true);
  });

  it('refuse une liste vide : un modèle sans critère ne mesure rien', () => {
    expect(ponderationsCompletes([])).toBe(false);
  });
});

describe('creerModeleSchema', () => {
  const modele = (criteres: ReturnType<typeof critere>[]) => ({
    nom: 'Entretien annuel 2027',
    echelle: ECHELLE_1_5,
    criteres,
  });

  it('accepte un modèle dont les poids font cent', () => {
    expect(creerModeleSchema.safeParse(modele([critere(6000), critere(4000, 1)])).success).toBe(
      true,
    );
  });

  it('accepte un brouillon à 95 % : c’est la publication qui tranche — HRP-076', () => {
    // Une grille se construit critère par critère (`CA-2` de `HRP-076`) ;
    // le refus de `RG-EVA-03` est posé à la publication, et le jeu de cas
    // vit dans `ponderations.test.ts`.
    expect(creerModeleSchema.safeParse(modele([critere(9500)])).success).toBe(true);
    expect(REFUS_MODELE.PONDERATIONS_HORS_CENT).toBeTruthy();
  });

  it('accepte un modèle encore sans critère', () => {
    expect(creerModeleSchema.safeParse(modele([])).success).toBe(true);
  });

  it('refuse une échelle inversée', () => {
    const resultat = creerModeleSchema.safeParse({
      nom: 'Échelle à l’envers',
      echelle: { minimum: 5, maximum: 1, pas: 'ENTIER' },
      criteres: [critere(PONDERATION_TOTALE)],
    });
    expect(resultat.success).toBe(false);
  });

  it('refuse une échelle à un seul échelon et une trop fine', () => {
    const unSeul = creerModeleSchema.safeParse({
      nom: 'Binaire',
      echelle: { minimum: 1, maximum: 1, pas: 'ENTIER' },
      criteres: [critere(PONDERATION_TOTALE)],
    });
    expect(unSeul.success).toBe(false);

    const tropFine = creerModeleSchema.safeParse({
      nom: 'Trop fine',
      echelle: { minimum: 0, maximum: 100, pas: 'DEMI_POINT' },
      criteres: [critere(PONDERATION_TOTALE)],
    });
    expect(tropFine.success).toBe(false);
    expect(
      valeursDeLEchelle({ minimum: 0, maximum: 100, pas: 'DEMI_POINT' }).length,
    ).toBeGreaterThan(ECHELONS_MAX);
  });

  it('rend le critère obligatoire par défaut — RG-EVA-04', () => {
    const resultat = creerModeleSchema.parse({
      nom: 'Entretien',
      echelle: ECHELLE_1_5,
      criteres: [{ libelle: 'Autonomie', ponderation: PONDERATION_TOTALE, ordre: 0 }],
    });
    expect(resultat.criteres[0]?.obligatoire).toBe(true);
  });

  it('accepte une consigne absente — CA-5', () => {
    const resultat = creerModeleSchema.safeParse({
      nom: 'Entretien',
      echelle: ECHELLE_1_5,
      criteres: [critere(PONDERATION_TOTALE)],
    });
    expect(resultat.success).toBe(true);
  });
});

describe('modeleModifiable — CA-1, CA-4', () => {
  it('laisse modifier un brouillon jamais utilisé — CA-4', () => {
    expect(modeleModifiable({ statut: 'BROUILLON', utilise: false })).toEqual({
      autorise: true,
      refus: null,
    });
  });

  it('laisse modifier un modèle publié que personne n’utilise', () => {
    // Ce n'est pas la publication qui fige, c'est l'usage : rien ne s'y
    // rattache encore qu'on puisse rendre illisible.
    expect(modeleModifiable({ statut: 'PUBLIE', utilise: false }).autorise).toBe(true);
  });

  it('refuse un modèle servant une campagne lancée — CA-1', () => {
    expect(modeleModifiable({ statut: 'PUBLIE', utilise: true })).toEqual({
      autorise: false,
      refus: REFUS_MODELE.MODELE_UTILISE,
    });
  });

  it('dit « archivé » avant « utilisé »', () => {
    // Un modèle archivé **et** utilisé est d'abord archivé : proposer d'en
    // versionner un qu'on a retiré du service inviterait à revenir en
    // arrière.
    expect(modeleModifiable({ statut: 'ARCHIVE', utilise: true }).refus).toBe(
      REFUS_MODELE.MODELE_ARCHIVE,
    );
  });
});

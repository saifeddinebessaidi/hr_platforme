import { describe, expect, it } from 'vitest';
import { PONDERATION_TOTALE, demiPointsDepuis } from './modele.schema';
import {
  BASE_MINIMALE_CENTIEMES,
  CONTRIBUTION_PAR_POINT,
  calculerScore,
  noteCentiemesDepuisDemiPoints,
  pourcentageDepuisScore,
  type CritereNote,
} from './score';

/**
 * Moteur de score (HRP-083, `RG-EVA-04`, `CA-EVA-02`, `TST-014`).
 *
 * Le ticket demande qu'un score se justifie deux ans après : ces tests sont
 * donc le document qui dit **ce que vaut le cas de référence du produit**, y
 * compris là où la documentation se trompe.
 *
 * Jeu de cas limites (`HRP-100`, `CA-5`) :
 *
 * | Nature       | Cas éprouvé                                               |
 * | ------------ | --------------------------------------------------------- |
 * | Valeur nulle | rien de noté → `null` et non zéro ; tout écarté → `null`   |
 * | Valeur nulle | critère facultatif manquant ≠ critère obligatoire manquant |
 * | Borne        | grille de vingt critères, sans dérive cumulée              |
 * | Borne        | seuil de signification à la moitié de la grille (`CA-4`)   |
 * | Arrondi      | moitié vers le haut ; aucune contribution intermédiaire    |
 * | Arrondi      | plus fort reste sur les pondérations effectives            |
 * | Déterminisme | deux appels, mêmes entrées, même résultat                   |
 * | Concurrence  | **pas ici** — voir plus bas                                 |
 *
 * La **concurrence est hors de portée d'une fonction pure** : `calculerScore`
 * ne lit ni n'écrit rien. Ce qui se joue à plusieurs est l'enregistrement de
 * la saisie, tranché en base par une version optimiste (`HRP-082`), et il
 * s'éprouve dans `apps/api/src/performance/saisie.int.spec.ts`.
 */

const ECHELLE_1_5 = { maximum: 5 };

function critere(
  libelle: string,
  ponderationCentiemes: number,
  noteCentiemes: number | null,
  obligatoire = true,
): CritereNote {
  return { critereId: libelle, libelle, ponderationCentiemes, obligatoire, noteCentiemes };
}

// ---------------------------------------------------------------------------
// CA-1 — le cas de référence
// ---------------------------------------------------------------------------

describe('cas de référence — CA-EVA-02 / TST-014', () => {
  /** Notes 4,2 / 4,0 / 4,5 / 3,5 ; pondérations 40 / 25 / 20 / 15. */
  const CAS = [
    critere('Qualité', 4_000, 420),
    critere('Autonomie', 2_500, 400),
    critere('Collaboration', 2_000, 450),
    critere('Initiative', 1_500, 350),
  ];

  it('rend 4,11 sur 5, soit 82,2 %', () => {
    /*
     * **La documentation annonce 4,07 sur 5 (81,4 %), et ce chiffre est
     * faux.** Il n'est atteignable par aucun chemin, et c'est vérifiable :
     *
     *   4,2 × 0,40 = 1,680
     *   4,0 × 0,25 = 1,000
     *   4,5 × 0,20 = 0,900
     *   3,5 × 0,15 = 0,525
     *                -----
     *                4,105  →  4,11
     *
     * Les vingt-quatre façons d'apparier ces quatre notes à ces quatre
     * pondérations donnent des totaux de 3,915 à 4,175 ; aucune ne passe par
     * 4,07, et la plus proche (4,075) arrondit à 4,08. Ce n'est pas non plus
     * un artefact de virgule flottante : en IEEE 754 la même somme vaut
     * 4,1050000000000004.
     *
     * Le test consigne donc la valeur **exacte**, et cette note en explique
     * l'écart. Aligner le moteur sur 4,07 aurait demandé d'inventer un
     * arrondi qui n'existe pas — c'est-à-dire exactement ce que `RG-EVA-04`
     * cherche à empêcher. La correction de `index.html` est signalée au
     * ticket.
     */
    const resultat = calculerScore(ECHELLE_1_5, CAS);

    expect(resultat.scoreCentiemes).toBe(411);
    expect(resultat.pourcentageDixiemes).toBe(822);
    expect(resultat.provisoire).toBe(false);
  });

  it('la note 4,2 n’existe pas dans le vocabulaire des notes', () => {
    // Seconde raison pour laquelle `TST-014` n'est pas rejouable tel quel :
    // `HRP-075` a figé les notes en **demi-points**, et 4,2 n'en est pas un.
    // Le moteur, lui, calcule sur ce qui est enregistré — il ne redit pas ce
    // que la saisie a déjà refusé —, d'où un cas de référence qui se calcule
    // sans pouvoir se saisir.
    expect(demiPointsDepuis(4.2)).toBeNull();
    expect(demiPointsDepuis(4.5)).toBe(9);
  });

  it('conserve la contribution de chaque critère — CA-2', () => {
    const resultat = calculerScore(ECHELLE_1_5, CAS);

    expect(
      resultat.contributions.map((part) => [
        part.libelle,
        part.contributionMillioniemes / CONTRIBUTION_PAR_POINT,
      ]),
    ).toEqual([
      ['Qualité', 1.68],
      ['Autonomie', 1],
      ['Collaboration', 0.9],
      ['Initiative', 0.525],
    ]);
  });

  it('recopie le libellé du critère, qui ne se relira pas par jointure', () => {
    // Un critère renommé l'an prochain ne doit pas réécrire une évaluation
    // close (`HRP-043`, même règle que l'historique professionnel).
    const [part] = calculerScore(ECHELLE_1_5, CAS).contributions;
    expect(part).toMatchObject({ libelle: 'Qualité', ponderationCentiemes: 4_000 });
  });
});

// ---------------------------------------------------------------------------
// CA-4 — l'arrondi, une fois et à la fin
// ---------------------------------------------------------------------------

describe('arrondi — CA-4', () => {
  it('n’arrondit aucune contribution intermédiaire', () => {
    // 1/3 de la grille à 4,00 : la contribution vaut 1,333333… point. Elle
    // est conservée telle quelle ; l'arrondir à 1,33 trois fois donnerait
    // 3,99 au lieu de 4,00.
    const tiers = [critere('A', 3_333, 400), critere('B', 3_333, 400), critere('C', 3_334, 400)];

    const resultat = calculerScore(ECHELLE_1_5, tiers);

    expect(resultat.contributions.map((part) => part.contributionMillioniemes)).toEqual([
      1_333_200, 1_333_200, 1_333_600,
    ]);
    expect(resultat.scoreCentiemes).toBe(400);
  });

  it('arrondit la moitié vers le haut, comme on recompte à la main', () => {
    // Somme exacte 4,105 — pile sur une moitié de centième. « Au pair le
    // plus proche », que retient la plupart des bibliothèques décimales,
    // rendrait 4,10 ; personne ne recompte ainsi.
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('A', 5_000, 420),
      critere('B', 5_000, 401),
    ]);
    expect(resultat.sommeMillioniemes).toBe(4_105_000);
    expect(resultat.scoreCentiemes).toBe(411);
  });

  it('ne dérive pas sur une grille de vingt critères', () => {
    const grille = Array.from({ length: 20 }, (_, rang) => critere(`C${String(rang)}`, 500, 450));
    expect(calculerScore(ECHELLE_1_5, grille).scoreCentiemes).toBe(450);
  });
});

// ---------------------------------------------------------------------------
// CA-5 — le pourcentage suit l'échelle
// ---------------------------------------------------------------------------

describe('pourcentage — CA-5', () => {
  it('rapporte le score au maximum de l’échelle, pas à une base fixe', () => {
    // Le cas littéral du critère : 8,14 sur une échelle de 1 à 10 → 81,4 %.
    expect(pourcentageDepuisScore(814, 10)).toBe(814);
    // La même fraction sur une échelle de 1 à 5.
    expect(pourcentageDepuisScore(407, 5)).toBe(814);
  });

  it('se calcule sur l’échelle portée par le modèle', () => {
    const sur10 = calculerScore({ maximum: 10 }, [critere('A', 10_000, 814)]);
    expect(sur10).toMatchObject({ scoreCentiemes: 814, pourcentageDixiemes: 814 });
  });

  it('reste cohérent avec le score affiché', () => {
    // Les deux chiffres paraissent côte à côte : 4,11 ÷ 5 doit bien faire
    // 82,2 % pour qui pose la division. Déduire le pourcentage de la somme
    // exacte aurait affiché 82,1 % à côté de 4,11.
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('A', 5_000, 420),
      critere('B', 5_000, 401),
    ]);
    expect(resultat.scoreCentiemes).toBe(411);
    expect(resultat.pourcentageDixiemes).toBe(
      pourcentageDepuisScore(resultat.scoreCentiemes ?? 0, 5),
    );
  });
});

// ---------------------------------------------------------------------------
// CA-6 — le provisoire
// ---------------------------------------------------------------------------

describe('score provisoire — CA-6', () => {
  it('marque le score et nomme les critères manquants', () => {
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('Qualité', 6_000, 400),
      critere('Autonomie', 4_000, null),
    ]);

    expect(resultat.provisoire).toBe(true);
    expect(resultat.criteresManquants).toEqual([
      { critereId: 'Autonomie', libelle: 'Autonomie', obligatoire: true },
    ]);
    // La part notée voyage avec le score : « 2,40 sur 60 % de la grille » se
    // lit, « 2,40 sur 5 » se compare à tort à une évaluation complète.
    expect(resultat.ponderationNoteeCentiemes).toBe(6_000);
    expect(resultat.scoreCentiemes).toBe(240);
  });

  it('rend null plutôt que zéro quand rien n’est noté', () => {
    // Zéro est une note qu'un manager peut avoir donnée ; les confondre
    // ferait afficher « 0,00 / 5 » devant une grille vierge.
    const resultat = calculerScore(ECHELLE_1_5, [critere('Qualité', 10_000, null)]);

    expect(resultat.scoreCentiemes).toBeNull();
    expect(resultat.pourcentageDixiemes).toBeNull();
    expect(resultat.provisoire).toBe(true);
  });

  it('distingue un critère facultatif manquant d’un obligatoire', () => {
    // Le score reste provisoire dans les deux cas — il porte sur une part de
    // la grille —, mais `HRP-082` n'en refuse la soumission que pour un
    // critère obligatoire.
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('Qualité', 8_000, 400),
      critere('Bonus', 2_000, null, false),
    ]);

    expect(resultat.provisoire).toBe(true);
    expect(resultat.criteresManquants[0]?.obligatoire).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// CA-7 — l'arithmétique
// ---------------------------------------------------------------------------

describe('arithmétique exacte — CA-7', () => {
  it('n’accumule aucune erreur sur des valeurs piégeuses', () => {
    // 0,1 + 0,2 !== 0,3 en flottant. Ici, trois critères à 33,33 / 33,33 /
    // 33,34 % notés 1,00, 2,00 et 3,00 : le résultat doit tomber juste.
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('A', 3_333, 100),
      critere('B', 3_333, 200),
      critere('C', 3_334, 300),
    ]);

    // 0,3333 + 0,6666 + 1,0002 = 2,0001, arrondi à 2,00.
    expect(resultat.sommeMillioniemes).toBe(2_000_100);
    expect(resultat.scoreCentiemes).toBe(200);
  });

  it('ne manipule que des entiers', () => {
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('A', 3_333, 420),
      critere('B', 6_667, 350),
    ]);

    for (const valeur of [
      resultat.scoreCentiemes,
      resultat.pourcentageDixiemes,
      resultat.sommeMillioniemes,
      ...resultat.contributions.map((part) => part.contributionMillioniemes),
    ]) {
      expect(Number.isInteger(valeur)).toBe(true);
    }
  });

  it('traduit une note enregistrée en demi-points', () => {
    // 9 demi-points = 4,5 points = 450 centièmes.
    expect(noteCentiemesDepuisDemiPoints(9)).toBe(450);
    expect(noteCentiemesDepuisDemiPoints(7)).toBe(350);
  });
});

// ---------------------------------------------------------------------------
// CA-3 — la reproductibilité
// ---------------------------------------------------------------------------

describe('reproductibilité — CA-3', () => {
  it('rend deux fois le même résultat sur les mêmes entrées', () => {
    // La fonction est pure : ni base, ni horloge, ni hasard. C'est ce qui
    // rend le recalcul d'une évaluation ancienne mécanique — reste à lui
    // présenter les mêmes entrées, ce dont la version figée du modèle
    // (`HRP-078`) et le verrou d'une grille en service (`HRP-080`) se
    // chargent.
    const entrees = [critere('A', 4_000, 420), critere('B', 6_000, 350)];
    expect(calculerScore(ECHELLE_1_5, entrees)).toEqual(calculerScore(ECHELLE_1_5, entrees));
  });
});

// ---------------------------------------------------------------------------
// HRP-084 — le critère non applicable
// ---------------------------------------------------------------------------

describe('redistribution — HRP-084, RG-EVA-04', () => {
  /** Le cas de `CA-1` : 40 / 25 / 20 / 15, le critère à 20 % écarté. */
  const AVEC_EXCLUSION = [
    critere('Qualité', 4_000, 400),
    critere('Autonomie', 2_500, 400),
    { ...critere('Encadrement', 2_000, null), nonApplicable: true },
    critere('Initiative', 1_500, 400),
  ];

  it('ramène les poids restants à 100 % en gardant leurs proportions — CA-1', () => {
    const resultat = calculerScore(ECHELLE_1_5, AVEC_EXCLUSION);

    expect(
      resultat.contributions.map((part) => [part.libelle, part.ponderationEffectiveCentiemes]),
    ).toEqual([
      ['Qualité', 5_000],
      ['Autonomie', 3_125],
      ['Initiative', 1_875],
    ]);
    // `RG-EVA-03` sous les yeux du lecteur : la somme fait exactement cent.
    expect(
      resultat.contributions.reduce((total, part) => total + part.ponderationEffectiveCentiemes, 0),
    ).toBe(PONDERATION_TOTALE);
  });

  it('divise par la base applicable, sans passer par un poids réécrit', () => {
    // Trois critères notés 4,00 : quelle que soit la redistribution, le score
    // vaut 4,00 — ce qui ne serait pas vrai si l'on sommait des poids
    // arrondis.
    expect(calculerScore(ECHELLE_1_5, AVEC_EXCLUSION).scoreCentiemes).toBe(400);
  });

  it('annonce que la base de calcul diffère — CA-5', () => {
    const resultat = calculerScore(ECHELLE_1_5, AVEC_EXCLUSION);

    // Comparer deux scores calculés sur des bases différentes sans le dire
    // reviendrait à comparer deux grilles en les présentant comme une seule.
    expect(resultat.redistribue).toBe(true);
    expect(resultat.baseCentiemes).toBe(8_000);
    expect(resultat.criteresExclus).toEqual([
      { critereId: 'Encadrement', libelle: 'Encadrement', ponderationCentiemes: 2_000 },
    ]);
  });

  it('un critère écarté n’est pas un critère oublié', () => {
    // Le distinguer est tout l'intérêt : « sans objet » est une décision,
    // « non noté » un travail à finir.
    const resultat = calculerScore(ECHELLE_1_5, AVEC_EXCLUSION);
    expect(resultat.criteresManquants).toEqual([]);
    expect(resultat.provisoire).toBe(false);
  });

  it('laisse la base à cent et le drapeau à faux quand rien n’est écarté', () => {
    const resultat = calculerScore(ECHELLE_1_5, [critere('A', 10_000, 420)]);

    expect(resultat).toMatchObject({ baseCentiemes: PONDERATION_TOTALE, redistribue: false });
    // La pondération effective vaut celle de la grille : la redistribution
    // sans exclusion est l'identité, et non un calcul de plus.
    expect(resultat.contributions[0]?.ponderationEffectiveCentiemes).toBe(10_000);
  });

  it('attribue le centième restant au plus fort reste', () => {
    // 10 % et 20 % sur une base de 30 % : 33,33… et 66,66…. Arrondis chacun
    // de son côté, ils totaliseraient 99,99 %.
    const resultat = calculerScore(ECHELLE_1_5, [
      critere('Petit', 1_000, 400),
      critere('Grand', 2_000, 400),
      { ...critere('Écarté', 7_000, null), nonApplicable: true },
    ]);

    expect(resultat.contributions.map((part) => part.ponderationEffectiveCentiemes)).toEqual([
      3_333, 6_667,
    ]);
    expect(
      resultat.contributions.reduce((total, part) => total + part.ponderationEffectiveCentiemes, 0),
    ).toBe(PONDERATION_TOTALE);
  });

  it('rend un score nul plutôt que zéro si tout est écarté', () => {
    const resultat = calculerScore(ECHELLE_1_5, [
      { ...critere('A', 10_000, null), nonApplicable: true },
    ]);

    expect(resultat.scoreCentiemes).toBeNull();
    expect(resultat.baseCentiemes).toBe(0);
  });

  it('pose le seuil de signification à la moitié de la grille — CA-4', () => {
    // « Plus de la moitié écartée » est refusé ; exactement la moitié passe.
    expect(BASE_MINIMALE_CENTIEMES).toBe(PONDERATION_TOTALE / 2);

    const moitie = calculerScore(ECHELLE_1_5, [
      critere('A', 5_000, 400),
      { ...critere('B', 5_000, null), nonApplicable: true },
    ]);
    expect(moitie.baseCentiemes).toBe(BASE_MINIMALE_CENTIEMES);
  });
});

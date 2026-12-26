import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, findSystemRole, type Permission } from '../auth/permissions';
import {
  CODES_INDICATEUR,
  INDICATEURS,
  INDICATEURS_LISTE,
  SEUIL_REIDENTIFICATION,
  construireResultat,
  INDICATEURS_HORS_SEUIL,
  indicateursLisibles,
  joursParPersonneCentiemes,
  libelleTranche,
  motifMasquage,
  moyenneParPersonneCentiemes,
  partCentiemes,
  periodeSchema,
  tableauDeBordSchema,
  trancheDistribution,
  turnoverCentiemes,
  CODES_INDICATEUR as CODES,
  INDICATEURS_PAR_SECTION,
  SECTIONS_TABLEAU_BORD,
  JOURS_HORIZON_ALERTE,
  sectionsLisibles,
  type CalculBrut,
} from './indicateurs';

const PERIODE = { debut: '2026-01-01', fin: '2026-12-31' };
const CADRE = { periode: PERIODE, instant: '2026-06-15' };

function brut(valeur: number | null, series?: CalculBrut['series']): CalculBrut {
  return series ? { valeur, series } : { valeur };
}

describe('le registre — CA-1, CA-6', () => {
  it('déclare chaque code une seule fois, avec sa définition et sa formule', () => {
    expect(INDICATEURS_LISTE).toHaveLength(CODES_INDICATEUR.length);

    for (const indicateur of INDICATEURS_LISTE) {
      expect(indicateur.definition.length).toBeGreaterThan(20);
      expect(indicateur.formule.length).toBeGreaterThan(20);
      expect(indicateur.sources.length).toBeGreaterThan(0);
    }
  });

  it('indexe chaque indicateur sous son propre code', () => {
    for (const code of CODES_INDICATEUR) {
      expect(INDICATEURS[code].code).toBe(code);
    }
  });

  it('rend la définition, la formule et la période avec la valeur', () => {
    const resultat = construireResultat(INDICATEURS.turnover, CADRE, 100, brut(737));

    expect(resultat.definition).toBe(INDICATEURS.turnover.definition);
    expect(resultat.formule).toBe(INDICATEURS.turnover.formule);
    expect(resultat.unite).toBe('CENTIEMES_POURCENT');
  });

  /*
   * Le piège de `HRP-062` : une permission que tout le monde détient en
   * portée `propre` répond « oui » à n'importe qui, et un indicateur qui s'en
   * réclamerait ne serait protégé que sur le papier.
   */
  it('ne déclare aucune permission que le rôle Employé implicite accorde', () => {
    const employe = findSystemRole(ROLES.EMPLOYEE);
    const universelles = new Set<Permission>(employe?.permissions ?? []);

    for (const indicateur of INDICATEURS_LISTE) {
      if (indicateur.permission) {
        expect(universelles.has(indicateur.permission)).toBe(false);
      }
    }
  });
});

describe('la période — CA-7', () => {
  it('rend les bornes telles qu’elles ont été appliquées, et les dit incluses', () => {
    const resultat = construireResultat(INDICATEURS.effectif, CADRE, 10, brut(10));

    expect(resultat.reference).toEqual({
      type: 'PERIODE',
      debut: '2026-01-01',
      fin: '2026-12-31',
      bornes: 'INCLUSES',
    });
  });

  it('accepte une période d’un seul jour', () => {
    expect(periodeSchema.parse({ debut: '2026-03-01', fin: '2026-03-01' }).fin).toBe('2026-03-01');
  });

  it('refuse une fin antérieure au début', () => {
    expect(() => periodeSchema.parse({ debut: '2026-03-02', fin: '2026-03-01' })).toThrow();
  });

  it('refuse un sélecteur de périmètre : il vient de la portée', () => {
    expect(() =>
      periodeSchema.parse({ debut: '2026-01-01', fin: '2026-01-31', departementId: 'd-1' }),
    ).toThrow();
  });
});

describe('le turnover — CA-2, RG-REP-01', () => {
  /*
   * Cas calculé à la main : 7 départs, 100 personnes au premier janvier, 90
   * au trente-et-un décembre. Effectif moyen = 95. 7 ÷ 95 = 7,368421…, soit
   * 7,37 % une fois arrondi au centième, moitié vers le haut.
   */
  it('applique départs ÷ effectif moyen sur le cas de référence', () => {
    expect(turnoverCentiemes(7, 100, 90)).toBe(737);
  });

  it('accepte un effectif moyen non entier sans arrondir avant la division', () => {
    // Moyenne de 10 et 11 = 10,5 ; 3 ÷ 10,5 = 28,5714…, soit 28,57 %.
    expect(turnoverCentiemes(3, 10, 11)).toBe(2857);
  });

  it('rend null plutôt que zéro quand il n’y a personne à compter', () => {
    expect(turnoverCentiemes(0, 0, 0)).toBeNull();
  });

  it('rend 100 % quand tout l’effectif est parti', () => {
    expect(turnoverCentiemes(10, 10, 10)).toBe(10_000);
  });
});

describe('les autres formules', () => {
  it('rend une part en centièmes de pour cent', () => {
    expect(partCentiemes(7, 9)).toBe(7778); // 77,777… → 77,78 %
  });

  it('distingue « rien d’attendu » de « rien de fait »', () => {
    expect(partCentiemes(0, 0)).toBeNull();
    expect(partCentiemes(0, 4)).toBe(0);
  });

  it('convertit les demi-journées en centièmes de jour sans arrondi intermédiaire', () => {
    // 15 demi-journées pour 4 personnes = 7,5 jours ÷ 4 = 1,875 → 1,88 jour.
    expect(joursParPersonneCentiemes(15, 4)).toBe(188);
  });

  it('rend une moyenne par personne en centièmes', () => {
    expect(moyenneParPersonneCentiemes(25, 4)).toBe(625);
    expect(moyenneParPersonneCentiemes(25, 0)).toBeNull();
  });

  it('range un pourcentage dans sa tranche, cent pour cent compris', () => {
    // Le pourcentage est en dixièmes : 100 % vaut 1 000 (`HRP-083`).
    expect(trancheDistribution(0)).toBe(0);
    expect(trancheDistribution(99)).toBe(0);
    expect(trancheDistribution(100)).toBe(1);
    expect(trancheDistribution(822)).toBe(8);
    expect(trancheDistribution(900)).toBe(9);
    expect(trancheDistribution(1000)).toBe(9);
    expect(libelleTranche(9)).toBe('90 – 100 %');
  });
});

describe('le seuil de ré-identification — CA-5', () => {
  it('masque la valeur sous cinq personnes et dit pourquoi', () => {
    const resultat = construireResultat(INDICATEURS.effectif, CADRE, 4, brut(4));

    expect(resultat.masque).toBe(true);
    expect(resultat.valeur).toBeNull();
    expect(resultat.motifMasquage).toBe('EFFECTIF_INSUFFISANT');
    // La population reste lisible : c'est elle qui explique le masquage.
    expect(resultat.population).toBe(4);
  });

  it('laisse passer la valeur à partir de cinq', () => {
    const resultat = construireResultat(INDICATEURS.effectif, CADRE, 5, brut(5));

    expect(resultat.masque).toBe(false);
    expect(resultat.valeur).toBe(5);
    expect(resultat.motifMasquage).toBeNull();
  });

  it('masque aussi ligne à ligne : un total suffisant ne couvre pas un petit groupe', () => {
    const resultat = construireResultat(
      INDICATEURS.repartition_departement,
      CADRE,
      40,
      brut(40, [
        { cle: 'd-1', libelle: 'Ingénierie', population: 36, valeur: 36 },
        { cle: 'd-2', libelle: 'Direction juridique', population: 4, valeur: 4 },
      ]),
    );

    expect(resultat.masque).toBe(false);
    expect(resultat.series[0]).toMatchObject({ valeur: 36, masque: false });
    expect(resultat.series[1]).toMatchObject({
      valeur: null,
      masque: true,
      motifMasquage: 'EFFECTIF_INSUFFISANT',
    });
    // Le libellé reste : masquer le chiffre n'est pas effacer la ligne.
    expect(resultat.series[1]?.libelle).toBe('Direction juridique');
  });

  it('masque toutes les lignes dès que la population globale est sous le seuil', () => {
    const resultat = construireResultat(
      INDICATEURS.repartition_departement,
      CADRE,
      3,
      brut(3, [{ cle: 'd-1', libelle: 'Ingénierie', population: 3, valeur: 3 }]),
    );

    expect(resultat.series.every((l) => l.masque)).toBe(true);
  });

  it('ne masque pas un effectif quand l’appelant lève le seuil — zéro compris', () => {
    const resultat = construireResultat(
      INDICATEURS.repartition_departement,
      CADRE,
      3,
      brut(3, [
        { cle: 'd-1', libelle: 'Ingénierie', population: 3, valeur: 3 },
        { cle: 'd-2', libelle: 'Finance', population: 0, valeur: 0 },
      ]),
      true,
    );

    expect(resultat.masque).toBe(false);
    expect(resultat.valeur).toBe(3);
    expect(resultat.series.map((l) => [l.valeur, l.masque])).toEqual([
      [3, false],
      [0, false],
    ]);
    expect(resultat.compositionMasquee).toBe(false);
  });

  it('ne lève le seuil que pour les indicateurs déclarés', () => {
    expect(INDICATEURS_HORS_SEUIL).toEqual([
      'effectif',
      'repartition_departement',
      'entrees',
      'sorties',
      'turnover',
    ]);
    const solde = construireResultat(INDICATEURS.solde_moyen, CADRE, 3, brut(1), true);

    expect(solde).toMatchObject({ masque: true, valeur: null, compositionMasquee: true });
  });

  it('pose le seuil à cinq, et le dit', () => {
    expect(SEUIL_REIDENTIFICATION).toBe(5);
    expect(motifMasquage(SEUIL_REIDENTIFICATION - 1)).toBe('EFFECTIF_INSUFFISANT');
    expect(motifMasquage(SEUIL_REIDENTIFICATION)).toBeNull();
  });
});

describe('le catalogue filtré — CA-4', () => {
  it('écarte un indicateur dont la permission supplémentaire manque', () => {
    const codes = indicateursLisibles(() => false).map((i) => i.code);

    expect(codes).not.toContain('distribution_scores');
    expect(codes).toContain('effectif');
  });

  it('le rend à qui détient la supervision', () => {
    const codes = indicateursLisibles(
      (p) => p === PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER,
    ).map((i) => i.code);

    expect(codes).toContain('distribution_scores');
  });

  it('rend tout le registre à qui détient les trois permissions déclarées', () => {
    const codes = indicateursLisibles(() => true).map((i) => i.code);

    expect(codes).toHaveLength(CODES_INDICATEUR.length);
  });
});

// ---------------------------------------------------------------------------
// HRP-096 — temporalité, sections, périmètre
// ---------------------------------------------------------------------------

describe('la temporalité — HRP-096', () => {
  it('rend un instant, et aucune période, pour une alerte', () => {
    const resultat = construireResultat(INDICATEURS.demandes_en_attente, CADRE, 40, brut(7));

    expect(resultat.reference).toEqual({ type: 'INSTANT', date: '2026-06-15' });
  });

  /*
   * La forme est ce qui tient la règle : un indicateur d'instant n'a aucun
   * champ où la période sélectionnée pourrait entrer, et ne peut donc pas
   * laisser croire qu'elle l'a produit.
   */
  it('ne laisse aucune place à la période dans la référence d’une alerte', () => {
    const resultat = construireResultat(INDICATEURS.documents_expirant, CADRE, 40, brut(3));

    expect(JSON.stringify(resultat.reference)).not.toContain('2026-01-01');
    expect(JSON.stringify(resultat.reference)).not.toContain('bornes');
  });

  it('déclare les quatre alertes et les absents du jour en instant, et tout le reste en période', () => {
    const instants = INDICATEURS_LISTE.filter((i) => i.temporalite === 'INSTANT').map(
      (i) => i.code,
    );

    expect(instants).toEqual([
      'absents_aujourdhui',
      'absences_a_venir',
      'documents_expirant',
      'evaluations_en_retard',
      'demandes_en_attente',
    ]);
  });

  it('pose un seul horizon d’alerte, et le dit dans les formules', () => {
    expect(JOURS_HORIZON_ALERTE).toBe(30);
    expect(INDICATEURS.absences_a_venir.formule).toContain('30');
    expect(INDICATEURS.documents_expirant.formule).toContain('30');
  });
});

describe('les sections du tableau de bord — CA-1, CA-3', () => {
  /*
   * Un indicateur déclaré mais rangé nulle part n'apparaîtrait sur aucun
   * écran : c'est la façon la plus discrète de livrer une promesse vide.
   */
  it('range chaque indicateur dans exactement une section', () => {
    const ranges = SECTIONS_TABLEAU_BORD.flatMap((s) => INDICATEURS_PAR_SECTION[s]);

    expect([...ranges].sort()).toEqual([...CODES].sort());
    expect(new Set(ranges).size).toBe(ranges.length);
  });

  it('rend les quatre sections à qui détient tout', () => {
    const sections = sectionsLisibles(() => true);

    expect(sections.map((s) => s.code)).toEqual(['EFFECTIFS', 'CONGES', 'PERFORMANCE', 'ALERTES']);
  });

  it('écarte les indicateurs dont la permission manque, sans toucher aux autres', () => {
    const sections = sectionsLisibles((p) => p === PERMISSIONS.CONGES_DEMANDE_VALIDER);
    const alertes = sections.find((s) => s.code === 'ALERTES');

    expect(alertes?.codes).toEqual(['evaluations_en_retard', 'demandes_en_attente']);
    expect(sections.find((s) => s.code === 'PERFORMANCE')?.codes).toEqual([
      'completion_evaluations',
    ]);
  });

  /*
   * `CA-3` : un titre suivi du vide se lit comme une panne (`HRP-069`), et
   * un bloc fermé fait chercher un droit qu'on n'aura jamais.
   */
  it('fait disparaître une section dont plus aucun indicateur n’est lisible', () => {
    const registreFerme = sectionsLisibles(() => false);

    expect(registreFerme.map((s) => s.code)).not.toContain('ALERTES_FERMEES');
    // Les trois alertes sous permission tombent ; `evaluations_en_retard`,
    // qui n'en demande aucune, tient la section debout — et c'est voulu.
    expect(registreFerme.find((s) => s.code === 'ALERTES')?.codes).toEqual([
      'evaluations_en_retard',
    ]);
  });
});

describe('le sélecteur du tableau de bord — HRP-096', () => {
  it('accepte un resserrement par département et par site', () => {
    const selecteur = tableauDeBordSchema.parse({
      debut: '2026-01-01',
      fin: '2026-12-31',
      departementId: '0199a1b2-c3d4-7e8f-9012-3456789abcde',
    });

    expect(selecteur.departementId).toBe('0199a1b2-c3d4-7e8f-9012-3456789abcde');
  });

  it('refuse un identifiant qui n’en est pas un', () => {
    expect(() =>
      tableauDeBordSchema.parse({ debut: '2026-01-01', fin: '2026-12-31', departementId: 'd-1' }),
    ).toThrow();
  });

  it('refuse tout autre sélecteur de population plutôt que de l’ignorer', () => {
    expect(() =>
      tableauDeBordSchema.parse({ debut: '2026-01-01', fin: '2026-12-31', gradeId: 'g-1' }),
    ).toThrow();
  });

  it('refuse une fin antérieure au début, comme la période seule', () => {
    expect(() => tableauDeBordSchema.parse({ debut: '2026-03-02', fin: '2026-03-01' })).toThrow();
  });
});

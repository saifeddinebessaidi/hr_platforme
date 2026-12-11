import { describe, expect, it } from 'vitest';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { CODES_INDICATEUR, INDICATEURS } from './indicateurs';
import {
  COMPATIBILITE_INDICATEURS,
  DOMAINES_RAPPORT,
  PLAFOND_CALCULS,
  REFUS_GENERATEUR,
  SEUIL_AVERTISSEMENT_CALCULS,
  SEUIL_TACHE_DE_FOND_CALCULS,
  SOUS_PERIODES_MAX,
  calculRapportSchema,
  catalogueGenerateur,
  confirmationRequise,
  decouperPeriode,
  definitionRapportSchema,
  dimensionsCompatibles,
  dimensionsDe,
  estimerCout,
  indicateursCompatibles,
  partagesRapportSchema,
  porteDuLecteur,
  rapportComposeSchema,
  verifierDefinition,
  visualisationsCompatibles,
  type DefinitionRapport,
} from './generateur';

/**
 * Générateur de rapports configurable (`HRP-132`) — ce qui se décide sans
 * base : la compatibilité (`CA-1`), la forme fermée de la définition
 * (`CA-7`), le découpage de la période et l'estimation du coût (`CA-6`).
 */

const TOUT = () => true;
const RIEN = () => false;
const seulement =
  (...permissions: Permission[]) =>
  (p: Permission) =>
    permissions.includes(p);

const DEPARTEMENT = '01930000-0000-7000-8000-000000000d01';
const SITE = '01930000-0000-7000-8000-000000000501';
const GRADE = '01930000-0000-7000-8000-000000000601';

const definition = (surcharge: Partial<DefinitionRapport> = {}): DefinitionRapport => ({
  version: 1,
  domaine: 'EMPLOYES',
  indicateurs: ['turnover'],
  dimensions: [],
  granularite: null,
  periode: { debut: '2026-01-01', fin: '2026-12-31' },
  filtres: {},
  visualisation: 'TABLEAU',
  ...surcharge,
});

describe('la compatibilité — HRP-132, CA-1', () => {
  it('range chaque indicateur du registre dans un domaine déclaré', () => {
    for (const code of CODES_INDICATEUR) {
      expect(DOMAINES_RAPPORT).toContain(COMPATIBILITE_INDICATEURS[code].domaine);
    }
  });

  it('déduit la période de la temporalité, jamais d’une déclaration', () => {
    for (const code of CODES_INDICATEUR) {
      expect(dimensionsDe(code).includes('PERIODE')).toBe(
        INDICATEURS[code].temporalite === 'PERIODE',
      );
    }
    // Une alerte décrit un instant : elle ne se découpe pas dans le temps.
    expect(dimensionsDe('documents_expirant')).toEqual(['DEPARTEMENT', 'SITE', 'GRADE']);
  });

  it('refuse de découper une répartition par département par le département', () => {
    expect(dimensionsDe('repartition_departement')).toEqual(['SITE', 'GRADE', 'PERIODE']);
    expect(dimensionsCompatibles(['turnover', 'repartition_departement'])).toEqual([
      'SITE',
      'GRADE',
      'PERIODE',
    ]);
    expect(dimensionsCompatibles(['turnover', 'documents_expirant'])).toEqual([
      'DEPARTEMENT',
      'SITE',
      'GRADE',
    ]);
  });

  it('ne propose que les indicateurs du domaine et des dimensions choisis', () => {
    const codes = indicateursCompatibles('EMPLOYES', ['DEPARTEMENT', 'PERIODE'], TOUT).map(
      (i) => i.code,
    );
    expect(codes).toEqual(['effectif', 'entrees', 'sorties', 'turnover']);
  });

  it('applique la permission supplémentaire d’un indicateur, comme le tableau de bord', () => {
    const avec = indicateursCompatibles('EVALUATIONS', [], TOUT).map((i) => i.code);
    const sans = indicateursCompatibles('EVALUATIONS', [], RIEN).map((i) => i.code);
    expect(avec).toContain('distribution_scores');
    expect(sans).not.toContain('distribution_scores');
    expect(sans).toContain('completion_evaluations');
  });

  it('ne propose pas un domaine vide — postes et primes n’ont encore aucun indicateur', () => {
    const domaines = catalogueGenerateur(TOUT).map((d) => d.code);
    expect(domaines).toEqual(['EMPLOYES', 'CONGES', 'EVALUATIONS']);
    const employes = catalogueGenerateur(RIEN).find((d) => d.code === 'EMPLOYES');
    // `documents_expirant` exige un droit sur les documents.
    expect(employes?.indicateurs.map((i) => i.code)).not.toContain('documents_expirant');
    expect(employes?.indicateurs[0]?.dimensions).toEqual(dimensionsDe('effectif'));
  });

  it('accorde la courbe au temps, les barres à un axe, et le seul tableau à une série', () => {
    expect(visualisationsCompatibles(['turnover'], [])).toEqual(['TABLEAU']);
    expect(visualisationsCompatibles(['turnover'], ['SITE'])).toEqual(['TABLEAU', 'BARRES']);
    expect(visualisationsCompatibles(['turnover'], ['PERIODE'])).toEqual([
      'TABLEAU',
      'BARRES',
      'COURBE',
    ]);
    expect(visualisationsCompatibles(['repartition_departement'], ['PERIODE'])).toEqual([
      'TABLEAU',
    ]);
  });
});

describe('la porte du lecteur — CA-3', () => {
  it('préfère la porte RH, puis celle de l’équipe', () => {
    expect(porteDuLecteur(['turnover'], TOUT)).toBe('RH');
    expect(porteDuLecteur(['turnover'], seulement(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER))).toBe(
      'EQUIPE',
    );
    expect(porteDuLecteur(['turnover'], RIEN)).toBeNull();
  });

  it('n’ouvre pas un rapport dont aucun indicateur n’est lisible', () => {
    expect(
      porteDuLecteur(['distribution_scores'], seulement(PERMISSIONS.RAPPORTS_RH_CONSULTER)),
    ).toBeNull();
    expect(
      porteDuLecteur(
        ['distribution_scores'],
        seulement(PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER),
      ),
    ).toBe('RH');
  });
});

describe('le découpage de la période', () => {
  it('rogne les mois aux bornes', () => {
    expect(decouperPeriode({ debut: '2026-01-15', fin: '2026-03-14' }, 'MOIS')).toEqual([
      { cle: '2026-01', debut: '2026-01-15', fin: '2026-01-31' },
      { cle: '2026-02', debut: '2026-02-01', fin: '2026-02-28' },
      { cle: '2026-03', debut: '2026-03-01', fin: '2026-03-14' },
    ]);
  });

  it('aligne les trimestres et les années sur le calendrier civil', () => {
    expect(decouperPeriode({ debut: '2026-02-10', fin: '2026-07-01' }, 'TRIMESTRE')).toEqual([
      { cle: '2026-T1', debut: '2026-02-10', fin: '2026-03-31' },
      { cle: '2026-T2', debut: '2026-04-01', fin: '2026-06-30' },
      { cle: '2026-T3', debut: '2026-07-01', fin: '2026-07-01' },
    ]);
    expect(decouperPeriode({ debut: '2025-06-01', fin: '2026-02-01' }, 'ANNEE')).toEqual([
      { cle: '2025', debut: '2025-06-01', fin: '2025-12-31' },
      { cle: '2026', debut: '2026-01-01', fin: '2026-02-01' },
    ]);
  });

  it('s’arrête un cran après le plafond, quelle que soit la période', () => {
    const decoupe = decouperPeriode({ debut: '2000-01-01', fin: '2026-12-31' }, 'MOIS');
    expect(decoupe).toHaveLength(SOUS_PERIODES_MAX + 1);
  });
});

describe('la définition — CA-1, CA-7', () => {
  it('accepte une définition bien formée, sans refus', () => {
    expect(verifierDefinition(definition())).toEqual([]);
    expect(definitionRapportSchema.safeParse(definition()).success).toBe(true);
  });

  it('nomme chaque refus en une passe', () => {
    const refus = verifierDefinition(
      definition({
        domaine: 'CONGES',
        indicateurs: ['turnover', 'turnover', 'repartition_departement'],
        dimensions: ['DEPARTEMENT', 'DEPARTEMENT'],
        granularite: 'MOIS',
        filtres: { departementId: DEPARTEMENT },
        visualisation: 'COURBE',
      }),
    ).map((r) => r.rule);
    expect(refus).toEqual(
      expect.arrayContaining([
        REFUS_GENERATEUR.INDICATEURS_EN_DOUBLE,
        REFUS_GENERATEUR.DIMENSIONS_EN_DOUBLE,
        REFUS_GENERATEUR.INDICATEUR_HORS_DOMAINE,
        REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE,
        REFUS_GENERATEUR.GRANULARITE_SANS_PERIODE,
        REFUS_GENERATEUR.FILTRE_ET_DIMENSION,
        REFUS_GENERATEUR.VISUALISATION_INCOMPATIBLE,
      ]),
    );
  });

  it('exige la granularité d’un découpage par période, et en borne le nombre', () => {
    expect(verifierDefinition(definition({ dimensions: ['PERIODE'] })).map((r) => r.rule)).toEqual([
      REFUS_GENERATEUR.GRANULARITE_REQUISE,
    ]);
    const trop = verifierDefinition(
      definition({
        dimensions: ['PERIODE'],
        granularite: 'MOIS',
        periode: { debut: '2023-01-01', fin: '2026-12-31' },
      }),
    );
    expect(trop).toEqual([
      {
        field: 'granularite',
        rule: REFUS_GENERATEUR.TROP_DE_SOUS_PERIODES,
        params: { nombre: SOUS_PERIODES_MAX + 1, maximum: SOUS_PERIODES_MAX },
      },
    ]);
  });

  it('refuse de filtrer et de découper sur le même axe, site et grade compris', () => {
    const refus = verifierDefinition(
      definition({
        dimensions: ['SITE', 'GRADE'],
        filtres: { siteId: SITE, gradeId: null },
      }),
    );
    expect(refus.map((r) => r.params?.['dimension'])).toEqual(['SITE', 'GRADE']);
    expect(
      verifierDefinition(definition({ dimensions: ['SITE'], filtres: { gradeId: GRADE } })),
    ).toEqual([]);
  });

  it('refuse toute clé inconnue, à chaque niveau — CA-7', () => {
    for (const intrus of [
      { ...definition(), requete: 'SELECT 1' },
      { ...definition(), filtres: { formule: 'a+b' } },
      { ...definition(), periode: { debut: '2026-01-01', fin: '2026-12-31', sql: 'x' } },
    ]) {
      expect(definitionRapportSchema.safeParse(intrus).success).toBe(false);
    }
    expect(
      definitionRapportSchema.safeParse({ ...definition(), indicateurs: ['inconnu'] }).success,
    ).toBe(false);
  });

  it('refuse des bornes inversées une seule fois, sans rejouer les règles', () => {
    const lue = definitionRapportSchema.safeParse(
      definition({
        dimensions: ['PERIODE'],
        granularite: null,
        periode: { debut: '2026-12-31', fin: '2026-01-01' },
      }),
    );
    expect(lue.success).toBe(false);
    expect(lue.error?.issues).toHaveLength(1);
    expect(lue.error?.issues[0]?.path).toEqual(['periode', 'fin']);
  });

  it('porte la règle métier dans les paramètres du refus', () => {
    const lue = definitionRapportSchema.safeParse(
      definition({ indicateurs: ['repartition_departement'], dimensions: ['DEPARTEMENT'] }),
    );
    const issue = lue.error?.issues[0] as { params?: Record<string, unknown> } | undefined;
    expect(issue?.params).toMatchObject({
      rule: REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE,
      indicateur: 'repartition_departement',
      dimension: 'DEPARTEMENT',
    });
  });

  it('ferme le calcul, l’enregistrement et le partage — CA-7', () => {
    expect(calculRapportSchema.safeParse({ definition: definition(), sql: 'x' }).success).toBe(
      false,
    );
    expect(rapportComposeSchema.safeParse({ nom: '  ', definition: definition() }).success).toBe(
      false,
    );
    expect(partagesRapportSchema.safeParse({ destinataires: ['a@b.tn'] }).success).toBe(false);
  });
});

describe('le coût — CA-6', () => {
  it('compte la ligne des totaux et le comptage de population', () => {
    expect(estimerCout(1, [])).toEqual({
      cardinalites: [],
      cellules: 1,
      calculs: 2,
      niveau: 'IMMEDIAT',
    });
    // 12 × 3 cellules, plus les totaux, fois (4 indicateurs + population).
    expect(estimerCout(4, [12, 3])).toMatchObject({ cellules: 36, calculs: 185 });
  });

  it('range chaque combinaison à son niveau, seuils exclus', () => {
    const niveau = (calculs: number) => estimerCout(calculs - 1, []).niveau;
    // Sans axe, une cellule : `calculs = indicateurs + 1`.
    expect(niveau(SEUIL_AVERTISSEMENT_CALCULS)).toBe('IMMEDIAT');
    expect(niveau(SEUIL_AVERTISSEMENT_CALCULS + 1)).toBe('AVERTISSEMENT');
    expect(niveau(SEUIL_TACHE_DE_FOND_CALCULS)).toBe('AVERTISSEMENT');
    expect(niveau(SEUIL_TACHE_DE_FOND_CALCULS + 1)).toBe('TACHE_DE_FOND');
    expect(niveau(PLAFOND_CALCULS)).toBe('TACHE_DE_FOND');
    expect(niveau(PLAFOND_CALCULS + 1)).toBe('REFUSE');
  });

  it('ne demande une confirmation que s’il y a un coût', () => {
    expect(confirmationRequise('IMMEDIAT')).toBe(false);
    expect(confirmationRequise('AVERTISSEMENT')).toBe(true);
    expect(confirmationRequise('TACHE_DE_FOND')).toBe(true);
    expect(confirmationRequise('REFUSE')).toBe(false);
  });
});

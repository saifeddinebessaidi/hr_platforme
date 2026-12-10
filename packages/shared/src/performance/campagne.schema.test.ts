import { describe, expect, it } from 'vitest';
import {
  CHARGE_EVALUATION_MAX,
  STATUTS_CAMPAGNE_VERROUILLANTS,
  campagneVerrouilleSaGrille,
  REFUS_CAMPAGNE,
  anomaliesBloquantes,
  apercuDepuis,
  creerCampagneSchema,
  criteresEligibiliteSchema,
  dossiersRetenus,
  estEvaluable,
  moisRevolus,
  type CriteresEligibilite,
  type DossierEligible,
} from './campagne.schema';
import { SEUILS_RAPPEL_DEFAUT, SEUIL_RAPPEL_MAX } from './rappels';

/**
 * Sélection des éligibles et détection des anomalies (HRP-078, `CA-4`,
 * `CA-5`, `CA-6`).
 *
 * Tout s'éprouve sans base : « qui la campagne vise » est une règle
 * d'appartenance, pas une requête.
 */

const LANCEMENT = '2027-06-15';

const dossier = (id: string, modifications: Partial<DossierEligible> = {}): DossierEligible => ({
  id,
  nom: `Témoin ${id}`,
  statut: 'ACTIVE',
  managerId: 'chef',
  dateEmbauche: '2020-01-01',
  departementId: 'dep-produit',
  departement: 'Produit',
  ...modifications,
});

const criteres = (modifications: Partial<CriteresEligibilite> = {}): CriteresEligibilite =>
  criteresEligibiliteSchema.parse(modifications);

describe('moisRevolus', () => {
  it.each([
    ['2027-01-15', '2027-06-15', 5],
    ['2027-01-16', '2027-06-15', 4],
    ['2026-06-15', '2027-06-15', 12],
    ['2027-06-15', '2027-06-15', 0],
  ])('de %s à %s = %i mois', (depuis, jusqua, attendu) => {
    expect(moisRevolus(depuis, jusqua)).toBe(attendu);
  });

  it('compte en mois civils, pas en jours divisés par trente', () => {
    // Février ne dure pas trente jours : une division aurait fait basculer
    // la réponse selon les mois traversés.
    expect(moisRevolus('2027-01-31', '2027-02-28')).toBe(0);
    expect(moisRevolus('2027-01-01', '2027-03-01')).toBe(2);
  });
});

describe('estEvaluable — CA-6', () => {
  it.each([
    ['ACTIVE', true],
    ['NOTICE', true],
    ['PRE_ONBOARDING', false],
    ['LEFT', false],
  ] as const)('%s', (statut, attendu) => {
    expect(estEvaluable(statut)).toBe(attendu);
  });
});

describe('dossiersRetenus — CA-5, CA-6', () => {
  it('écarte un pré-intégration et un parti, quoi qu’en dise la configuration', () => {
    const tous = [
      dossier('actif'),
      dossier('arrivant', { statut: 'PRE_ONBOARDING' }),
      dossier('parti', { statut: 'LEFT' }),
    ];

    // Même en tentant de les faire entrer par les critères : la règle est
    // posée **avant** la configuration.
    const retenus = dossiersRetenus(tous, criteres({ statuts: ['ACTIVE', 'NOTICE'] }), LANCEMENT);
    expect(retenus.map((retenu) => retenu.id)).toEqual(['actif']);
  });

  it('retient le préavis par défaut seulement s’il est demandé', () => {
    const tous = [dossier('actif'), dossier('preavis', { statut: 'NOTICE' })];

    expect(dossiersRetenus(tous, criteres(), LANCEMENT).map((d) => d.id)).toEqual(['actif']);
    expect(
      dossiersRetenus(tous, criteres({ statuts: ['ACTIVE', 'NOTICE'] }), LANCEMENT).map(
        (d) => d.id,
      ),
    ).toEqual(['actif', 'preavis']);
  });

  it('applique l’ancienneté minimale à la date de lancement', () => {
    const tous = [
      dossier('ancien', { dateEmbauche: '2024-01-01' }),
      dossier('recent', { dateEmbauche: '2027-05-01' }),
    ];

    const retenus = dossiersRetenus(tous, criteres({ ancienneteMinMois: 6 }), LANCEMENT);
    expect(retenus.map((retenu) => retenu.id)).toEqual(['ancien']);
  });

  it('ne filtre rien quand aucune ancienneté n’est exigée', () => {
    const tous = [dossier('a', { dateEmbauche: LANCEMENT })];
    expect(dossiersRetenus(tous, criteres(), LANCEMENT)).toHaveLength(1);
  });
});

describe('apercuDepuis — CA-4, CA-5', () => {
  it('compte les évaluations et les évaluateurs distincts', () => {
    const retenus = [
      dossier('a', { managerId: 'chef' }),
      dossier('b', { managerId: 'chef' }),
      dossier('c', { managerId: 'autre' }),
    ];

    expect(apercuDepuis(retenus)).toMatchObject({
      evaluations: 3,
      evaluateurs: 2,
      eligibles: 3,
      anomalies: [],
    });
  });

  it('signale l’employé sans manager — CA-4', () => {
    const retenus = [dossier('a'), dossier('orphelin', { managerId: null })];
    const apercu = apercuDepuis(retenus);

    expect(apercu.evaluations).toBe(1);
    // Il compte dans les **éligibles** : il fait partie du périmètre, c'est
    // bien pour cela qu'il est une anomalie et non un hors-sujet.
    expect(apercu.eligibles).toBe(2);
    expect(apercu.anomalies).toEqual([
      { employeId: 'orphelin', nom: 'Témoin orphelin', motif: 'SANS_MANAGER' },
    ]);
  });

  it('traite comme sans manager celui qui serait son propre manager', () => {
    // La base l'interdit (`HRP-036`), mais une donnée importée de travers ne
    // doit pas produire une évaluation de soi-même : `RG-EVA-02` prime sur la
    // complétude du compteur.
    const apercu = apercuDepuis([dossier('boucle', { managerId: 'boucle' })]);

    expect(apercu.evaluations).toBe(0);
    expect(apercu.anomalies[0]?.employeId).toBe('boucle');
  });

  it('CA-EVA-05 — un manager à quatre directs donne quatre évaluations', () => {
    const equipe = ['a', 'b', 'c', 'd'].map((id) => dossier(id, { managerId: 'M' }));
    const ailleurs = [dossier('x', { managerId: 'autre' })];

    const apercu = apercuDepuis([...equipe, ...ailleurs]);
    expect(apercu.evaluations).toBe(5);
    expect(equipe.filter((membre) => membre.managerId === 'M')).toHaveLength(4);
  });
});

describe('anomalies — HRP-079, CA-1, CA-2', () => {
  const equipeDe = (manager: string, taille: number): DossierEligible[] =>
    Array.from({ length: taille }, (_valeur, index) =>
      dossier(`${manager}-${String(index)}`, { managerId: manager }),
    );

  it('signale un manager à plus de quinze évaluations, et le nomme', () => {
    const noms = new Map([['M', 'Awa Diallo']]);
    const apercu = apercuDepuis(equipeDe('M', CHARGE_EVALUATION_MAX + 1), noms);

    expect(apercu.anomalies).toContainEqual({
      employeId: 'M',
      nom: 'Awa Diallo',
      motif: 'CHARGE_ELEVEE',
      nombre: 16,
    });
  });

  it('« plus de quinze » : quinze exactement n’est pas une anomalie', () => {
    const apercu = apercuDepuis(equipeDe('M', CHARGE_EVALUATION_MAX));
    expect(apercu.anomalies).toEqual([]);
  });

  it('signale un préavis retenu, sans empêcher son évaluation', () => {
    const apercu = apercuDepuis([dossier('partant', { statut: 'NOTICE' })]);

    expect(apercu.evaluations).toBe(1);
    expect(apercu.anomalies).toEqual([
      { employeId: 'partant', nom: 'Témoin partant', motif: 'EN_PREAVIS' },
    ]);
  });

  it('cumule les deux faits quand un préavis n’a pas de manager', () => {
    // « il part » et « personne ne l'évalue » sont deux faits : n'en montrer
    // qu'un ferait découvrir l'autre après le lancement.
    const apercu = apercuDepuis([dossier('seul', { statut: 'NOTICE', managerId: null })]);

    expect(apercu.anomalies.map((anomalie) => anomalie.motif)).toEqual([
      'SANS_MANAGER',
      'EN_PREAVIS',
    ]);
  });

  it('seule l’absence de manager bloque — CA-2', () => {
    const apercu = apercuDepuis(
      [...equipeDe('M', CHARGE_EVALUATION_MAX + 1), dossier('x', { statut: 'NOTICE' })],
      new Map([['M', 'Awa Diallo']]),
    );

    expect(apercu.anomalies.length).toBeGreaterThan(1);
    expect(anomaliesBloquantes(apercu.anomalies)).toEqual([]);
  });

  it('range le bloquant en tête', () => {
    const apercu = apercuDepuis(
      [
        dossier('preavis', { statut: 'NOTICE' }),
        ...equipeDe('M', CHARGE_EVALUATION_MAX + 1),
        dossier('orphelin', { managerId: null }),
      ],
      new Map([['M', 'Awa Diallo']]),
    );

    expect(apercu.anomalies[0]?.motif).toBe('SANS_MANAGER');
  });
});

describe('répartition par département — CA-1', () => {
  it('compte éligibles et évaluations par département', () => {
    const apercu = apercuDepuis([
      dossier('a'),
      dossier('b', { managerId: null }),
      dossier('c', { departementId: 'dep-rh', departement: 'Ressources humaines' }),
    ]);

    expect(apercu.repartition).toEqual([
      { departementId: 'dep-produit', departement: 'Produit', eligibles: 2, evaluations: 1 },
      {
        departementId: 'dep-rh',
        departement: 'Ressources humaines',
        eligibles: 1,
        evaluations: 1,
      },
    ]);
  });

  it('range les sans-département en dernier — c’est une case, pas un nom vide', () => {
    const apercu = apercuDepuis([
      dossier('sans', { departementId: null, departement: null }),
      dossier('avec'),
    ]);

    expect(apercu.repartition.map((ligne) => ligne.departement)).toEqual(['Produit', null]);
  });

  it('les éligibles de la répartition totalisent les éligibles de l’aperçu', () => {
    const apercu = apercuDepuis([
      dossier('a'),
      dossier('b', { departementId: 'dep-rh', departement: 'RH' }),
      dossier('c', { departementId: null, departement: null }),
    ]);

    const somme = apercu.repartition.reduce((total, ligne) => total + ligne.eligibles, 0);
    expect(somme).toBe(apercu.eligibles);
  });
});

describe('criteresEligibiliteSchema', () => {
  it('vise tout le monde par défaut', () => {
    // Une liste vide signifie « tous » et non « aucun » : c'est le cas le
    // plus courant, et il ne doit pas demander de cocher quarante cases.
    expect(criteres()).toEqual({
      departementIds: [],
      siteIds: [],
      ancienneteMinMois: 0,
      statuts: ['ACTIVE'],
    });
  });

  it('refuse un statut non évaluable — CA-6', () => {
    expect(criteresEligibiliteSchema.safeParse({ statuts: ['LEFT'] }).success).toBe(false);
    expect(criteresEligibiliteSchema.safeParse({ statuts: ['PRE_ONBOARDING'] }).success).toBe(
      false,
    );
  });

  it('refuse une liste de statuts vide', () => {
    expect(criteresEligibiliteSchema.safeParse({ statuts: [] }).success).toBe(false);
  });
});

describe('creerCampagneSchema', () => {
  const campagne = (modifications: Record<string, unknown> = {}) => ({
    nom: 'Entretiens 2027',
    modeleId: '01930000-0000-7000-8000-0000000e0001',
    periodeDebut: '2027-01-01',
    periodeFin: '2027-12-31',
    ouvertureLe: '2028-01-05',
    clotureLe: '2028-01-31',
    criteres: {},
    ...modifications,
  });

  it('accepte une campagne bien formée', () => {
    expect(creerCampagneSchema.safeParse(campagne()).success).toBe(true);
  });

  it('refuse une période qui finit avant de commencer', () => {
    const resultat = creerCampagneSchema.safeParse(campagne({ periodeFin: '2026-12-31' }));

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues.map((issue) => issue.message)).toContain(
      REFUS_CAMPAGNE.PERIODE_INVALIDE,
    );
  });

  it('refuse une fenêtre de saisie qui se ferme avant de s’ouvrir', () => {
    const resultat = creerCampagneSchema.safeParse(campagne({ clotureLe: '2027-12-01' }));

    expect(resultat.error?.issues.map((issue) => issue.message)).toContain(
      REFUS_CAMPAGNE.ECHEANCES_INVALIDES,
    );
  });

  // -------------------------------------------------------------------------
  // Seuils de rappel — HRP-093, CA-6
  // -------------------------------------------------------------------------

  it('pose les seuils par défaut quand on ne les renseigne pas', () => {
    const resultat = creerCampagneSchema.parse(campagne());

    expect(resultat.seuilsRappel).toEqual([...SEUILS_RAPPEL_DEFAUT]);
  });

  it('normalise les seuils : décroissants, sans doublon', () => {
    // Deux formes d'une même politique auraient fini par ne pas se comparer.
    const resultat = creerCampagneSchema.parse(campagne({ seuilsRappel: [3, 14, 3] }));

    expect(resultat.seuilsRappel).toEqual([14, 3]);
  });

  it('accepte une liste vide : une campagne peut ne rappeler personne', () => {
    expect(creerCampagneSchema.parse(campagne({ seuilsRappel: [] })).seuilsRappel).toEqual([]);
  });

  it.each([
    ['cinq seuils', [20, 14, 7, 3, 1]],
    ['un seuil au-delà du trimestre', [SEUIL_RAPPEL_MAX + 1]],
    ['un seuil négatif', [-1]],
    ['un seuil fractionnaire', [7.5]],
  ])('refuse %s', (_cas, seuilsRappel) => {
    expect(creerCampagneSchema.safeParse(campagne({ seuilsRappel })).success).toBe(false);
  });
});

describe('campagneVerrouilleSaGrille — HRP-080, RG-EVA-03', () => {
  it.each([
    ['BROUILLON', false],
    ['LANCEE', true],
    // `CA-4` — une campagne clôturée verrouille autant qu'une lancée : les
    // évaluations sont faites, et réécrire la grille sous elles rendrait les
    // notes ininterprétables.
    ['CLOTUREE', true],
  ] as const)('%s verrouille la grille : %s', (statut, attendu) => {
    expect(campagneVerrouilleSaGrille(statut)).toBe(attendu);
  });

  it('est une liste déclarée, pas « tout sauf brouillon »', () => {
    // Une négation aurait fait verrouiller d'office tout statut ajouté
    // demain, sans que personne ait décidé qu'il le devait.
    expect(STATUTS_CAMPAGNE_VERROUILLANTS).toEqual(['LANCEE', 'CLOTUREE']);
  });
});

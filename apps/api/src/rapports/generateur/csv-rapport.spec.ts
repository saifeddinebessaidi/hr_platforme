import {
  INDICATEURS,
  estimerCout,
  type CodeIndicateur,
  type RapportCalcule,
  type ValeurComposee,
} from '@hrp/shared';
import { entetesCsvRapport, lignesCsvRapport, nomFichierRapportCompose } from './csv-rapport';

/**
 * Le CSV d'un rapport composé (`HRP-132`, `CA-5`, `CA-4`).
 *
 * Fonction pure, éprouvée sans base : le format long, les totaux en tête,
 * une valeur masquée qui sort **vide avec son motif** — jamais zéro —, les
 * unités en centièmes coupées sans flottant, et la neutralisation des
 * formules héritée de `ligneCsv` (`HRP-042`).
 */

const REFERENCE = { type: 'PERIODE', debut: '2026-01-01', fin: '2026-12-31', bornes: 'INCLUSES' };

const valeur = (
  code: CodeIndicateur,
  chiffre: number | null,
  surcharge: Partial<ValeurComposee> = {},
): ValeurComposee =>
  ({
    code,
    reference: REFERENCE,
    population: 8,
    valeur: chiffre,
    masque: false,
    motifMasquage: null,
    series: [],
    ...surcharge,
  }) as ValeurComposee;

const rapport = (surcharge: Partial<RapportCalcule> = {}): RapportCalcule =>
  ({
    definition: {
      version: 1,
      domaine: 'EMPLOYES',
      indicateurs: ['turnover'],
      dimensions: ['DEPARTEMENT'],
      granularite: null,
      periode: { debut: '2026-01-01', fin: '2026-12-31' },
      filtres: {},
      visualisation: 'TABLEAU',
    },
    porte: 'RH',
    periode: { debut: '2026-01-01', fin: '2026-12-31', bornes: 'INCLUSES' },
    instant: '2026-12-11',
    population: 10,
    indicateurs: [INDICATEURS.turnover],
    indicateursFermes: [],
    axes: [
      {
        dimension: 'DEPARTEMENT',
        valeurs: [{ dimension: 'DEPARTEMENT', cle: 'd1', libelle: 'Produit' }],
      },
    ],
    totaux: [valeur('turnover', 2000)],
    cellules: [],
    cout: estimerCout(1, [1]),
    ...surcharge,
  }) as RapportCalcule;

describe('CSV d’un rapport composé — HRP-132, CA-5', () => {
  it('nomme un axe par dimension, puis les colonnes du chiffre', () => {
    expect(entetesCsvRapport(rapport())).toEqual([
      'Département',
      'Indicateur',
      'Ligne',
      'Population',
      'Valeur',
      'Unité',
      'Masquage',
    ]);
    expect(entetesCsvRapport(rapport({ axes: [] }))).toEqual([
      'Indicateur',
      'Ligne',
      'Population',
      'Valeur',
      'Unité',
      'Masquage',
    ]);
  });

  it('écrit les totaux d’abord, marqués « Total » sur chaque axe — CA-2', () => {
    const lignes = lignesCsvRapport(
      rapport({
        cellules: [
          {
            coordonnees: [{ dimension: 'DEPARTEMENT', cle: 'd1', libelle: 'Produit' }],
            population: 8,
            valeurs: [valeur('turnover', 1250)],
          },
        ],
      }),
    );
    expect(lignes).toEqual([
      `"Total";"${INDICATEURS.turnover.libelle}";"";"8";"20,00";"CENTIEMES_POURCENT";""\r\n`,
      `"Produit";"${INDICATEURS.turnover.libelle}";"";"8";"12,50";"CENTIEMES_POURCENT";""\r\n`,
    ]);
  });

  it('sort une valeur masquée vide, avec son motif — jamais zéro (CA-4)', () => {
    const [ligne] = lignesCsvRapport(
      rapport({
        totaux: [
          valeur('turnover', 0, {
            population: 2,
            masque: true,
            motifMasquage: 'EFFECTIF_INSUFFISANT',
          }),
        ],
      }),
    );
    expect(ligne).toContain('"2";"";"CENTIEMES_POURCENT";"EFFECTIF_INSUFFISANT"');
  });

  it('déplie les lignes d’une répartition, chacune sous son propre seuil', () => {
    const lignes = lignesCsvRapport(
      rapport({
        axes: [],
        indicateurs: [INDICATEURS.repartition_departement],
        totaux: [
          valeur('repartition_departement', null, {
            series: [
              {
                cle: 'd1',
                libelle: 'Produit',
                population: 8,
                valeur: 8,
                masque: false,
                motifMasquage: null,
              },
              {
                cle: 'd2',
                libelle: 'Juridique',
                population: 2,
                valeur: 2,
                masque: true,
                motifMasquage: 'EFFECTIF_INSUFFISANT',
              },
            ],
          }),
        ],
      }),
    );
    const libelle = INDICATEURS.repartition_departement.libelle;
    expect(lignes).toEqual([
      `"${libelle}";"";"8";"";"PERSONNES";""\r\n`,
      `"${libelle}";"Produit";"8";"8";"PERSONNES";""\r\n`,
      `"${libelle}";"Juridique";"2";"";"PERSONNES";"EFFECTIF_INSUFFISANT"\r\n`,
    ]);
  });

  it('coupe les centièmes sans flottant, signe compris, et neutralise l’amorce', () => {
    const chiffre = (code: CodeIndicateur, valeurBrute: number) =>
      lignesCsvRapport(
        rapport({
          axes: [],
          indicateurs: [INDICATEURS[code]],
          totaux: [valeur(code, valeurBrute)],
        }),
      )[0]?.split(';')[3];
    expect(chiffre('absence_jours', 57)).toBe('"0,57"');
    expect(chiffre('solde_moyen', 1205)).toBe('"12,05"');
    // Un négatif commence par « - » : `ligneCsv` le préfixe d'une apostrophe
    // pour qu'un tableur ne l'exécute pas (`HRP-042`).
    expect(chiffre('turnover', -150)).toBe(`"'-1,50"`);
    for (const code of [
      'effectif',
      'absents_aujourdhui',
      'documents_expirant',
      'evaluations_en_retard',
      'demandes_en_attente',
    ] as const) {
      expect(chiffre(code, 7)).toBe('"7"');
    }
  });

  it('ignore un chiffre dont la déclaration n’a pas voyagé', () => {
    expect(lignesCsvRapport(rapport({ axes: [], totaux: [valeur('effectif', 3)] }))).toEqual([]);
  });

  it('nomme le fichier d’après l’identifiant, jamais d’après le nom saisi', () => {
    expect(nomFichierRapportCompose('01930000-0000-7000-8000-0000000000aa')).toBe(
      'rapport-compose-0000000000aa.csv',
    );
  });
});

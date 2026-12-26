import { describe, expect, it } from 'vitest';
import {
  INDICATEURS,
  construireResultat,
  type CalculBrut,
  type CodeIndicateur,
  type TableauDeBord,
} from './indicateurs';
import {
  PHRASES_MAX,
  PHRASE_LONGUEUR_MAX,
  REPARTITIONS_TRANSMISES,
  activationSyntheseSchema,
  chargeDeSynthese,
  phrasesVerifiables,
  valeurLisible,
  type FaitTransmis,
} from './synthese';

/**
 * Synthèses de rapports (`HRP-131`) — la charge transmise et le tri des
 * phrases, en fonctions pures (« Unitaire » du ticket : filtrage par
 * périmètre, exclusion sous le seuil, absence de donnée nominative).
 */

const CADRE = { periode: { debut: '2026-01-01', fin: '2026-12-31' }, instant: '2026-12-11' };

const resultat = (code: CodeIndicateur, population: number, brut: CalculBrut, horsSeuil = true) =>
  construireResultat(INDICATEURS[code], CADRE, population, brut, horsSeuil);

const bord = (indicateurs: ReturnType<typeof resultat>[]): TableauDeBord => ({
  periode: { ...CADRE.periode, bornes: 'INCLUSES' },
  instant: CADRE.instant,
  perimetre: { departement: { id: 'd', nom: 'Produit' }, site: null },
  population: 20,
  sections: [{ code: 'EFFECTIFS', libelle: 'Effectifs', indicateurs }],
});

describe('HRP-131 — chargeDeSynthese', () => {
  it('CA-4 — un indicateur masqué ne part pas, il est dit avec son motif', () => {
    const { charge, exclus } = chargeDeSynthese(
      bord([
        resultat('effectif', 20, { valeur: 20 }),
        resultat('solde_moyen', 3, { valeur: 1_250 }),
      ]),
      'ENTREPRISE',
    );
    expect(charge.faits.map((fait) => fait.code)).toEqual(['effectif']);
    expect(exclus).toEqual([
      { code: 'solde_moyen', libelle: 'Solde moyen disponible', motif: 'EFFECTIF_INSUFFISANT' },
    ]);
  });

  it('une valeur absente sans ligne transmissible est « non disponible », pas zéro', () => {
    const { charge, exclus } = chargeDeSynthese(
      bord([resultat('completion_evaluations', 20, { valeur: null })]),
      'EQUIPE',
    );
    expect(charge.faits).toEqual([]);
    expect(exclus).toEqual([
      {
        code: 'completion_evaluations',
        libelle: INDICATEURS.completion_evaluations.libelle,
        motif: 'NON_DISPONIBLE',
      },
    ]);
  });

  it('CA-4 — une ligne masquée ne part pas : comptée, jamais nommée', () => {
    const { charge, lignesExclues } = chargeDeSynthese(
      bord([
        resultat(
          'repartition_departement',
          20,
          {
            valeur: 20,
            series: [
              { cle: 'p', libelle: 'Produit', population: 15, valeur: 15 },
              { cle: 'j', libelle: 'Juridique', population: 2, valeur: 2 },
              { cle: 'v', libelle: 'Ventes', population: 3, valeur: 3 },
            ],
          },
          false,
        ),
      ]),
      'ENTREPRISE',
    );
    expect(lignesExclues).toBe(2);
    expect(charge.faits.map((fait) => [fait.ref, fait.ligne, fait.valeur])).toEqual([
      ['F1', null, 20],
      ['F1.1', 'Produit', 15],
    ]);
    expect(JSON.stringify(charge)).not.toContain('Juridique');
  });

  it('les libellés de ligne ne partent que pour une répartition déclarée', () => {
    expect(REPARTITIONS_TRANSMISES).toEqual(['repartition_departement', 'distribution_scores']);
    const { charge } = chargeDeSynthese(
      bord([
        resultat('effectif', 20, {
          valeur: 20,
          series: [{ cle: 'x', libelle: 'Dossier nominatif', population: 20, valeur: 20 }],
        }),
      ]),
      'ENTREPRISE',
    );
    expect(charge.faits).toHaveLength(1);
    expect(JSON.stringify(charge)).not.toContain('Dossier nominatif');
  });

  it('une répartition sans valeur d’ensemble part par ses seules lignes', () => {
    const { charge, exclus } = chargeDeSynthese(
      bord([
        resultat(
          'distribution_scores',
          20,
          { valeur: null, series: [{ cle: 't8', libelle: '80–90 %', population: 6, valeur: 6 }] },
          false,
        ),
      ]),
      'ENTREPRISE',
    );
    expect(exclus).toEqual([]);
    expect(charge.faits.map((fait) => fait.ref)).toEqual(['F1.1']);
  });

  it('CA-3, CA-6 — un fait transmis n’a aucun champ de nom, d’identifiant ni de population', () => {
    const { charge } = chargeDeSynthese(
      bord([resultat('effectif', 20, { valeur: 20 })]),
      'ENTREPRISE',
    );
    const [fait] = charge.faits as [FaitTransmis];
    expect(Object.keys(fait).sort()).toEqual(
      ['code', 'definition', 'libelle', 'ligne', 'ref', 'reference', 'unite', 'valeur'].sort(),
    );
    // Le périmètre est transmis par ses **noms d'organisation**.
    expect(charge.perimetre).toEqual({ departement: 'Produit', site: null });
    expect(charge.porte).toBe('ENTREPRISE');
  });

  it('les références se numérotent sur les seuls indicateurs transmis', () => {
    const { charge } = chargeDeSynthese(
      bord([
        resultat('solde_moyen', 3, { valeur: 1 }),
        resultat('effectif', 20, { valeur: 20 }),
        resultat('entrees', 20, { valeur: 2 }),
      ]),
      'ENTREPRISE',
    );
    expect(charge.faits.map((fait) => `${fait.ref}:${fait.code}`)).toEqual([
      'F1:effectif',
      'F2:entrees',
    ]);
  });
});

describe('HRP-131 — CA-2, phrasesVerifiables', () => {
  const { charge } = chargeDeSynthese(
    bord([resultat('effectif', 20, { valeur: 20 })]),
    'ENTREPRISE',
  );

  it('retient une phrase sourcée, rognée, références dédoublonnées', () => {
    expect(
      phrasesVerifiables([{ texte: '  Effectif : 20.  ', references: ['F1', 'F1'] }], charge),
    ).toEqual({ retenues: [{ texte: 'Effectif : 20.', references: ['F1'] }], ecartees: 0 });
  });

  it('écarte — et compte — ce qui ne se vérifie pas', () => {
    const { retenues, ecartees } = phrasesVerifiables(
      [
        { texte: 'Sans source.', references: [] },
        { texte: 'Une source inventée.', references: ['F9'] },
        { texte: 'Une source mêlée.', references: ['F1', 'F2'] },
        { texte: '   ', references: ['F1'] },
        { texte: 'x'.repeat(PHRASE_LONGUEUR_MAX + 1), references: ['F1'] },
      ],
      charge,
    );
    expect(retenues).toEqual([]);
    expect(ecartees).toBe(5);
  });

  it('au-delà du plafond, la synthèse n’est plus une synthèse', () => {
    const phrases = Array.from({ length: PHRASES_MAX + 2 }, (_, i) => ({
      texte: `Phrase ${String(i)}.`,
      references: ['F1'],
    }));
    const { retenues, ecartees } = phrasesVerifiables(phrases, charge);
    expect(retenues).toHaveLength(PHRASES_MAX);
    expect(ecartees).toBe(2);
  });
});

describe('HRP-131 — valeurLisible', () => {
  it('lit chaque unité du registre en français', () => {
    const espace = (texte: string) => texte.replace(/\s/gu, ' ');
    expect(espace(valeurLisible(1_250, 'CENTIEMES_POURCENT'))).toBe('12,5 %');
    expect(espace(valeurLisible(57, 'CENTIEMES_JOUR'))).toBe('0,6 j');
    expect(espace(valeurLisible(1_000, 'CENTIEMES_DEMI_JOURNEE'))).toBe('5 j');
    expect(espace(valeurLisible(1_234, 'PERSONNES'))).toBe('1 234');
    for (const unite of ['ABSENCES', 'DOCUMENTS', 'EVALUATIONS', 'DEMANDES'] as const) {
      expect(valeurLisible(3, unite)).toBe('3');
    }
  });
});

describe('HRP-131 — CA-7, la forme de l’activation', () => {
  const regles = (entree: unknown) => {
    const lu = activationSyntheseSchema.safeParse(entree);
    return lu.success
      ? []
      : lu.error.issues.map((issue) => (issue as { params?: { rule?: string } }).params?.rule);
  };

  it('désactiver ne demande rien de plus', () => {
    expect(regles({ active: false })).toEqual([]);
  });

  it('activer exige le fournisseur et l’acceptation de ses conditions', () => {
    expect(regles({ active: true })).toEqual([
      'synthese-fournisseur-requis',
      'synthese-conditions-non-acceptees',
    ]);
    expect(
      regles({ active: true, fournisseur: 'LOCAL_GABARITS', conditionsAcceptees: true }),
    ).toEqual([]);
  });

  it('`.strict()` refuse un champ inconnu', () => {
    expect(regles({ active: false, modele: 'externe' })).toHaveLength(1);
  });
});

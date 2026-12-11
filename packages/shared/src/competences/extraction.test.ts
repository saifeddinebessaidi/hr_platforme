import { describe, expect, it } from 'vitest';
import {
  SIMILARITE_RAPPROCHEMENT_MIN,
  TEXTE_ANALYSE_MAX,
  activationExtractionSchema,
  deciderPropositionSchema,
  lancerExtractionSchema,
  minimiserTexte,
  motifNonAnalysable,
  rapprochementRetenu,
} from './extraction';

/**
 * Extraction de compétences assistée (`HRP-130`) — les fonctions pures que
 * l'écran et le serveur partagent : ce qui s'analyse, ce qui part vers le
 * fournisseur (`CA-8`), ce qui se rapproche du référentiel (`CA-2`), et ce
 * qu'il faut pour activer (`CA-5`, `CA-6`).
 */

describe('HRP-130 — documents analysables, une liste déclarée', () => {
  it('ouvre un diplôme ou « Autre », normal ou sensible, en PDF / DOCX / CSV / JSON', () => {
    for (const type of ['PDF', 'DOCX', 'CSV', 'JSON'] as const) {
      expect(motifNonAnalysable({ categorie: 'DIPLOME', sensibilite: 'NORMAL', type })).toBeNull();
    }
    expect(motifNonAnalysable({ categorie: 'AUTRE', sensibilite: 'SENSIBLE', type: 'PDF' })).toBe(
      null,
    );
  });

  it('refuse un contrat par sa catégorie, avant toute autre raison', () => {
    expect(
      motifNonAnalysable({ categorie: 'CONTRAT', sensibilite: 'CONFIDENTIEL_RH', type: 'PNG' }),
    ).toBe('CATEGORIE');
  });

  it('refuse un CONFIDENTIEL_RH : ce que le manager ne voit jamais ne part pas vers un modèle', () => {
    expect(
      motifNonAnalysable({ categorie: 'DIPLOME', sensibilite: 'CONFIDENTIEL_RH', type: 'PDF' }),
    ).toBe('SENSIBILITE');
  });

  it('refuse un format dont le texte ne se lit pas, et ne juge pas un format encore inconnu', () => {
    expect(motifNonAnalysable({ categorie: 'DIPLOME', sensibilite: 'NORMAL', type: 'PNG' })).toBe(
      'FORMAT',
    );
    expect(motifNonAnalysable({ categorie: 'DIPLOME', sensibilite: 'NORMAL', type: 'XLSX' })).toBe(
      'FORMAT',
    );
    // Avant lecture du fichier, le type n'est pas connu : la catégorie et la
    // sensibilité suffisent à refuser tôt.
    expect(motifNonAnalysable({ categorie: 'DIPLOME', sensibilite: 'NORMAL', type: null })).toBe(
      null,
    );
  });
});

describe('HRP-130 CA-8 — minimisation avant transmission', () => {
  const sansIdentite = { termes: [] };

  it('efface les lignes personnelles entières, d’après leur étiquette', () => {
    const { texte, effacements } = minimiserTexte(
      'Adresse : 12 rue de Carthage\nNée le 3 mars 1990\nNationalité : tunisienne\nCompétences : SQL',
      sansIdentite,
    );
    expect(texte).toBe(
      '[ligne personnelle retirée]\n[ligne personnelle retirée]\n[ligne personnelle retirée]\nCompétences : SQL',
    );
    expect(effacements.LIGNE_PERSONNELLE).toBe(3);
  });

  it('efface courriels, liens, IBAN, téléphones, dates et numéros longs, et les compte', () => {
    const { texte, effacements } = minimiserTexte(
      [
        'Contact amina.bensalah@exemple.tn',
        'Profil https://exemple.tn/amina et www.exemple.tn',
        'IBAN TN59 1000 6035 1835 9847 8831',
        'Tél. +216 71 234 567',
        'Disponible le 01/09/2026',
        'Dossier 1234567',
      ].join('\n'),
      sansIdentite,
    );
    expect(texte).not.toMatch(/amina|exemple|1835|234 567|2026|1234567/);
    expect(effacements).toMatchObject({
      COURRIEL: 1,
      LIEN: 2,
      IBAN: 1,
      TELEPHONE: 1,
      DATE: 1,
      NUMERO: 1,
    });
  });

  it('garde les années d’expérience : « 2019-2023 » n’est pas un téléphone', () => {
    const { texte, effacements } = minimiserTexte('Développeuse Java 2019-2023', sansIdentite);
    expect(texte).toBe('Développeuse Java 2019-2023');
    expect(effacements.TELEPHONE).toBe(0);
  });

  it('efface les termes propres à la personne, le plus long d’abord, casse et bords de mot compris', () => {
    const { texte, effacements } = minimiserTexte(
      'Amina Ben Salah — BEN SALAH Amina, de Sfax. Aminata reste.',
      { termes: ['Amina', 'Ben Salah', 'Amina Ben Salah', 'Ben Salah Amina', 'Sfax', ' ', 'x'] },
    );
    expect(texte).toBe('[personne] — [personne], de [personne]. Aminata reste.');
    expect(effacements.IDENTITE).toBe(3);
  });

  it('échappe les caractères spéciaux d’un terme plutôt que de les interpréter', () => {
    const { texte } = minimiserTexte('Ville : (Tunis) + banlieue', { termes: ['(Tunis)'] });
    expect(texte).toBe('Ville : [personne] + banlieue');
  });

  it('normalise les fins de ligne et annonce la troncature au-delà de TEXTE_ANALYSE_MAX', () => {
    expect(minimiserTexte('a\r\nb\rc', sansIdentite).texte).toBe('a\nb\nc');
    const court = minimiserTexte('SQL', sansIdentite);
    expect(court.tronque).toBe(false);
    const long = minimiserTexte('x'.repeat(TEXTE_ANALYSE_MAX + 10), sansIdentite);
    expect(long.tronque).toBe(true);
    expect(long.texte).toHaveLength(TEXTE_ANALYSE_MAX);
  });
});

describe('HRP-130 CA-2 — rapprochement au référentiel', () => {
  const candidat = (libelle: string, similarite: number) => ({
    competenceId: `id-${libelle}`,
    libelle,
    similarite,
  });

  it('ne suggère rien sous le seuil, ni sans candidat', () => {
    expect(rapprochementRetenu([])).toBeNull();
    expect(rapprochementRetenu([candidat('SQL', SIMILARITE_RAPPROCHEMENT_MIN - 1)])).toBeNull();
  });

  it('retient le plus similaire, départage par l’ordre alphabétique, et dit l’égalité exacte', () => {
    expect(
      rapprochementRetenu([
        candidat('Python', SIMILARITE_RAPPROCHEMENT_MIN),
        candidat('PostgreSQL', 80),
        candidat('MySQL', 80),
      ]),
    ).toEqual({ competenceId: 'id-MySQL', libelle: 'MySQL', similarite: 80, exact: false });
    expect(rapprochementRetenu([candidat('SQL', 100)])?.exact).toBe(true);
  });
});

describe('HRP-130 CA-5 / CA-6 — activation et décisions', () => {
  it('désactiver ne demande rien de plus', () => {
    expect(activationExtractionSchema.safeParse({ active: false }).success).toBe(true);
  });

  it('activer exige un fournisseur nommé et l’acceptation de ses conditions', () => {
    const sansRien = activationExtractionSchema.safeParse({ active: true });
    expect(sansRien.success).toBe(false);
    expect(sansRien.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
      'conditionsAcceptees',
      'fournisseur',
    ]);
    expect(
      activationExtractionSchema.safeParse({
        active: true,
        fournisseur: 'LOCAL_LEXICAL',
        conditionsAcceptees: true,
      }).success,
    ).toBe(true);
  });

  it('refuse un champ inconnu (schéma strict)', () => {
    expect(activationExtractionSchema.safeParse({ active: false, tout: true }).success).toBe(false);
    expect(lancerExtractionSchema.safeParse({ documentId: 'pas-un-uuid' }).success).toBe(false);
  });

  it('CA-1 — une décision par proposition : valider, créer ou rejeter, rien d’autre', () => {
    expect(deciderPropositionSchema.safeParse({ decision: 'REJETER' }).success).toBe(true);
    expect(
      deciderPropositionSchema.safeParse({
        decision: 'CREER',
        libelle: 'Maîtrise d’œuvre',
        categorie: 'TECHNIQUE',
        niveau: 2,
      }).success,
    ).toBe(true);
    expect(deciderPropositionSchema.safeParse({ decision: 'TOUT_VALIDER' }).success).toBe(false);
  });
});

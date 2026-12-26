import { describe, expect, it } from 'vitest';
import {
  REFUS_IMPORT,
  analyserCsv,
  champsManquants,
  correspondanceAutomatique,
  decoder,
  detecterLEncodage,
  detecterLeSeparateur,
  detecterLesBoucles,
  importable,
  modeleImportCsv,
  normaliserEntete,
  rapportCsv,
  type LigneImport,
} from './import.schema';

/**
 * Lecture et validation d'un fichier d'import (HRP-047).
 *
 * Un import se juge sur ses **refus** : chacun doit pouvoir s'éprouver sur une
 * chaîne de caractères, sans base ni fichier.
 */

const ligne = (partiel: Partial<LigneImport> & { ligne: number }): LigneImport => ({
  matricule: `E-${String(partiel.ligne)}`,
  prenom: 'Amina',
  nom: 'Ben Salah',
  emailPro: `e${String(partiel.ligne)}@a.tn`,
  poste: 'Développeuse',
  departement: 'Technique',
  equipe: null,
  site: 'Tunis',
  grade: null,
  manager: null,
  dateEmbauche: '2026-03-01',
  telephone: null,
  genre: null,
  dateNaissance: null,
  regimeHeures: null,
  ...partiel,
});

describe('encodage (détection)', () => {
  const utf8 = (texte: string): Uint8Array => new TextEncoder().encode(texte);

  it('reconnaît de l’UTF-8', () => {
    expect(detecterLEncodage(utf8('prénom;nom'))).toBe('utf-8');
  });

  it('reconnaît une marque d’ordre d’octets', () => {
    expect(detecterLEncodage(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('utf-8');
  });

  it('retombe sur Windows-1252 quand l’UTF-8 échoue', () => {
    // `é` en Windows-1252 est l'octet 0xE9, qui ne forme aucune séquence
    // UTF-8 valide : c'est ce que produit « Enregistrer sous CSV » d'un vieil
    // Excel francophone.
    expect(detecterLEncodage(new Uint8Array([0x70, 0x72, 0xe9, 0x6e, 0x6f, 0x6d]))).toBe(
      'windows-1252',
    );
  });

  it('décode chaque encodage dans le texte attendu', () => {
    expect(decoder(new Uint8Array([0x70, 0x72, 0xe9]), 'windows-1252')).toBe('pré');
    expect(decoder(utf8('pré'), 'utf-8')).toBe('pré');
  });

  it('retire la marque d’ordre d’octets du texte décodé', () => {
    const avecMarque = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('nom')]);
    expect(decoder(avecMarque, 'utf-8')).toBe('nom');
  });
});

describe('analyse CSV', () => {
  it('préfère le point-virgule, séparateur des tableurs francophones', () => {
    expect(detecterLeSeparateur('nom;prenom;poste')).toBe(';');
  });

  it('reconnaît la virgule quand c’est elle qui découpe', () => {
    expect(detecterLeSeparateur('nom,prenom,poste')).toBe(',');
  });

  it('sépare en-têtes et données', () => {
    const fichier = analyserCsv('nom;prenom\nBen Salah;Amina\n');

    expect(fichier.entetes).toEqual(['nom', 'prenom']);
    expect(fichier.lignes).toEqual([['Ben Salah', 'Amina']]);
  });

  it('respecte les guillemets et les séparateurs qu’ils protègent', () => {
    const fichier = analyserCsv('nom;poste\n"Ben Salah; Amina";"Chef, adjointe"');

    expect(fichier.lignes[0]).toEqual(['Ben Salah; Amina', 'Chef, adjointe']);
  });

  it('rend un guillemet doublé', () => {
    expect(analyserCsv('nom\n"Jean ""Jojo"" Dupont"').lignes[0]).toEqual(['Jean "Jojo" Dupont']);
  });

  it('ignore les lignes vides', () => {
    // Un tableur en laisse souvent une à la fin ; la signaler ferait chercher
    // une erreur qui n'existe pas.
    expect(analyserCsv('nom\nAmina\n\n\n').lignes).toHaveLength(1);
    expect(analyserCsv('nom\nAmina\n\nSami\n').numeros).toEqual([2, 4]);
  });
});

describe('correspondance des colonnes (CA-5)', () => {
  it('normalise les en-têtes avant de comparer', () => {
    expect(normaliserEntete('Prénom ')).toBe('prenom');
    expect(normaliserEntete('E-mail Pro.')).toBe('emailpro');
  });

  it('associe ce qu’elle reconnaît', () => {
    const correspondance = correspondanceAutomatique([
      'Matricule',
      'Prénom',
      'Nom',
      'E-mail',
      'Fonction',
      'Service',
      'Établissement',
      "Date d'entrée",
    ]);

    expect(correspondance['matricule']).toBe(0);
    expect(correspondance['emailPro']).toBe(3);
    expect(correspondance['poste']).toBe(4);
    expect(correspondance['departement']).toBe(5);
  });

  it('nomme les champs obligatoires qu’aucune colonne ne renseigne', () => {
    expect(champsManquants({ matricule: 0 })).toContain('emailPro');
  });

  it('reconnaît toutes les colonnes de son propre modèle', () => {
    const modele = analyserCsv(modeleImportCsv({}, '2027-01-04'));
    const correspondance = correspondanceAutomatique(modele.entetes);

    expect(champsManquants(correspondance)).toEqual([]);
    expect(Object.keys(correspondance)).toHaveLength(modele.entetes.length);
  });

  it('ne manque rien quand tout est associé', () => {
    const complete = correspondanceAutomatique([
      'matricule',
      'prenom',
      'nom',
      'email',
      'poste',
      'departement',
      'site',
      'dateEmbauche',
    ]);
    expect(champsManquants(complete)).toEqual([]);
  });
});

describe('boucles de managers dans le lot (CA-3)', () => {
  it('ne voit aucune boucle dans une hiérarchie ordinaire', () => {
    const lignes = [ligne({ ligne: 2, manager: 'E-3' }), ligne({ ligne: 3 })];
    expect(detecterLesBoucles(lignes)).toEqual([]);
  });

  it('détecte un cycle à deux et nomme les deux lignes', () => {
    const lignes = [ligne({ ligne: 2, manager: 'E-3' }), ligne({ ligne: 3, manager: 'E-2' })];

    const erreurs = detecterLesBoucles(lignes);
    expect(erreurs).toHaveLength(1);
    expect(erreurs[0]?.regle).toBe(REFUS_IMPORT.BOUCLE_MANAGER);
    // Nommer une seule des deux ferait corriger au hasard.
    expect(erreurs[0]?.lignesLiees?.sort()).toEqual([2, 3]);
  });

  it('détecte un cycle à trois, invisible ligne par ligne', () => {
    const lignes = [
      ligne({ ligne: 2, manager: 'E-3' }),
      ligne({ ligne: 3, manager: 'E-4' }),
      ligne({ ligne: 4, manager: 'E-2' }),
    ];

    const erreurs = detecterLesBoucles(lignes);
    expect(erreurs).toHaveLength(1);
    expect(erreurs[0]?.lignesLiees?.sort()).toEqual([2, 3, 4]);
  });

  it('résout un manager désigné par son adresse', () => {
    const lignes = [
      ligne({ ligne: 2, manager: 'e3@a.tn' }),
      ligne({ ligne: 3, manager: 'e2@a.tn' }),
    ];
    expect(detecterLesBoucles(lignes)).toHaveLength(1);
  });

  it('détecte qu’une ligne se désigne elle-même', () => {
    expect(detecterLesBoucles([ligne({ ligne: 2, manager: 'E-2' })])).toHaveLength(1);
  });

  it('ignore un manager absent du fichier', () => {
    // Il est peut-être déjà dans l'entreprise : c'est une autre vérification.
    expect(detecterLesBoucles([ligne({ ligne: 2, manager: 'E-999' })])).toEqual([]);
  });
});

describe('importable (TST-030)', () => {
  it('refuse dès qu’une seule erreur subsiste', () => {
    expect(
      importable({
        lues: 10,
        valides: 9,
        erreurs: [{ ligne: 5, champ: 'nom', regle: REFUS_IMPORT.VALEUR_REQUISE }],
        avertissements: [],
        conflits: [],
        referencesInconnues: [],
      }),
    ).toBe(false);
  });

  it('refuse un fichier sans ligne de données', () => {
    expect(
      importable({
        lues: 0,
        valides: 0,
        erreurs: [],
        avertissements: [],
        conflits: [],
        referencesInconnues: [],
      }),
    ).toBe(false);
  });

  it('accepte un fichier entièrement valide', () => {
    expect(
      importable({
        lues: 3,
        valides: 3,
        erreurs: [],
        avertissements: [],
        conflits: [],
        referencesInconnues: [],
      }),
    ).toBe(true);
  });
});

describe('rapport téléchargeable', () => {
  it('porte la ligne, la colonne et la valeur refusée', () => {
    const csv = rapportCsv([
      { ligne: 5, champ: 'emailPro', regle: REFUS_IMPORT.VALEUR_INVALIDE, valeur: 'pas-un-mail' },
    ]);

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"Ligne";"Colonne"');
    expect(csv).toContain('"5";"emailPro"');
    expect(csv).toContain('pas-un-mail');
  });
});

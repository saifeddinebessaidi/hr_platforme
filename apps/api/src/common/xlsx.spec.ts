import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { estUnClasseurAncien, estUneArchive, lireXlsx } from './xlsx';

/** Classeur produit par un vrai tableur : feuille masquée, ligne vide, vraie date. */
const classeur = readFileSync(join(__dirname, '__fixtures__', 'employes.xlsx'));

describe('lecture d’un classeur Excel', () => {
  it('lit la première feuille visible, dates et nombres compris', () => {
    const [entetes, ...lignes] = lireXlsx(classeur) ?? [];
    expect(entetes?.cellules.slice(0, 3)).toEqual(['Prénom', 'Nom', 'Email']);
    expect(lignes[0]?.cellules).toEqual([
      'Amina',
      'Ben Salah',
      'amina@exemple.com',
      'Développeuse',
      'TECH',
      'TUNIS',
      '2024-03-01',
      '21698000000',
      '40',
    ]);
  });

  it('saute les lignes vides et garde accents, apostrophes et esperluettes', () => {
    const lignes = lireXlsx(classeur) ?? [];
    // Les numéros sont ceux du tableur : la ligne 3, vide, compte.
    expect(lignes.map(({ numero }) => numero)).toEqual([1, 2, 4]);
    expect(lignes[2]?.cellules.slice(0, 2)).toEqual(['Élodie', "D'Arc & fils"]);
  });

  it('rend `null` sur un fichier abîmé, sans lever', () => {
    expect(lireXlsx(classeur.subarray(0, classeur.length / 2))).toBeNull();
    expect(lireXlsx(Buffer.from('PK\u0003\u0004 pas une archive'))).toBeNull();
  });

  it('reconnaît les formats à leurs octets', () => {
    expect(estUneArchive(classeur)).toBe(true);
    expect(estUneArchive(Buffer.from('nom;prenom'))).toBe(false);
    expect(estUnClasseurAncien(Buffer.from('d0cf11e0a1b11ae1', 'hex'))).toBe(true);
  });
});

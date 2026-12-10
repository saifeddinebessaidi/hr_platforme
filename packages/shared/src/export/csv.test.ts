import { describe, expect, it } from 'vitest';
import { CSV_BOM, celluleCsv, dateFrancaise, ligneCsv } from './csv';

/**
 * Écriture CSV (HRP-042, CA-6).
 *
 * Trois pièges, et tous se payent chez l'utilisateur : l'encodage, le
 * séparateur, et la cellule qui devient une formule à l'ouverture.
 */
describe('cellule CSV', () => {
  it('met tout entre guillemets, sans exception', () => {
    // Décider au cas par cas rend le fichier plus difficile à relire qu'à
    // écrire, pour un gain de quelques octets.
    expect(celluleCsv('Amina')).toBe('"Amina"');
  });

  it('double les guillemets internes', () => {
    expect(celluleCsv('Jean "Jojo" Dupont')).toBe('"Jean ""Jojo"" Dupont"');
  });

  it('conserve un point-virgule sans casser la ligne', () => {
    expect(celluleCsv('Dupont; Jean')).toBe('"Dupont; Jean"');
  });

  it('conserve un saut de ligne', () => {
    expect(celluleCsv('12 rue des Oliviers\nTunis')).toBe('"12 rue des Oliviers\nTunis"');
  });

  it('neutralise une formule sans censurer la valeur', () => {
    // Une cellule qui commence par `=` est **exécutée** à l'ouverture : un nom
    // saisi dans notre formulaire deviendrait une commande sur le poste de
    // qui ouvre le fichier.
    expect(celluleCsv('=1+1')).toBe('"\'=1+1"');
    expect(celluleCsv('+33612345678')).toBe('"\'+33612345678"');
    expect(celluleCsv('-5')).toBe('"\'-5"');
    expect(celluleCsv('@SUM(A1)')).toBe('"\'@SUM(A1)"');
  });

  it('neutralise une amorce masquée par une tabulation', () => {
    // `\\t=cmd` est traité comme `=cmd` : l'espace initial est ignoré avant
    // l'analyse.
    expect(celluleCsv('\t=cmd')).toBe('"\'\t=cmd"');
  });

  it('rend une chaîne vide pour une valeur absente', () => {
    expect(celluleCsv(null)).toBe('');
    expect(celluleCsv(undefined)).toBe('');
  });
});

describe('ligne CSV', () => {
  it('sépare par un point-virgule et termine en CRLF', () => {
    expect(ligneCsv(['a', 'b'])).toBe('"a";"b"\r\n');
  });
});

describe('date française', () => {
  it('reformate la date civile', () => {
    // Rendue telle quelle, `2026-03-01` est lue comme du texte par un tableur
    // francophone, et la colonne ne se trie plus.
    expect(dateFrancaise('2026-03-01')).toBe('01/03/2026');
  });

  it('rend vide ce qui n’est pas une date', () => {
    expect(dateFrancaise(null)).toBe('');
    expect(dateFrancaise('')).toBe('');
  });
});

describe('marque d’ordre d’octets', () => {
  it('est un caractère unique, en tête de fichier', () => {
    // Sans elle, un tableur francophone lit l'UTF-8 comme du Latin-1 et
    // affiche « BenoÃ®t ».
    expect(CSV_BOM).toHaveLength(1);
    expect(CSV_BOM.charCodeAt(0)).toBe(0xfeff);
  });
});

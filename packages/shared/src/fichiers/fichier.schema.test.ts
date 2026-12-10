import { describe, expect, it } from 'vitest';
import {
  DOMAINES_FICHIER,
  PERMISSION_LECTURE_PAR_DOMAINE,
  cleDeStockage,
  detecterLeType,
  extensionDe,
  tenantDeLaCle,
} from './fichier.schema';

/**
 * Détection par contenu et clé de stockage (HRP-044, CA-1 et CA-6).
 *
 * Fonctions pures : la question « ce fichier est-il vraiment un PDF ? » doit
 * se trancher sans disque, et chaque forme refusée doit pouvoir s'éprouver.
 */

const octets = (...valeurs: number[]): Uint8Array => new Uint8Array(valeurs);
const texte = (valeur: string): Uint8Array => new TextEncoder().encode(valeur);

describe('détection du type par le contenu (CA-6)', () => {
  it('reconnaît un PDF à sa signature', () => {
    expect(detecterLeType(texte('%PDF-1.7\nblabla'))).toBe('PDF');
  });

  it('reconnaît un PNG et un JPEG', () => {
    expect(detecterLeType(octets(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00))).toBe(
      'PNG',
    );
    expect(detecterLeType(octets(0xff, 0xd8, 0xff, 0xe0, 0x00))).toBe('JPEG');
  });

  it('refuse un exécutable renommé en .pdf', () => {
    // Le cœur du critère : renommer prend une seconde, l'extension ne prouve
    // rien.
    expect(detecterLeType(octets(0x4d, 0x5a, 0x90, 0x00), 'pdf')).toBeNull();
  });

  it('sépare DOCX et XLSX par leur contenu, non par leur nom', () => {
    const zip = [0x50, 0x4b, 0x03, 0x04];
    const docx = new Uint8Array([...zip, ...texte('[Content_Types].xmlword/document.xml')]);
    const xlsx = new Uint8Array([...zip, ...texte('[Content_Types].xmlxl/workbook.xml')]);

    expect(detecterLeType(docx, 'xlsx')).toBe('DOCX');
    expect(detecterLeType(xlsx, 'docx')).toBe('XLSX');
  });

  it('refuse une archive ZIP qui n’est ni l’un ni l’autre', () => {
    expect(detecterLeType(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]), 'docx')).toBeNull();
  });

  it('accepte un CSV annoncé comme tel, parce qu’il n’a pas de signature', () => {
    expect(detecterLeType(texte('nom;prenom\nBen Salah;Amina'), 'csv')).toBe('CSV');
  });

  it('refuse du binaire annoncé en .csv', () => {
    // Un octet nul ne se trouve pas dans du texte : c'est tout ce qu'on peut
    // vérifier d'un format sans signature, et c'est vérifié.
    expect(detecterLeType(octets(0x00, 0x01, 0x02, 0x03), 'csv')).toBeNull();
  });

  it('refuse du texte annoncé en .pdf', () => {
    // L'extension ne sert qu'au CSV : elle n'ouvre rien d'autre.
    expect(detecterLeType(texte('bonjour'), 'pdf')).toBeNull();
  });

  it('refuse un contenu vide', () => {
    expect(detecterLeType(new Uint8Array(0), 'pdf')).toBeNull();
  });
});

describe('extension déclarée', () => {
  it('rend l’extension en minuscules, sans le point', () => {
    expect(extensionDe('Contrat.PDF')).toBe('pdf');
  });

  it('rend une chaîne vide sans extension, ou pour un fichier caché', () => {
    expect(extensionDe('contrat')).toBe('');
    expect(extensionDe('.gitignore')).toBe('');
  });
});

describe('clé de stockage (CA-1)', () => {
  const cle = cleDeStockage({
    tenantId: '01930000-0000-7000-8000-0000000000aa',
    domaine: 'employe_document',
    annee: 2026,
    identifiant: 'f-1',
  });

  it('porte le tenant dans le chemin', () => {
    // Une erreur d'isolation se voit : un fichier de A sous le préfixe de B
    // saute aux yeux, là où un identifiant opaque n'aurait rien dit.
    expect(cle).toBe('tenant/01930000-0000-7000-8000-0000000000aa/employe_document/2026/f-1');
    expect(tenantDeLaCle(cle)).toBe('01930000-0000-7000-8000-0000000000aa');
  });

  it('ne reconnaît pas une clé d’une autre forme', () => {
    expect(tenantDeLaCle('public/f-1')).toBeNull();
    expect(tenantDeLaCle('tenant/a/b')).toBeNull();
  });
});

describe('permissions par domaine', () => {
  it('couvre tous les domaines déclarés', () => {
    // Un domaine ajouté sans permission resterait sans contrôle : le `Record`
    // complet l'interdit, et ce test le dit à voix haute.
    for (const domaine of DOMAINES_FICHIER) {
      expect(PERMISSION_LECTURE_PAR_DOMAINE[domaine], domaine).toBeDefined();
    }
  });
});

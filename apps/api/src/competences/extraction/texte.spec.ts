import { deflateSync } from 'node:zlib';
import { pdf, zip } from '../../../test/fabriques-documents';
import { texteDuDocument } from './texte';

/**
 * Lecture du texte d'un document, sans bibliothèque (`HRP-130`).
 *
 * Les documents sont **fabriqués dans le test**, octet par octet : un PDF à
 * flux littéral ou compressé, une archive DOCX montée à la main. Ce qui
 * compte autant que ce qui se lit est ce qui **ne se lit pas** — un scan, un
 * flux chiffré, une archive tronquée rendent `null` ou un texte vide, jamais
 * une exception (`CA-7` : la saisie manuelle reste disponible).
 */

const documentXml = (corps: string) =>
  Buffer.from(`<?xml version="1.0"?><w:document><w:body>${corps}</w:body></w:document>`, 'utf8');

// ---------------------------------------------------------------------------
// Aiguillage
// ---------------------------------------------------------------------------

describe('HRP-130 — texteDuDocument, aiguillage par type', () => {
  it('rend null pour un type dont la plateforme ne lit pas le texte (image, classeur)', () => {
    expect(texteDuDocument('PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(texteDuDocument('XLSX', zip([{ nom: 'xl/a.xml', contenu: Buffer.from('x') }]))).toBe(
      null,
    );
  });

  it('lit un CSV et un JSON en UTF-8', () => {
    expect(texteDuDocument('CSV', Buffer.from('compétence;niveau\nSQL;3', 'utf8'))).toBe(
      'compétence;niveau\nSQL;3',
    );
    expect(texteDuDocument('JSON', Buffer.from('{"langue":"Français"}', 'utf8'))).toBe(
      '{"langue":"Français"}',
    );
  });

  it('retombe en Windows-1252 quand l’UTF-8 échoue (même règle que HRP-047)', () => {
    // « é » en Windows-1252 est l'octet 0xE9 seul : invalide en UTF-8.
    const octets = Buffer.from([0x63, 0x6f, 0x6d, 0x70, 0xe9, 0x74, 0x65, 0x6e, 0x63, 0x65]);
    expect(texteDuDocument('CSV', octets)).toBe('compétence');
  });
});

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

describe('HRP-130 — texteDuDocument, DOCX lu par l’archive', () => {
  it('lit le corps compressé, paragraphes, tabulations et entités compris', () => {
    const docx = zip([
      { nom: '[Content_Types].xml', contenu: Buffer.from('<Types/>') },
      {
        nom: 'word/document.xml',
        contenu: documentXml(
          '<w:p><w:r><w:t>Compétences</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>SQL</w:t><w:tab/><w:t>Python</w:t><w:br/><w:t>R&amp;D &lt;3&gt; &quot;x&quot; &apos;y&apos; &#x41;&#66;</w:t></w:r></w:p>',
        ),
      },
    ]);
    expect(texteDuDocument('DOCX', docx)).toBe('Compétences\nSQL Python\nR&D <3> "x" \'y\' AB\n');
  });

  it('lit une entrée stockée sans compression', () => {
    const docx = zip([
      { nom: 'word/document.xml', contenu: documentXml('<w:p>Excel</w:p>'), methode: 0 },
    ]);
    expect(texteDuDocument('DOCX', docx)).toBe('Excel\n');
  });

  it('rend null pour une méthode de compression qu’il ne sait pas lire', () => {
    const docx = zip([
      { nom: 'word/document.xml', contenu: documentXml('<w:p>Excel</w:p>'), methode: 12 },
    ]);
    expect(texteDuDocument('DOCX', docx)).toBeNull();
  });

  it('rend null pour une archive sans corps de document', () => {
    const docx = zip([{ nom: 'word/styles.xml', contenu: Buffer.from('<w:styles/>') }]);
    expect(texteDuDocument('DOCX', docx)).toBeNull();
  });

  it('rend null sans fin de répertoire central, ou pour un fichier trop court', () => {
    expect(texteDuDocument('DOCX', Buffer.from('PK\x03\x04 pas une archive complète'))).toBe(null);
    expect(texteDuDocument('DOCX', Buffer.from('PK'))).toBeNull();
  });

  it('rend null quand le répertoire central ne porte pas sa signature', () => {
    const docx = zip([{ nom: 'word/document.xml', contenu: documentXml('<w:p>SQL</w:p>') }]);
    // Le décalage du répertoire central pointe désormais sur l'en-tête local.
    docx.writeUInt32LE(0, docx.length - 6);
    expect(texteDuDocument('DOCX', docx)).toBeNull();
  });

  it('rend null, sans lever, quand l’archive annonce un répertoire hors du fichier', () => {
    const docx = zip([{ nom: 'word/document.xml', contenu: documentXml('<w:p>SQL</w:p>') }]);
    docx.writeUInt32LE(0x7fffffff, docx.length - 6);
    expect(texteDuDocument('DOCX', docx)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

describe('HRP-130 — texteDuDocument, PDF lu par ses opérateurs de texte', () => {
  it('lit un flux littéral : Tj, TJ, apostrophe, guillemet, et les changements de ligne', () => {
    const contenu = [
      'BT /F1 12 Tf 72 700 Td (Comp\\351tences) Tj',
      '0 -14 Td (SQL) Tj 50 0 Td (Python) Tj',
      'T* [(Ges) 20 (tion) -300 (de) -10.5 (projet)] TJ',
      "(Anglais courant) '",
      '1 0 0 1 72 600 Tm (Excel) Tj',
      '0 0 1 rg 2 2 ", (Docker) " ET',
    ].join('\n');
    expect(texteDuDocument('PDF', pdf({ contenu }))).toBe(
      'Compétences\nSQL Python\nGestion deprojet\nAnglais courant\nExcel\nDocker',
    );
  });

  it('lit un flux compressé par FlateDecode', () => {
    const contenu = deflateSync(Buffer.from('BT (Kubernetes) Tj ET', 'latin1'));
    expect(texteDuDocument('PDF', pdf({ contenu, dictionnaire: '/Filter /FlateDecode' }))).toBe(
      'Kubernetes',
    );
  });

  it('ignore une image, un filtre inconnu et un flux compressé illisible, sans lever', () => {
    const document = pdf(
      { contenu: 'BT (Image) Tj ET', dictionnaire: '/Type /XObject /Subtype /Image' },
      { contenu: 'BT (Dct) Tj ET', dictionnaire: '/Filter /DCTDecode' },
      { contenu: 'pas du zlib', dictionnaire: '/Filter /FlateDecode' },
      { contenu: 'BT (Lu) Tj ET' },
    );
    expect(texteDuDocument('PDF', document)).toBe('Lu');
  });

  it('rend un texte vide pour un PDF numérisé — CA-7, la saisie manuelle reste', () => {
    expect(texteDuDocument('PDF', pdf({ contenu: 'q 600 0 0 800 0 0 cm /Im1 Do Q' }))).toBe('');
  });

  it('s’arrête sur un flux sans fin, sans lever', () => {
    const tronque = Buffer.from('%PDF-1.7\n1 0 obj\n<< >>\nstream\nBT (Perdu) Tj', 'latin1');
    expect(texteDuDocument('PDF', tronque)).toBe('');
  });

  it('lit un flux qui ne suit aucun « obj » (dictionnaire pris depuis le début)', () => {
    const nu = Buffer.from('stream\nBT (Seul) Tj ET\nendstream', 'latin1');
    expect(texteDuDocument('PDF', nu)).toBe('Seul');
  });

  it('ignore les chaînes hexadécimales, dans et hors des tableaux, closes ou non', () => {
    expect(texteDuDocument('PDF', pdf({ contenu: 'BT <0041> Tj [<0042> (C) - x] TJ ET' }))).toBe(
      'C',
    );
    // Un tableau sans opérateur `TJ` derrière ne se rend pas.
    expect(texteDuDocument('PDF', pdf({ contenu: 'BT [(D) <00' }))).toBe('');
    expect(texteDuDocument('PDF', pdf({ contenu: 'BT (E) Tj <00' }))).toBe('E');
  });

  it('traverse les dictionnaires et les nombres isolés sans les prendre pour du texte', () => {
    const contenu = '<< /MCID 0 >> BDC - BT 12 TL (F) Tj Td ET EMC';
    expect(texteDuDocument('PDF', pdf({ contenu }))).toBe('F');
  });

  it('décode les échappements d’une chaîne littérale', () => {
    const contenu =
      'BT (a\\(b\\)c\\\\d\\te\\bf\\fg) Tj T* (h\\101\\7i) Tj T* (j\\\nk\\\r\nl\\\rm\\qn) Tj T* (o(p)q) Tj ET';
    expect(texteDuDocument('PDF', pdf({ contenu }))).toBe('a(b)c\\d\tefg\nhA\x07i\njklmqn\no(p)q');
  });

  it('rend les échappements de saut de ligne comme une coupure', () => {
    expect(texteDuDocument('PDF', pdf({ contenu: 'BT (x\\ny\\rz) Tj ET' }))).toBe('x\ny\rz');
  });

  it('tolère une chaîne littérale non refermée, ou un échappement en fin de flux', () => {
    expect(texteDuDocument('PDF', Buffer.from('stream\n(ouverte\nendstream', 'latin1'))).toBe('');
    expect(texteDuDocument('PDF', Buffer.from('stream\n(fin\\', 'latin1'))).toBe('');
    expect(texteDuDocument('PDF', Buffer.from('stream\nBT (x\\endstream', 'latin1'))).toBe('');
  });
});

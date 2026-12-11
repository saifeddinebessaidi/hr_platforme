import { inflateSync } from 'node:zlib';
import {
  RANGEES_PAR_PAGE_EXPORT,
  selectionnerExport,
  type LigneExportOrganigramme,
  type NoeudExportOrganigramme,
} from '@hrp/shared';
import { chainePdf, documentPdf, n } from './pdf';
import { largeurTexte, planifier, rendrePdf, rendreSvg, tronquer, type Entete } from './rendu';

/**
 * Mise en page et écriture du fichier exporté (`HRP-128`), sans base.
 *
 * Le PDF est écrit **à la main** : faute de bibliothèque, c'est ce test qui
 * tient lieu de lecteur. Il relit la table des positions, décompresse chaque
 * flux et vérifie que ce qui doit s'y lire s'y lit — `CA-1` demande un
 * fichier lisible, et un décalage d'un octet dans la table le rend illisible
 * sans que rien d'autre ne le dise.
 */

const ENTETE: Entete = {
  titre: 'Organigramme — Entreprise (A)',
  sousTitre: 'Organigramme complet · exporté le 11 décembre 2026',
  mentionPied: 'Document interne — contient des données personnelles',
  pagination: (page, total) => `Page ${page} / ${total}`,
  boucle: 'Boucle hiérarchique',
};

const CREE_LE = new Date('2026-12-11T09:30:00.000Z');

function ligne(
  id: string,
  managerId: string | null,
  nom: string,
  extra: Partial<LigneExportOrganigramme> = {},
): LigneExportOrganigramme {
  return { id, managerId, nom, poste: 'Ingénieure', departement: 'Produit', ...extra };
}

/** Une chaîne : chaque personne est la seule collaboratrice de la précédente. */
function chaine(longueur: number): NoeudExportOrganigramme[] {
  const lignes = Array.from({ length: longueur }, (_, i) =>
    ligne(
      `id-${String(i).padStart(4, '0')}`,
      i === 0 ? null : `id-${String(i - 1).padStart(4, '0')}`,
      `Personne ${i}`,
    ),
  );
  return selectionnerExport(lignes, {})!;
}

/** Un chef et `nombre` collaborateurs directs. */
function equipe(nombre: number): NoeudExportOrganigramme[] {
  const lignes = [
    ligne('chef', null, 'Chef'),
    ...Array.from({ length: nombre }, (_, i) =>
      ligne(
        `c-${String(i).padStart(4, '0')}`,
        'chef',
        `Collaborateur ${String(i).padStart(4, '0')}`,
      ),
    ),
  ];
  return selectionnerExport(lignes, {})!;
}

// ---------------------------------------------------------------------------
// Lecteur PDF minimal
// ---------------------------------------------------------------------------

interface PdfLu {
  objets: Map<number, Buffer>;
  flux: string[];
  pages: number;
  boites: string[];
}

function lirePdf(fichier: Buffer): PdfLu {
  const texte = fichier.toString('latin1');
  expect(texte.startsWith('%PDF-1.4\n')).toBe(true);
  expect(texte.endsWith('%%EOF\n')).toBe(true);

  // `startxref` pointe exactement sur le mot `xref`.
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/u.exec(texte)![1]);
  expect(texte.slice(startxref, startxref + 4)).toBe('xref');

  const entete = /^xref\n0 (\d+)\n/u.exec(texte.slice(startxref))!;
  const total = Number(entete[1]);
  const lignes = texte
    .slice(startxref + entete[0].length)
    .split('\n')
    .slice(0, total);
  expect(lignes[0]).toBe('0000000000 65535 f ');

  const objets = new Map<number, Buffer>();
  for (let numero = 1; numero < total; numero += 1) {
    const position = Number(lignes[numero]!.slice(0, 10));
    // Chaque position de la table tombe sur l'en-tête de son objet.
    expect(texte.slice(position, position + `${numero} 0 obj\n`.length)).toBe(`${numero} 0 obj\n`);
    const fin = texte.indexOf('\nendobj\n', position);
    objets.set(numero, fichier.subarray(position + `${numero} 0 obj\n`.length, fin));
  }

  const flux: string[] = [];
  const boites: string[] = [];
  for (const contenu of objets.values()) {
    const brut = contenu.toString('latin1');
    if (brut.startsWith('<< /Type /Page ')) boites.push(/\/MediaBox \[([^\]]+)\]/u.exec(brut)![1]!);
    const longueur = /^<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/u.exec(brut);
    if (longueur === null) continue;
    const debut = longueur[0].length;
    const compresse = contenu.subarray(debut, debut + Number(longueur[1]));
    expect(contenu.subarray(debut + Number(longueur[1])).toString('latin1')).toBe('\nendstream');
    flux.push(inflateSync(compresse).toString('latin1'));
  }
  const pages = Number(/\/Type \/Pages \/Count (\d+)/u.exec(objets.get(2)!.toString('latin1'))![1]);
  return { objets, flux, pages, boites };
}

// ---------------------------------------------------------------------------

describe('HRP-128 — chaînes et nombres PDF', () => {
  it('encode les accents en WinAnsi et échappe parenthèses et barre oblique inverse', () => {
    expect(chainePdf('Équipe (RH) \\ été')).toBe(
      `(${String.fromCharCode(0xc9)}quipe \\(RH\\) \\\\ ${String.fromCharCode(0xe9)}t${String.fromCharCode(0xe9)})`,
    );
  });

  it('place les caractères typographiques dans 0x80–0x9F et rabat les espaces insécables', () => {
    expect(chainePdf('€—…œ’')).toBe(`(${String.fromCharCode(0x80, 0x97, 0x85, 0x9c, 0x92)})`);
    // Les espaces fines qu'`Intl` glisse dans une date deviennent des espaces.
    expect(chainePdf('11 déc. ')).toBe(
      `(11 d${String.fromCharCode(0xe9)}c.${String.fromCharCode(0xa0)})`,
    );
  });

  it('ne dessine pas un caractère inconnu comme un autre : « ? » (WinAnsi)', () => {
    // Hors Latin-1 et sans place dans la table : un point d'interrogation.
    expect(chainePdf('漢')).toBe('(?)');
    // Un code de contrôle C1, que WinAnsi réserve à d'autres glyphes.
    expect(chainePdf('\u0085')).toBe('(?)');
    // Un caractère de contrôle C0 devient une espace.
    expect(chainePdf('a\tb')).toBe('(a b)');
  });

  it('écrit les nombres avec deux décimales au plus', () => {
    expect(n(595.28)).toBe('595.28');
    expect(n(1 / 3)).toBe('0.33');
    expect(n(12)).toBe('12');
  });

  it('assemble un document dont la table des positions désigne chaque objet (CA-1)', () => {
    const pdf = documentPdf([{ largeur: 100, hauteur: 200, flux: 'BT ET' }], {
      titre: 'Été — test',
      creeLe: CREE_LE,
    });
    const lu = lirePdf(pdf);
    expect(lu.pages).toBe(1);
    expect(lu.flux).toEqual(['BT ET']);
    expect(lu.boites).toEqual(['0 0 100 200']);
    // Le titre voyage en UTF-16BE avec marque d'ordre, la date en UTC.
    const info = lu.objets.get(5)!.toString('latin1');
    expect(info).toContain('/Title <FEFF00C9');
    expect(info).toContain('/CreationDate (D:20261211093000Z)');
  });
});

describe('HRP-128 — mise en page', () => {
  it('un arbre vide tient sur une page, sans retrait', () => {
    const plan = planifier([], true);
    expect(plan.pages).toBe(1);
    expect(plan.places).toEqual([]);
    // La page unique garde la hauteur d'une rangée : un fichier vide reste un fichier.
    expect(plan.hauteur).toBeGreaterThan(0);
    expect(planifier([], false).pages).toBe(1);
  });

  it('pagine entre deux rangées, vingt par page A4 (CA-1)', () => {
    const noeuds = equipe(RANGEES_PAR_PAGE_EXPORT * 2);
    const plan = planifier(noeuds, false);
    expect(plan.pages).toBe(3);
    expect(plan.hauteur).toBeCloseTo(841.89);
    // Toutes les rangées d'une page sont à des hauteurs distinctes et la
    // vingt-et-unième recommence en haut de la page suivante.
    expect(plan.places[RANGEES_PAR_PAGE_EXPORT]!.page).toBe(1);
    expect(plan.places[RANGEES_PAR_PAGE_EXPORT]!.y).toBe(plan.places[0]!.y);
    // Le retrait suit la profondeur.
    expect(plan.places[1]!.x).toBeGreaterThan(plan.places[0]!.x);
  });

  it('une page unique grandit avec l’arbre et resserre le retrait d’un arbre profond', () => {
    const profond = chaine(40);
    const plan = planifier(profond, true);
    expect(plan.pages).toBe(1);
    expect(plan.places.every((place) => place.page === 0)).toBe(true);
    // La dernière boîte ne déborde pas à droite de la page.
    expect(plan.places.at(-1)!.x + 240).toBeLessThanOrEqual(plan.largeur - 36 + 0.001);
  });
});

describe('HRP-128 — PDF (CA-1)', () => {
  it('écrit une page par tranche de vingt, avec titre, date, pied et pagination', () => {
    const noeuds = equipe(45);
    const pdf = rendrePdf(planifier(noeuds, false), ENTETE, CREE_LE);
    const lu = lirePdf(pdf);

    expect(lu.pages).toBe(3);
    expect(lu.flux).toHaveLength(3);
    const tout = lu.flux.join('\n');
    expect(tout).toContain(chainePdf(ENTETE.titre));
    expect(tout).toContain(chainePdf(ENTETE.sousTitre));
    expect(lu.flux[2]).toContain(chainePdf('Page 3 / 3'));
    expect(lu.flux[0]).toContain(chainePdf('Page 1 / 3'));
    expect(tout).toContain(chainePdf('Collaborateur 0044'));
    // Polices standard, jamais embarquées.
    expect(lu.objets.get(3)!.toString('latin1')).toContain('/BaseFont /Helvetica ');
    expect(lu.objets.get(4)!.toString('latin1')).toContain('/BaseFont /Helvetica-Bold ');
  });

  it('fait partir du haut de la zone le trait d’une branche continuée d’une page à l’autre', () => {
    // Le chef est en page 1, ses collaborateurs de la page 2 se rattachent
    // au haut de la zone (MARGE + ENTETE − 8 = 80 depuis le haut).
    const plan = planifier(equipe(25), false);
    const lu = lirePdf(rendrePdf(plan, ENTETE, CREE_LE));
    const haut = n(plan.hauteur - 80);
    expect(lu.flux[1]).toMatch(new RegExp(`\\d+(\\.\\d+)? ${haut.replace('.', '\\.')} m `, 'u'));
  });

  it('marque une boucle d’un cadre pointillé rouge et d’une mention (HRP-050)', () => {
    const noeuds = selectionnerExport(
      [ligne('a', 'b', 'Alpha'), ligne('b', 'a', 'Bêta'), ligne('r', null, 'Racine')],
      {},
    )!;
    expect(noeuds.filter((noeud) => noeud.boucle)).toHaveLength(2);
    const lu = lirePdf(rendrePdf(planifier(noeuds, false), ENTETE, CREE_LE));
    expect(lu.flux[0]).toContain('0.8 0.15 0.15 RG [3 2] 0 d');
    expect(lu.flux[0]).toContain(chainePdf('Boucle hiérarchique — Ingénieure · Produit'));
  });

  it('n’écrit pas de séparateur quand poste et département manquent', () => {
    const noeuds = selectionnerExport(
      [ligne('a', null, 'Seule', { poste: '', departement: null })],
      {},
    )!;
    const flux = lirePdf(rendrePdf(planifier(noeuds, false), ENTETE, CREE_LE)).flux[0]!;
    expect(flux).toContain('() Tj');
    expect(flux).not.toContain(chainePdf(' · '));
  });

  it('réduit à l’échelle une page unique plus haute que ce que lit un lecteur PDF', () => {
    const plan = planifier(equipe(500), true);
    expect(plan.hauteur).toBeGreaterThan(14_400);
    const lu = lirePdf(rendrePdf(plan, ENTETE, CREE_LE));
    expect(lu.pages).toBe(1);
    const [, , largeur, hauteur] = lu.boites[0]!.split(' ').map(Number);
    expect(hauteur).toBeCloseTo(14_400, 0);
    expect(largeur).toBeLessThan(595.28);
    expect(
      lu.flux[0]!.startsWith(`${n(14_400 / plan.hauteur)} 0 0 ${n(14_400 / plan.hauteur)} 0 0 cm`),
    ).toBe(true);
  });

  it('ne réduit pas une page unique qui tient', () => {
    const lu = lirePdf(rendrePdf(planifier(equipe(3), true), ENTETE, CREE_LE));
    expect(lu.flux[0]).not.toContain(' cm');
  });
});

describe('HRP-128 — SVG pixellisé par le navigateur (CA-6)', () => {
  it('compose une seule image, fond plein, textes échappés', () => {
    const noeuds = selectionnerExport(
      [ligne('r', null, 'R&D <Tête> "A"'), ligne('a', 'b', 'Alpha'), ligne('b', 'a', 'Bêta')],
      {},
    )!;
    const svg = rendreSvg(planifier(noeuds, true), ENTETE).toString('utf8');
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg ')).toBe(true);
    expect(svg).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
    expect(svg).toContain('R&amp;D &lt;Tête&gt; &quot;A&quot;');
    expect(svg).not.toContain('<Tête>');
    expect(svg).toContain(`<title>${ENTETE.titre}</title>`);
    // La boucle est pointillée, le reste en trait plein.
    expect(svg).toContain('stroke="#cc2626" stroke-dasharray="3 2"');
    expect(svg).toContain('stroke="#8c99ad"');
    // Titre en gras, pagination alignée à droite.
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain('text-anchor="end"');
    expect(svg).toContain('Page 1 / 1');
    expect(svg).toContain('<polyline points=');
  });
});

describe('HRP-128 — métrique du texte', () => {
  it('mesure les lettres accentuées comme leur lettre de base, et les signes connus', () => {
    expect(largeurTexte('é', 10, false)).toBe(largeurTexte('e', 10, false));
    expect(largeurTexte('—', 10, false)).toBe(10);
    // Hors ASCII et sans décomposition : la chasse par défaut.
    expect(largeurTexte('ß', 10, false)).toBeCloseTo(5.56);
    expect(largeurTexte('A', 10, true)).toBeGreaterThan(largeurTexte('A', 10, false));
  });

  it('tronque par « … » ce qui ne tient pas, et laisse le reste intact', () => {
    expect(tronquer('Court', 9, false, 200)).toBe('Court');
    const coupe = tronquer('Un intitulé de poste beaucoup trop long pour sa boîte', 9, true, 80);
    expect(coupe.endsWith('…')).toBe(true);
    expect(largeurTexte(coupe, 9, true)).toBeLessThanOrEqual(80);
    // Une largeur où même « … » ne tient pas rend « … » seul.
    expect(tronquer('Abc', 9, false, 1)).toBe('…');
  });
});

import { RANGEES_PAR_PAGE_EXPORT, type NoeudExportOrganigramme } from '@hrp/shared';
import { chainePdf, documentPdf, n, type PagePdf } from './pdf';

/**
 * Mise en page de l'organigramme exporté (`HRP-128`), une seule fois pour
 * le PDF et pour l'image.
 *
 * **Un arbre en retrait, pas une pyramide** (écart assumé) : une pyramide de
 * cinquante personnes déborde déjà d'une page A4 en largeur, et la couper
 * en pages la rend illisible. En retrait, chaque personne occupe une
 * rangée, la largeur ne dépend que de la profondeur, et la pagination
 * tombe entre deux rangées — `CA-1` demande un fichier paginé **lisible**.
 * C'est aussi la forme que prend l'arbre à l'écran (`HRP-053`) : le
 * lecteur retrouve sur papier ce qu'il a regardé.
 *
 * Toutes les mesures sont en **points** (1/72 de pouce), l'unité du PDF ;
 * le SVG reprend les mêmes nombres, et le navigateur le pixellise à 300 dpi
 * en multipliant par 300/72 (`CA-6`).
 */

const A4 = { largeur: 595.28, hauteur: 841.89 } as const;
const MARGE = 36;
const ENTETE = 52;
const PIED = 22;
const BOITE_L = 240;
const BOITE_H = 26;
const PAS = 34;
const RETRAIT_MAX = 22;
/** Plus grande page admise par les lecteurs PDF (14 400 pt, soit 5 m). */
const PAGE_MAX = 14_400;

/** Ce qu'il faut écrire en tête et en pied de chaque page. */
export interface Entete {
  titre: string;
  sousTitre: string;
  mentionPied: string;
  /** « Page {page} / {total} » — le gabarit, pour que le texte ne vive qu'à un endroit. */
  pagination: (page: number, total: number) => string;
  boucle: string;
}

interface Place {
  noeud: NoeudExportOrganigramme;
  page: number;
  x: number;
  /** Haut de la boîte, mesuré depuis le haut de la page. */
  y: number;
}

export interface Plan {
  largeur: number;
  hauteur: number;
  pages: number;
  places: Place[];
}

export function planifier(noeuds: readonly NoeudExportOrganigramme[], pageUnique: boolean): Plan {
  const profondeurMax = noeuds.reduce((max, noeud) => Math.max(max, noeud.profondeur), 0);
  const largeurUtile = A4.largeur - 2 * MARGE;
  // Un arbre profond resserre le retrait plutôt que de déborder à droite.
  const retrait =
    profondeurMax === 0 ? 0 : Math.min(RETRAIT_MAX, (largeurUtile - BOITE_L) / profondeurMax);
  const haut = MARGE + ENTETE;

  const places = noeuds.map((noeud, i) => {
    const rang = pageUnique ? i : i % RANGEES_PAR_PAGE_EXPORT;
    return {
      noeud,
      page: pageUnique ? 0 : Math.floor(i / RANGEES_PAR_PAGE_EXPORT),
      x: MARGE + noeud.profondeur * retrait,
      y: haut + rang * PAS,
    };
  });

  return {
    largeur: A4.largeur,
    hauteur: pageUnique ? haut + Math.max(1, noeuds.length) * PAS + PIED + MARGE : A4.hauteur,
    pages: pageUnique ? 1 : Math.max(1, Math.ceil(noeuds.length / RANGEES_PAR_PAGE_EXPORT)),
    places,
  };
}

// ---------------------------------------------------------------------------
// Primitives communes aux deux formats
// ---------------------------------------------------------------------------

type Primitive =
  | { nature: 'boite'; x: number; y: number; l: number; h: number; boucle: boolean }
  | { nature: 'trait'; points: readonly (readonly [number, number])[] }
  | {
      nature: 'texte';
      x: number;
      y: number;
      taille: number;
      gras: boolean;
      texte: string;
      teinte: 'fort' | 'doux';
      aDroite?: boolean;
    };

function primitivesDeLaPage(plan: Plan, page: number, entete: Entete): Primitive[] {
  const sortie: Primitive[] = [];
  const bas = plan.hauteur - MARGE;

  sortie.push({
    nature: 'texte',
    x: MARGE,
    y: MARGE + 14,
    taille: 13,
    gras: true,
    texte: entete.titre,
    teinte: 'fort',
  });
  sortie.push({
    nature: 'texte',
    x: MARGE,
    y: MARGE + 29,
    taille: 8,
    gras: false,
    texte: entete.sousTitre,
    teinte: 'doux',
  });
  sortie.push({
    nature: 'trait',
    points: [
      [MARGE, MARGE + 38],
      [plan.largeur - MARGE, MARGE + 38],
    ],
  });

  const parIndex = plan.places;
  plan.places.forEach((place) => {
    if (place.page !== page) return;
    const parent = place.noeud.parent === null ? null : parIndex[place.noeud.parent]!;
    if (parent !== null) {
      const xLien = parent.x + 8;
      // Parent sur une page précédente : le trait part du haut de la zone,
      // pour dire que la branche continue d'ailleurs.
      const yDepart = parent.page === page ? parent.y + BOITE_H : MARGE + ENTETE - 8;
      const yMilieu = place.y + BOITE_H / 2;
      sortie.push({
        nature: 'trait',
        points: [
          [xLien, yDepart],
          [xLien, yMilieu],
          [place.x, yMilieu],
        ],
      });
    }
  });

  plan.places.forEach((place) => {
    if (place.page !== page) return;
    const { noeud } = place;
    sortie.push({
      nature: 'boite',
      x: place.x,
      y: place.y,
      l: BOITE_L,
      h: BOITE_H,
      boucle: noeud.boucle,
    });
    const largeurTexte = BOITE_L - 12;
    sortie.push({
      nature: 'texte',
      x: place.x + 6,
      y: place.y + 11,
      taille: 9,
      gras: true,
      teinte: 'fort',
      texte: tronquer(noeud.nom, 9, true, largeurTexte),
    });
    const details = [noeud.poste, noeud.departement]
      .filter((v): v is string => Boolean(v))
      .join(' · ');
    sortie.push({
      nature: 'texte',
      x: place.x + 6,
      y: place.y + 21,
      taille: 7,
      gras: false,
      teinte: 'doux',
      texte: tronquer(
        noeud.boucle ? `${entete.boucle} — ${details}` : details,
        7,
        false,
        largeurTexte,
      ),
    });
  });

  sortie.push({
    nature: 'texte',
    x: MARGE,
    y: bas + 14,
    taille: 7,
    gras: false,
    texte: entete.mentionPied,
    teinte: 'doux',
  });
  sortie.push({
    nature: 'texte',
    x: plan.largeur - MARGE,
    y: bas + 14,
    taille: 7,
    gras: false,
    teinte: 'doux',
    aDroite: true,
    texte: entete.pagination(page + 1, plan.pages),
  });
  return sortie;
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export function rendrePdf(plan: Plan, entete: Entete, creeLe: Date): Buffer {
  // Une page unique plus haute que ce que lisent les lecteurs PDF est
  // réduite à l'échelle plutôt que coupée.
  const echelle = plan.hauteur > PAGE_MAX ? PAGE_MAX / plan.hauteur : 1;
  const H = plan.hauteur;
  const y = (haut: number): number => H - haut;

  const pages: PagePdf[] = [];
  for (let page = 0; page < plan.pages; page += 1) {
    const ops: string[] = [];
    if (echelle !== 1) ops.push(`${n(echelle)} 0 0 ${n(echelle)} 0 0 cm`);
    for (const p of primitivesDeLaPage(plan, page, entete)) {
      if (p.nature === 'trait') {
        const [premier, ...suite] = p.points;
        ops.push(
          `0.62 0.66 0.72 RG 0.6 w ${n(premier![0])} ${n(y(premier![1]))} m ` +
            suite.map(([px, py]) => `${n(px)} ${n(y(py))} l`).join(' ') +
            ' S',
        );
      } else if (p.nature === 'boite') {
        ops.push(
          (p.boucle ? '0.8 0.15 0.15 RG [3 2] 0 d ' : '0.55 0.6 0.68 RG [] 0 d ') +
            `0.97 0.98 1 rg 0.7 w ${n(p.x)} ${n(y(p.y + p.h))} ${n(p.l)} ${n(p.h)} re B [] 0 d`,
        );
      } else {
        const x = p.aDroite ? p.x - largeurTexte(p.texte, p.taille, p.gras) : p.x;
        ops.push(
          `BT /${p.gras ? 'F2' : 'F1'} ${n(p.taille)} Tf ${p.teinte === 'fort' ? '0.1 0.12 0.16' : '0.35 0.38 0.44'} rg ` +
            `${n(x)} ${n(y(p.y))} Td ${chainePdf(p.texte)} Tj ET`,
        );
      }
    }
    pages.push({ largeur: plan.largeur * echelle, hauteur: H * echelle, flux: ops.join('\n') });
  }
  return documentPdf(pages, { titre: entete.titre, creeLe });
}

// ---------------------------------------------------------------------------
// SVG — pixellisé en PNG par le navigateur
// ---------------------------------------------------------------------------

function xml(texte: string): string {
  return texte
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function rendreSvg(plan: Plan, entete: Entete): Buffer {
  const elements: string[] = [];
  for (const p of primitivesDeLaPage(plan, 0, entete)) {
    if (p.nature === 'trait') {
      elements.push(
        `<polyline points="${p.points.map(([x, y]) => `${n(x)},${n(y)}`).join(' ')}" fill="none" stroke="#9ea8b8" stroke-width="0.6"/>`,
      );
    } else if (p.nature === 'boite') {
      elements.push(
        `<rect x="${n(p.x)}" y="${n(p.y)}" width="${n(p.l)}" height="${n(p.h)}" fill="#f7faff" ` +
          (p.boucle ? 'stroke="#cc2626" stroke-dasharray="3 2"' : 'stroke="#8c99ad"') +
          ' stroke-width="0.7"/>',
      );
    } else {
      elements.push(
        `<text x="${n(p.x)}" y="${n(p.y)}" font-size="${n(p.taille)}"` +
          (p.gras ? ' font-weight="700"' : '') +
          (p.aDroite ? ' text-anchor="end"' : '') +
          ` fill="${p.teinte === 'fort' ? '#1a1f29' : '#596170'}">${xml(p.texte)}</text>`,
      );
    }
  }
  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(plan.largeur)}" height="${n(plan.hauteur)}" ` +
    `viewBox="0 0 ${n(plan.largeur)} ${n(plan.hauteur)}" font-family="Helvetica, Arial, sans-serif">` +
    `<title>${xml(entete.titre)}</title>` +
    // Fond plein : un PNG transparent s'imprime sur le gris de la diapositive.
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    elements.join('') +
    `</svg>\n`;
  return Buffer.from(svg, 'utf8');
}

// ---------------------------------------------------------------------------
// Métrique du texte
// ---------------------------------------------------------------------------

/**
 * Chasses d'Helvetica (millièmes d'em) pour l'ASCII imprimable, 32 à 126.
 * Le gras est approché par un facteur : il suffit à tronquer sans déborder.
 */
const CHASSES = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
] as const;
const CHASSES_SPECIALES: Readonly<Record<string, number>> = {
  '…': 1000,
  '—': 1000,
  '–': 556,
  '’': 222,
  '‘': 222,
  œ: 944,
  Œ: 1000,
  '·': 278,
  æ: 889,
  Æ: 1000,
};

function chasse(caractere: string): number {
  if (CHASSES_SPECIALES[caractere] !== undefined) return CHASSES_SPECIALES[caractere]!;
  // Une lettre accentuée a la chasse de sa lettre de base.
  const base = caractere.normalize('NFD').charCodeAt(0);
  return base >= 32 && base <= 126 ? CHASSES[base - 32]! : 556;
}

export function largeurTexte(texte: string, taille: number, gras: boolean): number {
  let total = 0;
  for (const caractere of texte) total += chasse(caractere);
  return (total / 1000) * taille * (gras ? 1.07 : 1);
}

/** Coupe et termine par « … » ce qui ne tient pas : un libellé qui déborde chevauche la boîte voisine. */
export function tronquer(texte: string, taille: number, gras: boolean, largeur: number): string {
  if (largeurTexte(texte, taille, gras) <= largeur) return texte;
  const caracteres = [...texte];
  while (caracteres.length > 0 && largeurTexte(`${caracteres.join('')}…`, taille, gras) > largeur) {
    caracteres.pop();
  }
  return `${caracteres.join('').trimEnd()}…`;
}

/**
 * Pixellisation de l'organigramme exporté (`HRP-128`, `CA-6`).
 *
 * Le serveur rend un SVG mesuré en **points** ; le navigateur le dessine
 * dans un canevas à 300 dpi — 300/72 pixels par point — puis inscrit la
 * résolution dans le PNG (`pHYs`). Sans cette inscription, un logiciel de
 * mise en page lit un PNG à 72 dpi et l'imprime quatre fois trop grand,
 * c'est-à-dire flou à la taille voulue.
 */

export const DPI_IMPRESSION = 300;
/** Côté maximal d'un canevas sur les navigateurs courants. */
const COTE_MAX = 16_384;
/** Surface maximale d'un canevas (Safari est le plus strict). */
const SURFACE_MAX = 16_777_216;

/**
 * La résolution retenue : 300 dpi, ou moins si l'image ne tiendrait pas dans
 * un canevas. Rendue pour que l'écran **dise** la réduction au lieu de la
 * taire — un PNG à 120 dpi n'est pas ce qu'on croit envoyer à l'imprimeur.
 */
export function resolutionPossible(largeurPt: number, hauteurPt: number): number {
  const parCote = (COTE_MAX * 72) / Math.max(largeurPt, hauteurPt);
  const parSurface = 72 * Math.sqrt(SURFACE_MAX / (largeurPt * hauteurPt));
  return Math.max(1, Math.floor(Math.min(DPI_IMPRESSION, parCote, parSurface)));
}

const TABLE_CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(octets: Uint8Array): number {
  let c = 0xffffffff;
  for (const octet of octets) c = TABLE_CRC[(c ^ octet) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Insère un bloc `pHYs` juste après l'en-tête `IHDR` (signature de 8 octets
 * et bloc de 25 : position 33). Un PNG qui en porte déjà un est rendu tel quel.
 */
export function avecResolution(png: Uint8Array, dpi: number): Uint8Array {
  const type = String.fromCharCode(...png.subarray(37, 41));
  if (type === 'pHYs') return png;

  const parMetre = Math.round(dpi / 0.0254);
  const bloc = new Uint8Array(21);
  const vue = new DataView(bloc.buffer);
  vue.setUint32(0, 9);
  bloc.set([0x70, 0x48, 0x59, 0x73], 4); // « pHYs »
  vue.setUint32(8, parMetre);
  vue.setUint32(12, parMetre);
  bloc[16] = 1; // unité : le mètre
  vue.setUint32(17, crc32(bloc.subarray(4, 17)));

  const sortie = new Uint8Array(png.length + bloc.length);
  sortie.set(png.subarray(0, 33), 0);
  sortie.set(bloc, 33);
  sortie.set(png.subarray(33), 33 + bloc.length);
  return sortie;
}

/** Dimensions en points lues sur la racine du SVG du serveur. */
export function dimensionsSvg(svg: string): { largeur: number; hauteur: number } {
  const racine = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  return {
    largeur: Number(racine.getAttribute('width')),
    hauteur: Number(racine.getAttribute('height')),
  };
}

export async function svgVersPng(svg: string): Promise<{ png: Blob; dpi: number }> {
  const { largeur, hauteur } = dimensionsSvg(svg);
  const dpi = resolutionPossible(largeur, hauteur);
  const echelle = dpi / 72;

  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    const canevas = document.createElement('canvas');
    canevas.width = Math.round(largeur * echelle);
    canevas.height = Math.round(hauteur * echelle);
    const contexte = canevas.getContext('2d');
    if (!contexte) throw new Error('canvas-2d-indisponible');
    contexte.drawImage(image, 0, 0, canevas.width, canevas.height);

    const brut = await new Promise<Blob>((resoudre, rejeter) =>
      canevas.toBlob(
        (blob) => (blob ? resoudre(blob) : rejeter(new Error('png-vide'))),
        'image/png',
      ),
    );
    const octets = avecResolution(new Uint8Array(await brut.arrayBuffer()), dpi);
    return { png: new Blob([octets as BlobPart], { type: 'image/png' }), dpi };
  } finally {
    URL.revokeObjectURL(url);
  }
}

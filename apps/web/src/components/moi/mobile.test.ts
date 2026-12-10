import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Mon espace sur un téléphone (HRP-074, `CA-3`, `NFR-UX-01`).
 *
 * **jsdom ne met rien en page** : il n'a ni largeur, ni hauteur calculée, ni
 * requête média. Un test qui prétendrait mesurer un défilement horizontal ou
 * une cible de 44 px y mesurerait zéro et passerait toujours — exactement le
 * genre de test qui donne confiance sans rien vérifier.
 *
 * Ce qui *peut* se vérifier sans navigateur, ce sont les **causes** : une
 * largeur fixe en dur, un `min-width` qui dépasse 360 px, un défilement
 * horizontal posé à la main. Elles sont rares, elles s'écrivent dans le JSX,
 * et c'est là qu'on les attrape. Le parcours sur un appareil réel reste dans
 * la Definition of Done — ce fichier ne le remplace pas, il empêche la
 * dérive entre deux passages.
 */

/** Largeur de référence : le plus étroit des téléphones courants. */
const LARGEUR_MINIMALE_PX = 360;

/** Hauteur minimale d'une cible tactile (`NFR-UX-01`). */
const CIBLE_TACTILE_PX = 44;

const RACINE = join(process.cwd(), 'src');

const ECRANS = [
  'components/moi/mon-espace.tsx',
  'components/moi/mes-informations.tsx',
  'components/moi/mon-equipe.tsx',
  'components/moi/mon-calendrier.tsx',
  'components/employes/documents.tsx',
];

const lire = (chemin: string): string => readFileSync(join(RACINE, chemin), 'utf8');

describe('Mon espace sur petit écran — CA-3', () => {
  it.each(ECRANS)('%s ne pose aucune largeur fixe', (ecran) => {
    const source = lire(ecran);

    // `w-[420px]`, `min-w-[640px]`, `width: 900` : une largeur en dur est la
    // cause numéro un d'un défilement horizontal, et elle ne se voit pas à
    // la relecture d'un fichier de deux cents lignes.
    const fautives = [...source.matchAll(/\b(?:min-)?w-\[(\d+)px\]/g)].filter(
      (trouve) => Number(trouve[1]) > LARGEUR_MINIMALE_PX,
    );

    expect(fautives.map((trouve) => trouve[0])).toEqual([]);
  });

  it.each(ECRANS)('%s ne pose pas de défilement horizontal à la main', (ecran) => {
    // Un `overflow-x-auto` déplace le problème dans un conteneur au lieu de
    // le résoudre : sur un téléphone, une grille qu'on fait défiler
    // latéralement ne se lit pas. La réponse est une **autre vue**, comme le
    // calendrier en a une (`CA-6` de `HRP-065`).
    expect(lire(ecran)).not.toMatch(/overflow-x-(auto|scroll)/);
  });

  it('chaque écran prévoit sa vue de petit écran ou s’empile', () => {
    for (const ecran of ECRANS) {
      const source = lire(ecran);
      const sEmpile = /\b(?:sm|md|lg|xl):/.test(source) || /flex-wrap|space-y-/.test(source);
      expect(sEmpile, `${ecran} ne déclare aucun comportement de petit écran`).toBe(true);
    }
  });
});

describe('Cibles tactiles — CA-3', () => {
  const css = readFileSync(join(RACINE, 'app/globals.css'), 'utf8');

  it('relève les éléments interactifs à 44 px sous un pointeur grossier', () => {
    // La règle vit dans la feuille globale et vise les éléments par leur
    // rôle : un bouton ajouté demain sans passer par `Button` est couvert
    // sans que personne y pense.
    expect(css).toMatch(/@media\s*\(pointer:\s*coarse\)/);
    expect(css).toMatch(new RegExp(`min-block-size:\\s*${String(CIBLE_TACTILE_PX)}px`));
  });

  it('ne relève pas un lien au fil du texte', () => {
    // Le relever ouvrirait des trous dans un paragraphe : une cible tactile
    // est un bouton, pas un mot souligné.
    expect(css).toMatch(/p a\[href\]/);
  });
});

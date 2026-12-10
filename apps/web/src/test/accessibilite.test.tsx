import { describe, expect, it } from 'vitest';
import { attendreAucuneViolation, violationsAccessibilite } from './accessibilite';

/**
 * Le filet se vérifie lui-même (HRP-074).
 *
 * Un contrôle d'accessibilité qui ne trouve jamais rien passe tous les
 * écrans, y compris ceux qui sont fautifs — c'est la même précaution que la
 * borne basse des tests de performance de `HRP-053` : un compteur qui ne
 * compte rien ne valide rien.
 */

function fragment(html: string): ParentNode {
  const racine = document.createElement('div');
  racine.innerHTML = html;
  return racine;
}

describe('violationsAccessibilite', () => {
  it.each([
    ['controle-sans-nom', '<input type="text" />'],
    ['action-sans-nom', '<button></button>'],
    ['image-sans-alternative', '<img src="x.png" />'],
    ['tabindex-positif', '<div tabindex="3">x</div>'],
    ['identifiant-en-double', '<p id="a">x</p><p id="a">y</p>'],
    ['saut-de-niveau-de-titre', '<h2>Titre</h2><h4>Sous-titre</h4>'],
  ])('attrape « %s »', (regle, html) => {
    expect(violationsAccessibilite(fragment(html)).map((v) => v.regle)).toContain(regle);
  });

  it.each([
    ['une étiquette liée', '<label for="a">Nom</label><input id="a" />'],
    ['un aria-label', '<button aria-label="Fermer"></button>'],
    ['une image décorative', '<img src="x.png" alt="" />'],
    ['un tabindex de retrait', '<div tabindex="-1">x</div>'],
    ['des titres qui s’enchaînent', '<h2>A</h2><h3>B</h3><h2>C</h2>'],
    ['un premier titre de niveau quelconque', '<h3>A</h3><h4>B</h4>'],
  ])('laisse passer %s', (_cas, html) => {
    expect(violationsAccessibilite(fragment(html))).toEqual([]);
  });

  it('nomme la règle **et** l’élément dans l’échec', () => {
    // Un message « violation détectée » ferait chercher laquelle sur un
    // écran de quarante éléments.
    expect(() => attendreAucuneViolation(fragment('<button></button>'), 'Écran témoin')).toThrow(
      /Écran témoin — 1 violation.*action-sans-nom.*button/s,
    );
  });

  it('ne lève rien sur un fragment conforme', () => {
    expect(() =>
      attendreAucuneViolation(fragment('<h2>A</h2><button>Valider</button>'), 'Écran témoin'),
    ).not.toThrow();
  });
});

/**
 * Le **branchement** se vérifie aussi (`HRP-101`, `CA-7`).
 *
 * Les tests ci-dessus prouvent que les règles attrapent un fragment fautif.
 * Ils ne prouvent pas que `render` les applique — et c'est ce branchement qui
 * porte `CA-7`, puisque c'est lui qui étend le contrôle à tous les écrans.
 * Sans ce test, retirer l'appel de `render` laisserait toute la suite verte.
 */
describe('CA-7 — le filet est branché sur le rendu de test', () => {
  it('fait échouer le rendu d’un composant fautif', async () => {
    const { render } = await import('./render');
    const Fautif = () => <button type="button" />;

    expect(() => render(<Fautif />)).toThrow(/action-sans-nom/);
  });

  it('laisse passer le rendu d’un composant conforme', async () => {
    const { render } = await import('./render');
    const Conforme = () => <button type="button">Valider</button>;

    expect(() => render(<Conforme />)).not.toThrow();
  });
});

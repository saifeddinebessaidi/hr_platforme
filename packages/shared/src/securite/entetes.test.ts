import { describe, expect, it } from 'vitest';
import { cspWeb, entetesWebHorsCsp } from './entetes';

const API = 'https://api.exemple.test';

function scriptSrc(politique: string): string {
  return politique.split('; ').find((d) => d.startsWith('script-src')) ?? '';
}

describe('cspWeb — nonce', () => {
  it('en production, autorise les scripts porteurs du nonce et jamais le script en ligne nu', () => {
    const src = scriptSrc(cspWeb({ origineApi: API, developpement: false, nonce: 'abc123' }));
    expect(src).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(src).not.toContain('unsafe-inline');
    expect(src).not.toContain('unsafe-eval');
  });

  it('sans nonce, reste à self', () => {
    expect(scriptSrc(cspWeb({ origineApi: API, developpement: false }))).toBe("script-src 'self'");
  });

  it("en développement, n'appose pas le nonce, qui ferait ignorer 'unsafe-inline'", () => {
    const src = scriptSrc(cspWeb({ origineApi: API, developpement: true, nonce: 'abc123' }));
    expect(src).not.toContain('nonce-');
  });

  it('le jeu statique ne porte aucune politique de contenu, qui se cumulerait avec celle du proxy', () => {
    expect(entetesWebHorsCsp()).not.toHaveProperty('Content-Security-Policy');
    expect(entetesWebHorsCsp()).toHaveProperty('Strict-Transport-Security');
  });
});

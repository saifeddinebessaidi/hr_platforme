import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

/**
 * Aiguillage public / authentifié (HRP-013).
 *
 * Rappel de ce qui n'est **pas** testé ici, faute d'exister : ce filtre ne
 * valide aucune session. Seule l'API le fait, en base, à chaque appel. Les cas
 * ci-dessous décrivent du confort de navigation, pas une frontière de sécurité.
 */
function requete(chemin: string, options: { avecCookie?: boolean } = {}): NextRequest {
  const request = new NextRequest(`http://localhost:3000${chemin}`);
  if (options.avecCookie) request.cookies.set('hrp_session', 'jeton');
  return request;
}

describe('proxy', () => {
  it('renvoie vers la connexion sans cookie de session', () => {
    const reponse = proxy(requete('/moi'));
    const destination = new URL(reponse.headers.get('location') ?? '');

    expect(reponse.status).toBe(307);
    expect(destination.pathname).toBe('/connexion');
    expect(destination.searchParams.get('suite')).toBe('/moi');
  });

  it('laisse passer l’écran de connexion sans cookie', () => {
    expect(proxy(requete('/connexion')).headers.get('location')).toBeNull();
  });

  it('laisse passer la récupération de mot de passe sans cookie', () => {
    expect(proxy(requete('/mot-de-passe-oublie')).headers.get('location')).toBeNull();
  });

  it('écarte de la connexion quelqu’un qui a déjà une session', () => {
    const reponse = proxy(requete('/connexion', { avecCookie: true }));
    const destination = new URL(reponse.headers.get('location') ?? '');
    expect(destination.pathname).toBe('/');
  });

  it('laisse passer un écran authentifié avec cookie', () => {
    expect(proxy(requete('/moi', { avecCookie: true })).headers.get('location')).toBeNull();
  });

  /** CA-4 : sans cet en-tête, le retour arrière réaffiche la page après déconnexion. */
  it('interdit la mise en cache des écrans authentifiés', () => {
    const reponse = proxy(requete('/moi', { avecCookie: true }));
    expect(reponse.headers.get('cache-control')).toContain('no-store');
  });

  it('n’impose pas « no-store » aux écrans publics', () => {
    const reponse = proxy(requete('/connexion'));
    expect(reponse.headers.get('cache-control')).toBeNull();
  });
});

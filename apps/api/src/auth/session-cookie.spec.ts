import { parseCookies } from './session-cookie';

/**
 * Analyse de l'en-tête `Cookie` (HRP-013).
 *
 * Ce code s'exécute sur un chemin **non authentifié** : il doit encaisser
 * n'importe quelle entrée sans lever, sous peine d'offrir un déni de service
 * à une simple requête mal formée.
 */
describe('parseCookies', () => {
  it('lit une paire simple', () => {
    expect(parseCookies('hrp_session=abc')).toEqual({ hrp_session: 'abc' });
  });

  it('lit plusieurs paires et ignore les espaces', () => {
    expect(parseCookies('a=1; hrp_session=abc ;  b=2')).toEqual({
      a: '1',
      hrp_session: 'abc',
      b: '2',
    });
  });

  it('renvoie un objet vide sans en-tête', () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('')).toEqual({});
  });

  it('décode la valeur', () => {
    expect(parseCookies('x=a%20b')).toEqual({ x: 'a b' });
  });

  it('garde la forme brute d’une valeur mal encodée plutôt que d’échouer', () => {
    expect(parseCookies('x=%E0%A4%A')).toEqual({ x: '%E0%A4%A' });
  });

  it('ignore une paire sans nom ou sans séparateur', () => {
    expect(parseCookies('=valeur; sansegal; y=2')).toEqual({ y: '2' });
  });

  /**
   * Premier arrivé, premier servi : un cookie injecté sur un domaine plus
   * large ne doit pas écraser celui posé par l'application. L'alternative —
   * le dernier l'emporte — offrirait une fixation de session.
   */
  it('retient la première occurrence d’un nom répété', () => {
    expect(parseCookies('hrp_session=legitime; hrp_session=injecte')).toEqual({
      hrp_session: 'legitime',
    });
  });

  /**
   * Un cookie nommé `__proto__` écrirait, sur un objet littéral, le prototype
   * de l'objet et non une clé. L'analyseur travaille donc sans prototype.
   */
  it('ne se laisse pas polluer par un cookie « __proto__ »', () => {
    const cookies = parseCookies('__proto__=pollue; hrp_session=abc');
    expect(Object.getPrototypeOf(cookies)).toBeNull();
    expect(cookies['hrp_session']).toBe('abc');
    expect(({} as Record<string, unknown>)['pollue']).toBeUndefined();
  });
});

import { ERROR_CODES } from '@hrp/shared';
import {
  LoginRateLimitService,
  RATE_LIMIT_PER_ACCOUNT,
  RATE_LIMIT_PER_IP,
  RATE_LIMIT_WINDOW_MS,
} from './login-rate-limit.service';

/**
 * Limitation de débit de la connexion (HRP-013).
 *
 * Deux compteurs indépendants : par adresse IP et par compte visé. Les tests
 * vérifient qu'aucun des deux ne couvre l'angle mort de l'autre.
 */
describe('LoginRateLimitService', () => {
  let service: LoginRateLimitService;

  beforeEach(() => {
    service = new LoginRateLimitService();
  });

  const cle = (reste: { ip?: string; email?: string; tenantSlug?: string | null } = {}) => ({
    ip: '10.0.0.1',
    tenantSlug: 'medina-textile',
    email: 'alice@exemple.tn',
    ...reste,
  });

  it('laisse passer les premières tentatives', () => {
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) {
      expect(() => service.check(cle())).not.toThrow();
    }
  });

  it('refuse au-delà du quota par compte', () => {
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) service.check(cle());
    expect(() => service.check(cle())).toThrow(
      expect.objectContaining({ code: ERROR_CODES.RATE_LIMITED }),
    );
  });

  /**
   * L'angle mort du compteur par compte : un essai unique sur un grand nombre
   * d'adresses, depuis un même poste, ne dépasse aucun quota par compte.
   */
  it('refuse au-delà du quota par adresse IP, même en changeant de compte', () => {
    for (let n = 0; n < RATE_LIMIT_PER_IP; n += 1) {
      service.check(cle({ email: `victime${n}@exemple.tn` }));
    }
    expect(() => service.check(cle({ email: 'victime-de-trop@exemple.tn' }))).toThrow(
      expect.objectContaining({ code: ERROR_CODES.RATE_LIMITED }),
    );
  });

  /**
   * L'angle mort du compteur par IP : l'acharnement sur un compte depuis un
   * réseau d'adresses.
   */
  it('refuse l’acharnement sur un compte depuis des adresses IP différentes', () => {
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) {
      service.check(cle({ ip: `10.0.0.${n + 1}` }));
    }
    expect(() => service.check(cle({ ip: '10.0.0.99' }))).toThrow(
      expect.objectContaining({ code: ERROR_CODES.RATE_LIMITED }),
    );
  });

  it('distingue deux entreprises portant la même adresse', () => {
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) {
      service.check(cle({ tenantSlug: 'medina-textile', ip: `10.0.1.${n}` }));
    }
    expect(() =>
      service.check(cle({ tenantSlug: 'atlas-logistique', ip: '10.0.2.1' })),
    ).not.toThrow();
  });

  it('rouvre le quota après la fenêtre', () => {
    const debut = Date.now();
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) service.check(cle(), debut);
    expect(() => service.check(cle(), debut)).toThrow();

    expect(() => service.check(cle(), debut + RATE_LIMIT_WINDOW_MS + 1)).not.toThrow();
  });

  /**
   * Sans remise à zéro, un utilisateur qui se trompe quatre fois puis réussit
   * resterait à une tentative du blocage pendant un quart d'heure.
   */
  it('remet les compteurs à zéro après une connexion réussie', () => {
    for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) service.check(cle());
    service.reset(cle());
    expect(() => service.check(cle())).not.toThrow();
  });
});

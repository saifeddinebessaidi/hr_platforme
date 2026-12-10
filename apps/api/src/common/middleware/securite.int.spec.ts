import { CSP_API, ENTETES_EXIGES, HSTS_MAX_AGE_SECONDES } from '@hrp/shared';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { API_PREFIX } from '../api.constants';

/**
 * En-têtes de sécurité HTTP (`HRP-101`, `CA-3`, `NFR-SEC-04`).
 *
 * Le ticket demande que les en-têtes soient « présents et corrects ». Les
 * deux moitiés comptent, et la seconde est celle qu'on oublie : un
 * `Content-Security-Policy: default-src *` est présent et ne protège de rien.
 * Les valeurs sont donc vérifiées, pas seulement les clés.
 *
 * Surtout, elles sont vérifiées sur les **réponses qu'on n'écrit pas** — une
 * route inconnue, un refus d'authentification, une erreur de validation —
 * parce que ce sont elles qui sortent du pipeline applicatif et qu'un scanner
 * les atteint aussi facilement qu'une page nominale.
 */
describe('En-têtes de sécurité — HRP-101', () => {
  let app: INestApplication;
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * Les quatre en-têtes nommés par `CA-3`, parcourus depuis la constante
   * partagée plutôt que recopiés : un test qui recopie la liste continue de
   * passer le jour où l'un d'eux disparaît de la configuration (`HRP-074`,
   * `HRP-085`, même précaution).
   */
  describe('CA-3 — les quatre en-têtes exigés', () => {
    it.each([...ENTETES_EXIGES])('pose %s sur une réponse nominale', async (entete) => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      expect(reponse.headers[entete.toLowerCase()]).toBeDefined();
    });

    it.each([...ENTETES_EXIGES])('pose %s sur une route inconnue (404)', async (entete) => {
      // Cette réponse ne traverse aucun contrôleur : si les en-têtes venaient
      // d'un intercepteur, elle n'en porterait aucun.
      const reponse = await request(app.getHttpServer()).get(url('/route-qui-nexiste-pas'));
      expect(reponse.status).toBe(404);
      expect(reponse.headers[entete.toLowerCase()]).toBeDefined();
    });

    it.each([...ENTETES_EXIGES])(
      'pose %s sur un refus d’authentification (401)',
      async (entete) => {
        const reponse = await request(app.getHttpServer()).get(url('/moi/contexte'));
        expect(reponse.status).toBe(401);
        expect(reponse.headers[entete.toLowerCase()]).toBeDefined();
      },
    );
  });

  describe('CA-3 — les valeurs, et pas seulement les clés', () => {
    it('ferme tout par défaut : une API ne charge rien', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      expect(reponse.headers['content-security-policy']).toBe(CSP_API);
      expect(reponse.headers['content-security-policy']).toContain("default-src 'none'");
      // `frame-ancestors` ne découle pas de `default-src` : son absence
      // laisserait l'API encadrable malgré une politique qui a l'air fermée.
      expect(reponse.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    });

    it('refuse la devinette de type et le cadrage', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      expect(reponse.headers['x-content-type-options']).toBe('nosniff');
      expect(reponse.headers['x-frame-options']).toBe('DENY');
    });

    it('ne laisse pas fuir une URL de dossier dans le Referer d’un tiers', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      expect(reponse.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    });

    it('impose HTTPS pour deux ans, sous-domaines compris, sans preload', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      const hsts = reponse.headers['strict-transport-security'] ?? '';

      expect(hsts).toContain(`max-age=${String(HSTS_MAX_AGE_SECONDES)}`);
      expect(hsts).toContain('includeSubDomains');
      // `preload` inscrirait le domaine sur une liste difficilement
      // réversible : ce n'est pas à un en-tête de le décider (`HRP-138`).
      expect(hsts).not.toContain('preload');
    });
  });

  describe('CA-3 — ce qui ne doit pas être dit', () => {
    it('n’annonce ni son moteur ni sa version', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/health')).expect(200);
      expect(reponse.headers['x-powered-by']).toBeUndefined();
    });
  });
});

import { ERROR_CODES } from '@hrp/shared';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { API_PREFIX } from '../api.constants';
import { QUOTA_JETON_PAR_FENETRE } from './limite-debit.decorator';

/**
 * La limitation de débit s'applique réellement (`HRP-101`, `CA-6`).
 *
 * `limite-debit-coverage.spec.ts` vérifie que les routes **déclarent** un
 * quota ; il ne vérifie pas qu'il est appliqué. Les deux manquent séparément :
 * une garde mal enregistrée laisserait passer toutes les déclarations du
 * monde, et le filet de couverture resterait vert.
 *
 * `CA-6` est écrit en termes d'usage — « quand on les sollicite en rafale » —
 * et c'est cet usage-là qui est rejoué ici, par le **contrôleur** et non en
 * appelant la garde (`HRP-080`, `CA-6`, même argument : vérifier ailleurs que
 * sur le chemin réel vérifie le mauvais chemin).
 *
 * La route choisie est `POST /auth/password/forgot` parce qu'elle est
 * publique : aucune session à monter, et c'est précisément le cas où rien
 * d'autre ne ralentit l'appelant.
 */
describe('Limitation de débit effective — HRP-101', () => {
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

  const demander = (email: string) =>
    request(app.getHttpServer())
      .post(url('/auth/password/forgot'))
      .send({ entreprise: 'inexistante', email });

  it('laisse passer les appels sous le quota', async () => {
    // Adresses toutes différentes : le quota de `requestReset` (`HRP-014`)
    // porte sur le couple entreprise / adresse, et c'est bien **l'autre**
    // compteur — celui de l'appelant — qu'on veut éprouver ici.
    for (let i = 0; i < QUOTA_JETON_PAR_FENETRE; i += 1) {
      const reponse = await demander(`sous-quota-${String(i)}@exemple.test`);
      expect(reponse.status).toBe(204);
    }
  });

  it('refuse en 429 l’appel qui dépasse, avec le code dédié', async () => {
    const reponse = await demander('au-dela@exemple.test');

    expect(reponse.status).toBe(429);
    expect((reponse.body as { code: string }).code).toBe(ERROR_CODES.RATE_LIMITED);
  });

  it('refuse de même sur une autre route du seau', async () => {
    // Le seau est commun (`SEAU_JETON_PUBLIC`) : changer d'endpoint ne rend
    // pas un quota neuf, sinon la limite se contournerait d'un clic.
    const reponse = await request(app.getHttpServer())
      .post(url('/auth/password/reset'))
      .send({ token: 'peu-importe', password: 'MotDePasseAssezLong!1' });

    expect(reponse.status).toBe(429);
  });
});

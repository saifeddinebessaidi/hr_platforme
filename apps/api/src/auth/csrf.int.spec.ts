import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { API_PREFIX } from '../common/api.constants';
import { inventaireDesRoutes, type RouteDeclaree } from '../../test/route-inventory';
import { SESSION_COOKIE } from './session.service';

/**
 * Falsification de requête entre sites (`HRP-101`, `CA-4`, `NFR-SEC-04`).
 *
 * **Il n'y a pas de jeton anti-CSRF dans ce produit, et c'est une décision.**
 * La protection est *structurelle*, posée par trois propriétés qui tiennent
 * ensemble :
 *
 *  1. le cookie de session est `SameSite=Lax` — un navigateur ne le joint pas
 *     à une requête de mutation partie d'un autre site ;
 *  2. toute mutation passe par `POST`, `PATCH`, `PUT` ou `DELETE` — jamais par
 *     une navigation `GET`, que `Lax` laisserait justement passer ;
 *  3. sans cookie, la garde d'autorisation répond **401** avant d'exécuter
 *     quoi que ce soit (`HRP-017`), ce qui est exactement ce que voit une
 *     requête falsifiée.
 *
 * Un jeton synchronisé aurait ajouté un état partagé à maintenir, un second
 * chemin d'échec et un endpoint de plus, pour fermer une porte que `Lax` ferme
 * déjà. Mais une protection structurelle a un défaut : **elle se perd sans
 * bruit**. Un `sameSite: 'none'` posé pour faire marcher une intégration, ou
 * un endpoint de mutation exposé en `GET`, la retirent sans qu'aucun test ne
 * tombe — sauf ceux-ci, qui sont écrits pour ça.
 */
describe('Protection contre la falsification de requête — HRP-101', () => {
  let app: INestApplication;
  let routes: RouteDeclaree[];
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();
    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));
  });

  afterAll(async () => {
    await app.close();
  });

  describe('CA-4 — le cookie ne part pas d’un autre site', () => {
    it('déclare SameSite=Lax et HttpOnly sur la session', () => {
      // La valeur est lue sur la constante que pose réellement l'endpoint de
      // connexion, et non recopiée : c'est elle qui décide.
      expect(SESSION_COOKIE.sameSite).toBe('lax');
      expect(SESSION_COOKIE.httpOnly).toBe(true);
    });

    it('pose ces attributs sur le cookie réellement émis', async () => {
      // Une connexion en échec ne pose pas de cookie ; on vérifie donc la
      // forme sur l'effacement, qui emprunte les **mêmes** attributs — c'est
      // précisément ce qu'impose `clearSessionCookie`.
      const reponse = await request(app.getHttpServer()).post(url('/auth/logout'));
      const poses = reponse.headers['set-cookie'] ?? [];
      const session = [...poses].find((valeur) => valeur.startsWith(`${SESSION_COOKIE.name}=`));

      expect(session).toBeDefined();
      expect(session).toContain('HttpOnly');
      expect(session).toMatch(/SameSite=Lax/i);
    });
  });

  /**
   * `SameSite=Lax` **laisse passer** le cookie sur une navigation de premier
   * niveau en `GET`. Un endpoint qui changerait l'état sur `GET` serait donc
   * falsifiable par une simple balise `<img>`, quelle que soit la qualité du
   * reste. C'est la seule façon de perdre la protection sans toucher au
   * cookie, et c'est pourquoi l'invariant est vérifié sur **toutes** les
   * routes plutôt que sur celles auxquelles on a pensé.
   */
  describe('CA-4 — aucune mutation sur GET', () => {
    /**
     * Les verbes qui décrivent une écriture, déclarés.
     *
     * Une **liste** et non une négation (`HRP-080`, `HRP-088`) : « tout ce qui
     * n'est pas `lire` » aurait signalé fautif chaque nom de lecture qu'on
     * inventera ensuite, et le test aurait fini désactivé.
     */
    const VERBES_DECRITURE = [
      'creer',
      'modifier',
      'supprimer',
      'enregistrer',
      'valider',
      'refuser',
      'annuler',
      'archiver',
      'publier',
      'soumettre',
      'finaliser',
      'rouvrir',
      'renvoyer',
      'reaffecter',
      'anonymiser',
      'inviter',
      'reinitialiser',
      'desactiver',
      'cocher',
      'relancer',
      'lancer',
      'cloturer',
      'appliquer',
      'regler',
      'dupliquer',
      'importer',
      'deposer',
    ] as const;

    /**
     * Dispenses **nommées avec leur raison** (`HRP-099`, `HRP-101`) : un nom
     * proche mais non listé échoue toujours.
     */
    const DISPENSES: Readonly<Record<string, string>> = {
      // `HRP-133` — le retour SAML arrive en `POST` inter-sites, qui ne porte
      // pas un cookie `Lax` ; il valide puis redirige vers ce `GET`, qui le
      // porte. La tentative qu'il consomme est liée au navigateur et à usage
      // unique : un tiers ne peut pas la forger. C'est la forme de tout
      // retour de fédération, et `retourOidc` a la même.
      'SsoController.finaliserSaml': 'retour de fédération, tentative liée au navigateur',
    };

    it('trouve bien des routes GET', () => {
      // Garde-fou du garde-fou (`HRP-074`, `HRP-085`) : un filet qui n'inspecte
      // rien passe au vert sur n'importe quelle application.
      expect(routes.filter((route) => route.methode === 'get').length).toBeGreaterThan(30);
    });

    it('ne nomme aucun handler GET par un verbe d’écriture', () => {
      const fautives = routes
        .filter((route) => route.methode === 'get')
        .filter((route) =>
          VERBES_DECRITURE.some((verbe) => route.handler.toLowerCase().startsWith(verbe)),
        )
        .filter((route) => DISPENSES[route.nom] === undefined)
        .map((route) => `${route.nom} (GET ${route.chemin})`);

      expect(fautives).toEqual([]);
    });

    it('ne garde aucune dispense périmée', () => {
      // Une dispense qui ne vise plus aucune route GET ouvrirait la porte au
      // prochain handler qui prendrait ce nom.
      const getNoms = new Set(
        routes.filter((route) => route.methode === 'get').map((route) => route.nom),
      );
      expect(Object.keys(DISPENSES).filter((nom) => !getNoms.has(nom))).toEqual([]);
    });

    it('se vérifie lui-même : un nom fautif serait attrapé', () => {
      // Sans cette ligne, une faute dans la comparaison rendrait le test
      // ci-dessus vert pour toujours.
      const fictive = { methode: 'get', handler: 'supprimerTout' };
      expect(
        VERBES_DECRITURE.some((verbe) => fictive.handler.toLowerCase().startsWith(verbe)),
      ).toBe(true);
    });
  });

  describe('CA-4 — sans cookie, rien ne s’exécute', () => {
    it('refuse en 401 une mutation présentée sans session', async () => {
      // C'est exactement ce que voit une requête falsifiée : le navigateur
      // n'a pas joint le cookie, la garde refuse avant le contrôleur.
      const reponse = await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .send({ typeId: 'peu-importe', debut: '2026-01-05', fin: '2026-01-06' });

      expect(reponse.status).toBe(401);
    });

    it('refuse de même une requête portant une origine étrangère', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Origin', 'https://site-malveillant.example')
        .send({});

      expect(reponse.status).toBe(401);
    });
  });
});

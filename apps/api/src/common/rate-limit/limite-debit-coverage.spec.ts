import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../app.module';
import { inventaireDesRoutes, type RouteDeclaree } from '../../../test/route-inventory';
import {
  FENETRE_EXPORT_MS,
  QUOTA_EXPORT_PAR_HEURE,
  SEAU_EXPORT,
  SEAU_JETON_PUBLIC,
} from './limite-debit.decorator';

/**
 * Couverture de la limitation de débit des exports (`HRP-101`, `CA-6`).
 *
 * `CA-6` nomme deux populations d'endpoints : l'authentification, servie
 * depuis `HRP-013` et `HRP-014`, et les **exports**. Pour ceux-ci, le risque
 * n'est pas qu'on devine un secret — l'appelant est habilité — mais qu'on
 * sorte l'entreprise entière en boucle (`HRP-042`).
 *
 * Ce test est au quota ce que `permission-coverage.spec.ts` est au refus par
 * défaut : **le filet qui le rend vivable**. Sans lui, un export ajouté dans
 * six mois serait sans quota, et rien ne le dirait — un manque ne produit
 * aucune erreur, il produit un endpoint plus rapide.
 *
 * La détection se fait sur le **chemin déclaré** et non sur une liste de noms
 * tenue à la main : une liste n'attrape que ce qu'on y inscrit, et ce qu'on
 * oublie d'y inscrire est précisément ce qu'on a oublié de protéger
 * (`HRP-022`, `HRP-068`, même argument).
 */
describe('Couverture de la limitation de débit — HRP-101', () => {
  let routes: RouteDeclaree[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));
  });

  /** Un segment `export` dans le chemin : c'est ce que le produit appelle un export. */
  const estUnExport = (route: RouteDeclaree): boolean =>
    route.chemin.split('/').some((segment) => segment === 'export');

  it('trouve bien des routes d’export', () => {
    // Garde-fou du garde-fou : un filet qui n'attrape rien passe au vert sur
    // une application entièrement dépourvue de quota (`HRP-074`, `HRP-085`).
    const exports = routes.filter(estUnExport);
    expect(exports.length).toBeGreaterThanOrEqual(3);
    expect(exports.map((route) => route.nom)).toContain('AnnuaireController.exporter');
  });

  it('déclare une limitation de débit sur chaque route d’export', () => {
    const sansQuota = routes
      .filter(estUnExport)
      .filter((route) => route.limiteDebit === undefined)
      .map((route) => `${route.nom} (${route.methode.toUpperCase()} ${route.chemin})`);

    expect(sansQuota).toEqual([]);
  });

  /**
   * Toutes dans le **même seau**, et c'est le point : trois quotas séparés de
   * trente appels en feraient quatre-vingt-dix, et l'annuaire puis les
   * rapports puis les dossiers sortent les mêmes personnes.
   */
  it('compte tous les exports ensemble, pas un quota par endpoint', () => {
    const seaux = [
      ...new Set(
        routes
          .filter(estUnExport)
          .map((route) => route.limiteDebit?.nom)
          .filter((nom): nom is string => nom !== undefined),
      ),
    ];

    expect(seaux).toEqual([SEAU_EXPORT]);
  });

  it('applique le quota déclaré une seule fois dans le produit', () => {
    for (const route of routes.filter(estUnExport)) {
      expect(route.limiteDebit?.quota).toBe(QUOTA_EXPORT_PAR_HEURE);
      expect(route.limiteDebit?.fenetreMs).toBe(FENETRE_EXPORT_MS);
    }
  });
  /**
   * L'autre population de `CA-6` : les endpoints **publics**
   * d'authentification.
   *
   * Ils acceptent un secret — mot de passe, jeton de lien — sans qu'aucune
   * session n'ait encore été ouverte, donc sans qu'aucune garde ne les
   * ralentisse. Le filet est le même que pour les exports et pour la même
   * raison : celui qu'on ajoutera dans six mois n'est pas celui auquel on
   * pense aujourd'hui.
   */
  describe('CA-6 — les endpoints publics d’authentification', () => {
    const estAuthPublic = (route: RouteDeclaree): boolean =>
      route.public && route.methode === 'post' && route.chemin.startsWith('/auth/');

    /**
     * Les dispensés, **nommés avec leur raison** et non devinés par un
     * motif (`HRP-080`, `HRP-098`) : un motif aurait dispensé d'office tout
     * endpoint ajouté demain qui lui ressemblerait.
     */
    const DISPENSES: Record<string, string> = {
      // Deux compteurs indépendants — par adresse et par couple entreprise /
      // compte — plus un verrouillage de compte, et le compteur est soldé à la
      // délivrance d'une session : un seau commun serait plus pauvre.
      'AuthController.login': 'HRP-013 — LoginRateLimitService',
      // Ne présente aucun secret et ne ferme que la session de son appelant :
      // la limiter ne protégerait personne et empêcherait de se déconnecter.
      'AuthController.logout': 'ne porte aucun secret',
      // Borné deux fois et plus finement qu'un seau ne saurait le faire : un
      // compteur d'essais **porté par l'épreuve** (`MFA_CHALLENGE_MAX_ATTEMPTS`)
      // et le verrouillage de compte (`HRP-015`). L'épreuve n'existe d'ailleurs
      // qu'après un mot de passe reconnu, lui-même limité.
      'MfaController.challenge': 'HRP-015 — essais par épreuve + verrouillage',
      // Rien ne s'y devine : l'assertion est signée et liée à une tentative à
      // usage unique ; et un seau par adresse fermerait la porte à tout un
      // bureau derrière une même sortie réseau (HRP-133).
      'SsoController.acsSaml': 'HRP-133 — assertion signée, tentative à usage unique',
    };

    it('trouve bien des endpoints publics d’authentification', () => {
      // Garde-fou du garde-fou (`HRP-074`, `HRP-085`).
      expect(routes.filter(estAuthPublic).length).toBeGreaterThanOrEqual(4);
    });

    it('déclare une limitation de débit sur chacun, sauf dispense nommée', () => {
      const sansQuota = routes
        .filter(estAuthPublic)
        .filter((route) => route.limiteDebit === undefined)
        .filter((route) => DISPENSES[route.nom] === undefined)
        .map((route) => `${route.nom} (POST ${route.chemin})`);

      expect(sansQuota).toEqual([]);
    });

    it('les compte ensemble : changer d’endpoint ne rend pas un quota neuf', () => {
      const seaux = [
        ...new Set(
          routes
            .filter(estAuthPublic)
            .map((route) => route.limiteDebit?.nom)
            .filter((nom): nom is string => nom !== undefined),
        ),
      ];

      expect(seaux).toEqual([SEAU_JETON_PUBLIC]);
    });

    it('ne dispense que des routes qui existent', () => {
      // Une dispense qui ne vise plus rien est une dispense qu'on relira comme
      // si elle protégeait encore quelque chose.
      const noms = new Set(routes.map((route) => route.nom));
      expect(Object.keys(DISPENSES).filter((nom) => !noms.has(nom))).toEqual([]);
    });
  });
});

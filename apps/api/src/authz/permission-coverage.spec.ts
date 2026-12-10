import {
  DOMAINES_FICHIER,
  PERMISSION_LECTURE_PAR_DOMAINE,
  PERMISSION_SUPPRESSION_PAR_DOMAINE,
} from '@hrp/shared';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module';
import {
  inventaireDesRoutes,
  routesSansControle,
  nombreDeMarqueurs,
  type RouteDeclaree,
} from '../../test/route-inventory';

/**
 * Couverture d'autorisation de **toutes** les routes (HRP-017, CA-5).
 *
 * Ce test est le filet qui rend le refus par défaut vivable. Sans lui, un
 * endpoint ajouté sans décorateur passerait la relecture, puis répondrait 403
 * à tout le monde — une panne que l'on découvre en recette, pas en écrivant
 * le code.
 *
 * Il n'ouvre aucune connexion : `compile()` instancie le graphe de modules
 * sans appeler `onModuleInit`. Il tourne donc avec les tests unitaires, à
 * chaque `pnpm verify`.
 *
 * L'énumération elle-même vit dans `test/route-inventory.ts` et sert aussi à
 * la suite de sécurité de `HRP-032` : une seule lecture des métadonnées, donc
 * une seule chose à ne pas se tromper.
 */
describe('Couverture d’autorisation des endpoints', () => {
  let routes: RouteDeclaree[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));
  });

  it('trouve bien les routes de l’application', () => {
    // Garde-fou du garde-fou : un test de couverture qui ne couvre rien
    // passerait au vert sans rien vérifier.
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.map((route) => route.nom)).toContain('AuthController.login');
  });

  /**
   * Le cœur de `CA-5`. Trois marqueurs possibles, **exactement un** par
   * route : zéro est un oubli, deux est une ambiguïté — et une règle
   * d'autorisation ambiguë finit toujours par être tranchée du mauvais côté.
   */
  it('déclare exactement un marqueur d’accès par route', () => {
    const fautives = routesSansControle(routes).map(
      (route) => `${route.nom} (${nombreDeMarqueurs(route)} marqueur(s))`,
    );

    expect(fautives).toEqual([]);
  });

  it('ne déclare que des permissions du catalogue', () => {
    const inconnues = routes
      .filter((route) => route.permissionInconnue !== undefined)
      .map((route) => `${route.nom} → ${route.permissionInconnue}`);

    expect(inconnues).toEqual([]);
  });

  /**
   * Les endpoints publics sont la seule porte de sortie du refus par défaut :
   * la liste est donc **figée ici**. En ouvrir un de plus demande de modifier
   * ce test, c'est-à-dire de l'écrire noir sur blanc.
   */
  it('maintient la liste des endpoints publics sous contrôle', () => {
    const publics = routes
      .filter((route) => route.public)
      .map((route) => route.nom)
      .sort();

    expect(publics).toEqual(
      [
        // Sonde de disponibilité, sans aucune donnée métier.
        'HealthController.check',
        // Connexion et récupération de mot de passe : par définition, aucune
        // session n'existe encore (HRP-013, HRP-014).
        'AuthController.forgotPassword',
        'AuthController.login',
        // Déconnexion : idempotente, et elle doit effacer le cookie même quand
        // la session est déjà périmée.
        'AuthController.logout',
        'AuthController.resetPassword',
        // Acceptation d'une invitation : l'invité n'a pas encore de compte
        // utilisable, et c'est le jeton du lien qui tient lieu d'autorité
        // (HRP-023, CA-2).
        'AuthController.accepterInvitation',
        // Second facteur : il se place entre un mot de passe reconnu et la
        // session (HRP-015, CA-3).
        'MfaController.challenge',
        // Authentification unique (HRP-133) : le départ vers le fournisseur et
        // les trois retours — aucune session n'existe encore, c'est la
        // tentative à usage unique, liée au navigateur, qui tient lieu
        // d'autorité.
        'SsoController.demarrer',
        'SsoController.retourOidc',
        'SsoController.acsSaml',
        'SsoController.finaliserSaml',
      ].sort(),
    );
  });

  /**
   * « Session requise » ne vaut que pour la session elle-même et son second
   * facteur. Dès qu'une ressource RH est en jeu, c'est une permission.
   */
  it('réserve « session requise » aux endpoints de session', () => {
    const sessionSeule = routes
      .filter((route) => route.sessionSeule)
      .map((route) => route.nom)
      .sort();

    expect(sessionSeule).toEqual(
      [
        'AuthController.moi',
        // Le contexte de session : il ne décrit que la session et les droits
        // qu'elle porte déjà. Exiger une permission pour lire ses propres
        // permissions serait circulaire (HRP-031).
        'ContexteController.lire',
        'MfaController.statut',
        'MfaController.configurer',
        'MfaController.activer',
        'MfaController.desactiver',
        // Les fichiers (`HRP-044`) : leur permission **dépend du domaine**
        // inscrit sur le fichier — document employé, justificatif de congé,
        // import —, et un décorateur se résout avant toute lecture en base.
        // Le contrôle n'est pas relâché pour autant, il est déplacé : chaque
        // route lit `PERMISSION_LECTURE_PAR_DOMAINE` et répond 404 sans le
        // droit. Le test ci-dessous vérifie que cette table est totale.
        'FichiersController.emettreUnLien',
        'FichiersController.telecharger',
        'FichiersController.supprimer',
        // Le lien d'un rapport planifié (`HRP-129`, `CA-8`) : le destinataire
        // lit par la porte RH **ou** par celle de l'équipe, et une route ne
        // déclare qu'une permission. C'est la **relation** qui ouvre —
        // l'envoi est le sien, sinon 404 —, et l'écran où le lien conduit
        // applique ensuite la permission de sa porte.
        'PlanificationsController.ouvrirEnvoi',
      ].sort(),
    );
  });

  /**
   * Le garde-fou du garde-fou, pour les trois routes ci-dessus : un domaine
   * ajouté sans permission les rendrait ouvertes à toute session.
   */
  it('associe une permission à chaque domaine de fichier', () => {
    for (const domaine of DOMAINES_FICHIER) {
      expect(PERMISSION_LECTURE_PAR_DOMAINE[domaine]).toBeDefined();
      expect(PERMISSION_SUPPRESSION_PAR_DOMAINE[domaine]).toBeDefined();
    }
  });
});

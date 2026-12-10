import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { isPermission, type Permission } from '@hrp/shared';
import {
  LIMITE_DEBIT_METADATA,
  type LimiteDebit,
} from '../src/common/rate-limit/limite-debit.decorator';
import {
  PERMISSION_METADATA,
  PUBLIC_METADATA,
  SESSION_ONLY_METADATA,
} from '../src/authz/permission.decorator';
import { JETON_SERVICE_METADATA } from '../src/integrations/jeton-service';

/**
 * Inventaire des routes de l'application (HRP-032).
 *
 * **Une seule énumération pour toute la suite de sécurité.** Trois fichiers
 * parcouraient le graphe de modules chacun à sa façon ; trois énumérations
 * divergent, et celle qui oublie une route est celle dont le test reste vert.
 * Il n'y en a plus qu'une, et les batteries s'appliquent toutes à sa sortie.
 *
 * Lue depuis les **métadonnées Nest** et non depuis une liste écrite à la
 * main : c'est ce qui fait qu'un endpoint ajouté par un ticket à venir entre
 * dans la vérification sans que personne pense à l'y inscrire.
 */

export type MethodeHttp = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface RouteDeclaree {
  /** `ConsoleController.lister` — ce que nomme un message d'échec. */
  nom: string;
  controleur: string;
  handler: string;
  methode: MethodeHttp;
  /** Chemin déclaré, paramètres compris : `/console/entreprises/:id`. */
  chemin: string;
  /** Noms des paramètres de chemin, dans l'ordre. */
  parametres: readonly string[];
  permission: Permission | undefined;
  /** Permission déclarée mais absente du catalogue. Anomalie, pas un cas normal. */
  permissionInconnue: string | undefined;
  public: boolean;
  sessionSeule: boolean;
  /** `HRP-134` — le périmètre de jeton exigé, quatrième marqueur d'accès. */
  jetonService: string | undefined;
  /** Limitation de débit déclarée par la route, le cas échéant (`HRP-101`). */
  limiteDebit: LimiteDebit | undefined;
}

const METHODES: Partial<Record<RequestMethod, MethodeHttp>> = {
  [RequestMethod.GET]: 'get',
  [RequestMethod.POST]: 'post',
  [RequestMethod.PUT]: 'put',
  [RequestMethod.PATCH]: 'patch',
  [RequestMethod.DELETE]: 'delete',
};

/** Assemble les morceaux d'un chemin en une route normalisée. */
export function joindreChemin(...morceaux: string[]): string {
  const chemin = morceaux
    .map((morceau) => morceau.replace(/^\/+|\/+$/g, ''))
    .filter((morceau) => morceau.length > 0)
    .join('/');
  return `/${chemin}`;
}

/**
 * Énumère les routes montées dans un graphe de modules compilé.
 *
 * Le résultat est **trié** : un rapport dont l'ordre change d'une exécution à
 * l'autre ne se relit pas, et ses différences ne se lisent pas non plus.
 */
export function inventaireDesRoutes(
  conteneur: ModulesContainer,
  reflector: Reflector,
): RouteDeclaree[] {
  const routes: RouteDeclaree[] = [];
  const scanner = new MetadataScanner();

  for (const nestModule of conteneur.values()) {
    for (const wrapper of nestModule.controllers.values()) {
      const controleur = wrapper.metatype;
      if (!controleur) continue;

      const base = (Reflect.getMetadata(PATH_METADATA, controleur) as string | undefined) ?? '';
      const prototype = controleur.prototype as Record<string, unknown>;

      for (const handler of scanner.getAllMethodNames(prototype)) {
        const methode = prototype[handler] as (...args: unknown[]) => unknown;

        // Une méthode sans chemin n'est pas une route : c'est un utilitaire du
        // contrôleur, que personne ne peut appeler par HTTP.
        const chemin = Reflect.getMetadata(PATH_METADATA, methode) as string | undefined;
        if (chemin === undefined) continue;

        const marqueur = (cle: string): boolean =>
          reflector.getAllAndOverride<boolean>(cle, [methode, controleur]) ?? false;

        const declaree = reflector.getAllAndOverride<string | undefined>(PERMISSION_METADATA, [
          methode,
          controleur,
        ]);

        const complet = joindreChemin(base, chemin);

        routes.push({
          nom: `${controleur.name}.${handler}`,
          controleur: controleur.name,
          handler,
          methode:
            METHODES[Reflect.getMetadata(METHOD_METADATA, methode) as RequestMethod] ?? 'get',
          chemin: complet,
          parametres: [...complet.matchAll(/:([^/]+)/g)].map((trouvaille) => trouvaille[1] ?? ''),
          permission: declaree !== undefined && isPermission(declaree) ? declaree : undefined,
          permissionInconnue:
            declaree !== undefined && !isPermission(declaree) ? declaree : undefined,
          public: marqueur(PUBLIC_METADATA),
          sessionSeule: marqueur(SESSION_ONLY_METADATA),
          jetonService: reflector.getAllAndOverride<string | undefined>(JETON_SERVICE_METADATA, [
            methode,
            controleur,
          ]),
          limiteDebit: reflector.getAllAndOverride<LimiteDebit | undefined>(LIMITE_DEBIT_METADATA, [
            methode,
            controleur,
          ]),
        });
      }
    }
  }

  return routes.sort((a, b) => a.nom.localeCompare(b.nom));
}

/**
 * Routes dont le contrôle d'accès n'est **pas déclaré** (`CA-2`).
 *
 * Trois marqueurs possibles, exactement un par route : zéro est un oubli, deux
 * une ambiguïté — et une règle d'autorisation ambiguë finit toujours par être
 * tranchée du mauvais côté.
 */
export function routesSansControle(routes: readonly RouteDeclaree[]): RouteDeclaree[] {
  return routes.filter((route) => nombreDeMarqueurs(route) !== 1);
}

export function nombreDeMarqueurs(route: RouteDeclaree): number {
  return [
    route.permission !== undefined || route.permissionInconnue !== undefined,
    route.public,
    route.sessionSeule,
    route.jetonService !== undefined,
  ].filter(Boolean).length;
}

/** Substitue une valeur à chaque paramètre de chemin. */
export function urlDe(route: RouteDeclaree, valeurPour: (parametre: string) => string): string {
  return route.chemin.replace(/:([^/]+)/g, (_, parametre: string) => valeurPour(parametre));
}

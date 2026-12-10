import type { Request } from 'express';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { ApiException } from '../common/errors/api-exception';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Le dossier du compte en session, **hors de Mon espace** (HRP-081).
 *
 * `EmployeCourantGuard` (`HRP-068`) ne résout que sous le préfixe `moi/`, et
 * c'est voulu : son autre travail est de **refuser** tout identifiant
 * d'employé, ce qui n'a de sens que sur un espace personnel — un endpoint RH
 * en prend un légitimement. Mais la question « quel est mon dossier ? » se
 * pose aussi ailleurs : la file du manager en est un cas, les demandes de
 * congé en étaient déjà un.
 *
 * Elle est donc répondue **ici, une fois**. La note de la garde le disait
 * déjà — « c'est la question à laquelle trois contrôleurs répondaient
 * différemment » — et une quatrième réponse privée aurait prolongé le
 * problème.
 *
 * **L'absence de dossier est un 404, pas un 403** (`HRP-058`, `HRP-068`) :
 * un administrateur purement technique regarde une donnée absente, pas une
 * porte fermée. En faire un refus d'autorisation aurait fait lire la suite
 * de sécurité systématique de travers.
 */
export async function exigerMonDossier(
  prisma: PrismaService,
  requete: Request,
  ressource: string,
): Promise<string> {
  const dossier = await monDossierEventuel(prisma, requete);
  if (dossier === null) throw ApiException.notFound(ressource);
  return dossier;
}

/**
 * La même question, quand **l'absence de dossier n'est pas un refus**
 * (HRP-094).
 *
 * Un responsable RH sans dossier d'employé lit légitimement l'historique
 * d'un tiers : ce qu'on cherche alors n'est pas « son dossier » mais « est-ce
 * le sien ? », et la réponse « il n'en a pas » est une réponse. Exiger ici
 * aurait fermé la route à un compte purement administratif.
 *
 * Les deux formes partagent la **même lecture** : deux requêtes auraient fini
 * par ne pas résoudre le même dossier.
 */
export async function monDossierEventuel(
  prisma: PrismaService,
  requete: Request,
): Promise<string | null> {
  const userId = requete.auth?.userId;

  // Un compte d'exploitation n'a pas de portée d'entreprise (`HRP-022`) et,
  // par construction, aucun dossier : la question ne se pose pas. Il est de
  // toute façon refusé en amont par le cloisonnement.
  /*
   * **Hors portée d'autorisation**, et ce n'est pas une commodité : la portée
   * d'un manager est son **équipe**, où il ne figure pas (`HRP-063`, même
   * constat). Sous portée, « quel est mon dossier ? » répondrait donc « aucun »
   * à l'intéressé lui-même. L'isolation par entreprise, elle, n'est jamais
   * levée.
   *
   * L'`await` est **à l'intérieur** : une promesse Prisma ne s'exécute qu'à sa
   * résolution, et sans lui la requête repasserait par la portée qu'on croyait
   * avoir quittée (piège de `runWithoutAuthzScope`).
   */
  const dossier =
    userId === undefined || requete.auth?.tenantId == null
      ? null
      : await runWithoutAuthzScope(
          async () =>
            await prisma.db.employee.findFirst({ where: { userId }, select: { id: true } }),
        );

  return dossier?.id ?? null;
}

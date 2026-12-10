import { PERMISSIONS, SCOPES, type Permission } from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { requireTenantId } from '../common/tenant/tenant-context';
// Une seule définition de « compte utilisable » pour tout le produit
// (`HRP-063`).
import { COMPTES_UTILISABLES } from '../conges/valideur.service';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Les comptes qui **supervisent les évaluations à l'échelle de
 * l'entreprise** (HRP-090, HRP-093).
 *
 * Par le **droit et la portée**, jamais par le code d'un rôle (`HRP-063`) :
 * un rôle personnalisé qui accorde `performance.evaluation.superviser` en
 * portée entreprise est un responsable RH pour ces notifications, qu'il
 * s'appelle ainsi ou non.
 *
 * **Une fonction et non deux copies.** `HRP-090` portait la sienne dans
 * `MonEvaluationService` ; `HRP-093` en avait besoin pour la copie RH de
 * `CA-3`. Deux requêtes auraient fini par ne pas désigner la même
 * population — et celle qui en désignerait une de trop serait la fuite
 * (`HRP-072`, même raisonnement).
 *
 * La lecture **sort de la portée** : c'est le serveur qui désigne, et une
 * tâche n'a de toute façon pas d'attribution.
 */
export async function comptesQuiSupervisent(prisma: PrismaService): Promise<string[]> {
  return comptesDetenantEnEntreprise(prisma, PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER);
}

/**
 * La même question pour une autre permission (`HRP-135` : les RH qui
 * **valident** une copie sans N+2). Une seule requête pour les deux
 * populations, la permission en paramètre.
 */
export async function comptesDetenantEnEntreprise(
  prisma: PrismaService,
  permission: Permission,
): Promise<string[]> {
  // `await` **à l'intérieur** : une promesse Prisma ne s'exécute qu'à sa
  // résolution, et la rendre sans l'attendre repasserait par la portée
  // qu'on croyait avoir quittée.
  const lignes = await runWithoutAuthzScope(async () => {
    const trouvees = await prisma.db.roleAssignment.findMany({
      where: {
        tenantId: requireTenantId(),
        scope: SCOPES.ENTREPRISE,
        role: {
          permissions: {
            some: { permissionCode: permission },
          },
        },
        user: { status: { in: [...COMPTES_UTILISABLES] } },
      },
      select: { userId: true },
    });
    return trouvees;
  });

  return [...new Set(lignes.map((ligne) => ligne.userId))];
}

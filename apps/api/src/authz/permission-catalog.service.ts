import { Injectable } from '@nestjs/common';
import { ALL_PERMISSIONS, SENSITIVE_PERMISSIONS, permissionDomain } from '@hrp/shared';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { createLogger } from '../common/logger/logger';
import { PrismaService } from '../prisma/prisma.service';
import { PERMISSION_LABELS } from './permission-labels';

const logger = createLogger('authz');

/**
 * Synchronisation du catalogue de permissions vers la base (HRP-016).
 *
 * Le code fait foi : cette table n'est qu'un miroir, réappliqué à l'amorçage
 * et à chaque migration. Une permission retirée du catalogue n'est **pas**
 * supprimée ici — une suppression casserait les lignes `role_permission` qui
 * la référencent, et une permission orpheline ne donne accès à rien puisque
 * aucun endpoint ne la déclare plus. Le ménage est une décision explicite, pas
 * un effet de bord d'un déploiement.
 */
@Injectable()
export class PermissionCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async synchronize(): Promise<{ upserted: number }> {
    const sensibles = new Set<string>(SENSITIVE_PERMISSIONS);

    // Le catalogue est hors périmètre tenant : il est commun à toutes les
    // entreprises. L'exemption est donc déclarée et motivée (HRP-011, CA-4).
    await runWithoutTenant('synchronisation du catalogue de permissions', async () => {
      for (const code of ALL_PERMISSIONS) {
        const data = {
          domain: permissionDomain(code),
          label: PERMISSION_LABELS[code],
          sensitive: sensibles.has(code),
        };
        await this.prisma.db.permission.upsert({
          where: { code },
          create: { code, ...data },
          update: data,
        });
      }
    });

    logger.info('Catalogue de permissions synchronisé', { count: ALL_PERMISSIONS.length });
    return { upserted: ALL_PERMISSIONS.length };
  }
}

import { Controller, Get } from '@nestjs/common';
import { Public } from '../authz/permission.decorator';
// Import de valeur, et non de type : l'injection de dépendances NestJS lit
// le type à l'exécution via `emitDecoratorMetadata`.
import { PrismaService } from '../prisma/prisma.service';

interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSeconds: number;
  database: 'up' | 'down';
  /**
   * Bases dédiées non servies — en retard de migration, injoignables ou sans
   * chaîne de connexion (`HRP-136`, `CA-3`). Un **nombre** et non des noms :
   * la sonde est publique, et la clé d'une base nomme souvent son client.
   */
  basesNonServies: number;
}

/**
 * Sonde de disponibilité. Volontairement sans donnée métier : elle est
 * appelée sans authentification et ne doit rien révéler du contenu.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  async check(): Promise<HealthResponse> {
    const databaseUp = await this.prisma.isReachable();
    const basesNonServies = this.prisma.bases
      .etatsConnus()
      .filter((base) => base.etat !== 'A_JOUR').length;
    return {
      status: databaseUp && basesNonServies === 0 ? 'ok' : 'degraded',
      version: process.env['npm_package_version'] ?? '0.1.0',
      uptimeSeconds: Math.round(process.uptime()),
      database: databaseUp ? 'up' : 'down',
      basesNonServies,
    };
  }
}

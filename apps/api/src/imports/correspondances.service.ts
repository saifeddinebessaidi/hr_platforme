import { Injectable } from '@nestjs/common';
import type { Correspondance, CorrespondanceEnregistree } from '@hrp/shared';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Correspondance de colonnes enregistrée (HRP-047, CA-5).
 *
 * **Une par entreprise.** Le critère demande de ne pas refaire la
 * correspondance au prochain import, pas de gérer un catalogue de formats : une
 * liste nommée exigerait un écran de gestion que personne n'a demandé.
 */
@Injectable()
export class CorrespondancesService {
  constructor(private readonly prisma: PrismaService) {}

  async lire(): Promise<CorrespondanceEnregistree> {
    const ligne = await this.prisma.db.importMapping.findFirst({});

    // Absente, elle vaut « aucune » et non une erreur : le premier import
    // d'une entreprise n'en a jamais.
    if (!ligne) return { correspondance: {}, enregistreeLe: null };

    return {
      correspondance: ligne.mapping as Correspondance,
      enregistreeLe: ligne.updatedAt.toISOString(),
    };
  }

  /** Remplace la correspondance de l'entreprise. */
  async enregistrer(correspondance: Correspondance): Promise<CorrespondanceEnregistree> {
    const tenantId = requireTenantId();
    const existante = await this.prisma.db.importMapping.findFirst({ select: { id: true } });

    const ligne = existante
      ? await this.prisma.db.importMapping.update({
          where: { id: existante.id },
          data: { mapping: correspondance },
        })
      : await this.prisma.db.importMapping.create({
          data: { tenantId, mapping: correspondance },
        });

    return {
      correspondance: ligne.mapping as Correspondance,
      enregistreeLe: ligne.updatedAt.toISOString(),
    };
  }
}

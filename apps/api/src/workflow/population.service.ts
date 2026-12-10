import { Injectable } from '@nestjs/common';
import { SCOPES, type Permission } from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Statuts de compte capables de recevoir une demande à traiter.
 *
 * Déclaré ici et non dans un domaine : un manager sans compte utilisable est
 * un manager absent, quelle que soit la nature de ce qu'on lui adresse
 * (`HRP-063`).
 */
export const COMPTES_UTILISABLES = ['ACTIVE'] as const;

/**
 * « Qui détient ce droit à l'échelle de l'entreprise ? » (HRP-063, HRP-106).
 *
 * Une seule définition, pour la même raison que `RelationDossierService`
 * (`HRP-105`) : la question est née dans la cascade des congés, elle n'a rien
 * de congés, et `HRP-106` la repose mot pour mot sur un autre domaine. Deux
 * copies auraient fini par ne pas filtrer les comptes de la même façon.
 *
 * **Par le droit et la portée, jamais par le code d'un rôle** : un rôle
 * personnalisé (`HRP-098`) qui accorde la permission en portée entreprise est
 * un responsable RH pour ce circuit, qu'il s'appelle ainsi ou non. Un manager,
 * dont la portée est son équipe, n'en fait pas partie — et c'est exactement la
 * distinction que `RG-CON-04` trace entre les deux échelons.
 *
 * **Hors portée d'autorisation** : c'est le serveur qui désigne, et la
 * désignation ne doit pas dépendre de ce que le demandeur a le droit de lire.
 */
@Injectable()
export class PopulationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Les comptes actifs détenant `permission` en portée entreprise. */
  async detenteursEntreprise(permission: Permission): Promise<string[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.roleAssignment.findMany({
          where: {
            tenantId: requireTenantId(),
            scope: SCOPES.ENTREPRISE,
            role: { permissions: { some: { permissionCode: permission } } },
            user: { status: { in: [...COMPTES_UTILISABLES] } },
          },
          select: { userId: true },
        }),
    );

    return [...new Set(lignes.map((ligne) => ligne.userId))];
  }
}

/** Ce statut de compte peut-il recevoir une demande à traiter ? */
export function compteUtilisable(statut: string | null | undefined): boolean {
  return statut != null && (COMPTES_UTILISABLES as readonly string[]).includes(statut);
}

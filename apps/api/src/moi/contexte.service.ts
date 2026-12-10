import { Injectable } from '@nestjs/common';
import type { EntrepriseContexte, PermissionsEffectives } from '@hrp/shared';
import type { EffectiveRights } from '@hrp/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Contexte de l'utilisateur connecté (HRP-031).
 *
 * Deux responsabilités, et pas une de plus : aplatir les droits effectifs en
 * une forme que JSON transporte, et joindre l'entreprise de l'acteur.
 *
 * Les droits ne sont **pas recalculés** : ils sont déjà sur la requête, posés
 * une fois par le middleware de session (`HRP-016`). Les relire ici doublerait
 * la lecture des attributions à chaque chargement d'écran.
 */
@Injectable()
export class ContexteService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Permissions effectives, sous forme d'objet `permission → portée`.
   *
   * La `Map` interne est parfaite pour le calcul et invisible en JSON : sans
   * cette conversion, la réponse serait `{}` — le genre de panne silencieuse
   * qui vide un menu sans rien signaler.
   */
  aplatir(droits: EffectiveRights): PermissionsEffectives {
    return Object.fromEntries(
      [...droits].map(([permission, accorde]) => [permission, accorde.scope]),
    ) as PermissionsEffectives;
  }

  /**
   * Entreprise de l'acteur, ou `null` pour un opérateur plateforme.
   *
   * L'identifiant vient de la **session**, jamais d'un paramètre : c'est la
   * même règle que l'isolation elle-même (`HRP-011`). `Tenant` étant hors
   * périmètre d'isolation, une lecture par identifiant choisi par l'appelant
   * serait ici une vraie fuite.
   */
  async entreprise(tenantId: string | null): Promise<EntrepriseContexte | null> {
    if (tenantId === null) return null;

    const tenant = await this.prisma.db.tenant.findFirst({
      where: { id: tenantId },
      select: { id: true, name: true, slug: true },
    });

    if (!tenant) return null;
    return { id: tenant.id, nom: tenant.name, slug: tenant.slug };
  }
}

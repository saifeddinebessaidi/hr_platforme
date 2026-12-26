import { Injectable } from '@nestjs/common';
import {
  ROLES,
  paginate,
  toSkipTake,
  type ConsoleEntreprisesQuery,
  type EntrepriseConsole,
  type Paginated,
  type SyntheseConsole,
  type TenantStatus,
  type ModeHebergement,
} from '@hrp/shared';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ORDRE_ENTREPRISES, whereEntreprises } from './entreprises-query';

/**
 * Liste des entreprises clientes, pour la console d'exploitation (HRP-019).
 *
 * **Ce service est le seul endroit de l'API qui lit plusieurs entreprises à la
 * fois.** Il mérite donc d'être lu avec le même soin que l'extension
 * d'isolation elle-même. Deux garanties le tiennent :
 *
 *  • la table `Tenant` est hors périmètre d'isolation — elle est la racine,
 *    elle ne peut pas se référencer (`HRP-010`) ; la lire ne demande donc
 *    aucune exemption ;
 *  • les deux agrégats — comptes actifs, dernière connexion d'un
 *    administrateur — portent sur des tables cloisonnées. Ils sont enfermés
 *    dans une exemption **étroite et motivée**, et ne ramènent que des nombres
 *    et des dates. Aucune de leurs projections ne contient d'adresse, de nom,
 *    ni quoi que ce soit qu'un employé reconnaîtrait comme le sien (`CA-4`).
 *
 * Les agrégats sont calculés **pour la page affichée**, en une requête chacun.
 * Les faire ligne par ligne donnerait deux requêtes par entreprise — la boucle
 * qu'on ne remarque qu'au centième client.
 */

/** Rôles dont la connexion signale qu'une entreprise est vivante. */
const ROLES_ADMINISTRATEURS: readonly string[] = [ROLES.OWNER, ROLES.TENANT_ADMIN];

/** Motif d'exemption, repris tel quel dans les journaux (`HRP-011`, CA-4). */
const MOTIF_EXEMPTION =
  'console opérateur : compteurs d’exploitation, sans aucune donnée RH (HRP-019)';

@Injectable()
export class EntreprisesConsoleService {
  constructor(private readonly prisma: PrismaService) {}

  async lister(query: ConsoleEntreprisesQuery): Promise<Paginated<EntrepriseConsole>> {
    const where = whereEntreprises(query);

    // Les deux dans la même transaction : sans cela, une création concurrente
    // rendrait un total qui ne correspond plus à la page affichée (`CA-3`).
    const [lignes, total] = await this.prisma.db.$transaction([
      this.prisma.db.tenant.findMany({
        where,
        orderBy: [...ORDRE_ENTREPRISES],
        ...toSkipTake(query),
        // Projection explicite, et non `select` implicite : c'est elle qui
        // interdit qu'un champ ajouté demain à `Tenant` parte vers la console
        // sans que personne l'ait décidé.
        select: {
          id: true,
          name: true,
          legalId: true,
          country: true,
          status: true,
          createdAt: true,
          hostingMode: true,
        },
      }),
      this.prisma.db.tenant.count({ where }),
    ]);

    // Comptes et connexions vivent dans la base de chaque entreprise
    // (`HRP-136`) : on les lit **base par base**, et chaque entreprise prend
    // ses chiffres dans la sienne — une copie laissée dans la base quittée ne
    // compte pas, et une base non servie n'en rend aucun plutôt qu'un faux.
    const ids = lignes.map((ligne) => ligne.id);
    const parBase = await this.prisma.bases.surChaque(MOTIF_EXEMPTION, async () => {
      const [actifs, connexions] = await Promise.all([
        this.comptesActifs(ids),
        this.dernieresConnexionsAdministrateur(ids),
      ]);
      return { actifs, connexions };
    });
    const chiffresDe = (id: string) => {
      const route = this.prisma.bases.routeDe(id);
      return parBase.get(route.mode === 'DEDICATED' ? route.cle : null);
    };

    const items = lignes.map((ligne) => ({
      id: ligne.id,
      nom: ligne.name,
      identifiantLegal: ligne.legalId,
      pays: ligne.country,
      statut: ligne.status as TenantStatus,
      utilisateursActifs: chiffresDe(ligne.id)?.actifs.get(ligne.id) ?? 0,
      creeLe: ligne.createdAt.toISOString(),
      derniereConnexionAdmin: chiffresDe(ligne.id)?.connexions.get(ligne.id)?.toISOString() ?? null,
      hebergement: ligne.hostingMode as ModeHebergement,
    }));

    return paginate(items, total, query);
  }

  /** Chiffres d'en-tête : des nombres d'entreprises, lus au seul registre. */
  async synthese(maintenant = new Date()): Promise<SyntheseConsole> {
    const debutDuMois = new Date(
      Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth(), 1),
    );
    const [total, actives, suspendues, creeesCeMois] = await this.prisma.db.$transaction([
      this.prisma.db.tenant.count(),
      this.prisma.db.tenant.count({ where: { status: 'ACTIVE' } }),
      this.prisma.db.tenant.count({ where: { status: 'SUSPENDED' } }),
      this.prisma.db.tenant.count({ where: { createdAt: { gte: debutDuMois } } }),
    ]);
    return { total, actives, suspendues, creeesCeMois };
  }

  /**
   * Comptes actifs par entreprise. Un **nombre**, jamais une liste de comptes.
   *
   * Les entreprises sans aucun compte actif sont absentes du résultat de
   * `groupBy` : l'appelant lit donc `?? 0`. Les ajouter ici avec zéro
   * coûterait une seconde boucle pour la même information.
   */
  private async comptesActifs(ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();

    const groupes = await runWithoutTenant(MOTIF_EXEMPTION, () =>
      this.prisma.db.user.groupBy({
        by: ['tenantId'],
        where: { tenantId: { in: [...ids] }, status: 'ACTIVE' },
        _count: { _all: true },
      }),
    );

    return new Map(
      groupes
        .filter((groupe) => groupe.tenantId !== null)
        .map((groupe) => [groupe.tenantId as string, groupe._count._all]),
    );
  }

  /**
   * Dernière connexion d'un Propriétaire ou d'un Administrateur entreprise.
   *
   * Le maximum est calculé en mémoire plutôt que par un `groupBy` : la date
   * est portée par le **compte**, la qualité d'administrateur par
   * l'**attribution**, et Prisma ne sait pas agréger le champ d'une relation.
   * Le volume le permet — quelques administrateurs par entreprise, sur la
   * seule page affichée — et un `$queryRaw` ici serait une dette pour une
   * requête que personne ne relirait.
   */
  private async dernieresConnexionsAdministrateur(
    ids: readonly string[],
  ): Promise<Map<string, Date>> {
    if (ids.length === 0) return new Map();

    const attributions = await runWithoutTenant(MOTIF_EXEMPTION, () =>
      this.prisma.db.roleAssignment.findMany({
        where: {
          tenantId: { in: [...ids] },
          role: { code: { in: [...ROLES_ADMINISTRATEURS] } },
          user: { lastLoginAt: { not: null } },
        },
        // Ni l'adresse ni l'identifiant du compte : la console affiche une
        // date d'exploitation, pas « qui s'est connecté » (`CA-4`).
        select: { tenantId: true, user: { select: { lastLoginAt: true } } },
      }),
    );

    const derniere = new Map<string, Date>();
    for (const attribution of attributions) {
      const date = attribution.user.lastLoginAt;
      if (!date) continue;

      const connue = derniere.get(attribution.tenantId);
      if (!connue || date > connue) {
        derniere.set(attribution.tenantId, date);
      }
    }

    return derniere;
  }
}

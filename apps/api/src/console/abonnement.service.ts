import { Injectable } from '@nestjs/common';
import {
  LIMITE_EMPLOYES_ATTEINTE,
  limiteEmployesAtteinte,
  type ChangerOffreInput,
  type ChangerStatutInput,
  type EntrepriseFiche,
  type ModeHebergement,
  type ModuleOptionnel,
  type TenantStatus,
} from '@hrp/shared';
import { SessionService } from '../auth/session.service';
import { AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('console');

/** Actions d'audit propres à l'exploitation d'une entreprise (`HRP-021`). */
export const ACTIONS_ABONNEMENT = {
  SUSPENDRE: 'suspendre',
  REACTIVER: 'reactiver',
  CHANGER_OFFRE: 'changer_offre',
} as const;

/** Motif d'exemption, repris tel quel dans les journaux (`HRP-011`, CA-4). */
const MOTIF_EXEMPTION = 'console opérateur : statut et offre d’une entreprise (HRP-021)';

/** Ce qu'il faut savoir d'une entreprise pour atteindre sa base. */
interface Hebergee {
  id: string;
  hostingMode: string;
}

/**
 * Une bascule copie un instantané (`HRP-136`, `CA-4`) : un changement de
 * statut ou d'offre écrit pendant la copie n'y serait pas, et la base dédiée
 * naîtrait avec l'ancien. Il se refuse, et se refait la bascule finie.
 */
function refuserPendantLaBascule(entreprise: Hebergee): void {
  if (entreprise.hostingMode !== 'MIGRATING') return;
  throw ApiException.conflict('Tenant hosting is being switched', [
    { field: 'hebergement', rule: 'entreprise-en-bascule', params: {} },
  ]);
}

/**
 * Suspension, réactivation et offre d'abonnement (HRP-021).
 *
 * **Rien ne s'efface.** Une suspension ferme les sessions et refuse les
 * requêtes ; elle ne touche à aucune ligne RH, et la réactivation rend
 * l'entreprise telle qu'elle était parce qu'il n'y a rien à restaurer
 * (`CA-2`). C'est la différence entre suspendre et résilier, et elle doit
 * rester vraie à la lecture du code, pas seulement dans l'intention.
 *
 * Le **motif est obligatoire** partout (`CA-5`). Il est consigné dans le
 * journal — qui en garde l'historique — et recopié sur l'entreprise, où la
 * fiche d'exploitation le lit sans parcourir le journal.
 */
@Injectable()
export class AbonnementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /** Fiche d'exploitation (`OPS-CMP-003`). Aucune donnée RH : voir `HRP-019`. */
  async fiche(id: string): Promise<EntrepriseFiche> {
    const entreprise = await this.lire(id);

    // Un **nombre** de comptes actifs, jamais une liste. L'exemption est
    // étroite : elle ne ramène que ce compteur.
    //
    // Compté **là où vivent les comptes** (`HRP-136`) : la base dédiée une fois
    // la bascule faite, la partagée sinon — pendant la bascule, la source est
    // encore intacte et c'est elle qu'on lit.
    const utilisateursActifs = await this.dansSaBase(entreprise, () =>
      runWithoutTenant(MOTIF_EXEMPTION, () =>
        this.prisma.db.user.count({ where: { tenantId: id, status: 'ACTIVE' } }),
      ),
    );

    return {
      id: entreprise.id,
      nom: entreprise.name,
      slug: entreprise.slug,
      identifiantLegal: entreprise.legalId,
      pays: entreprise.country,
      devise: entreprise.currency,
      fuseau: entreprise.defaultTimeZone,
      statut: entreprise.status as TenantStatus,
      motifStatut: entreprise.statusReason,
      statutChangeLe: entreprise.statusChangedAt?.toISOString() ?? null,
      offre: {
        maxEmployes: entreprise.maxEmployees,
        modulesActifs: entreprise.activeModules as ModuleOptionnel[],
      },
      utilisateursActifs,
      creeLe: entreprise.createdAt.toISOString(),
      hebergement: {
        mode: entreprise.hostingMode as ModeHebergement,
        base: entreprise.databaseKey,
        changeLe: entreprise.hostingChangedAt?.toISOString() ?? null,
      },
    } satisfies EntrepriseFiche;
  }

  /**
   * Suspend ou réactive une entreprise (`CA-1`, `CA-2`, `CA-3`).
   *
   * Un changement vers l'état courant est un **conflit**, pas une opération
   * sans effet : il signale presque toujours deux opérateurs sur le même
   * dossier, et l'accepter en silence écrirait une seconde entrée d'audit
   * décrivant un changement qui n'a pas eu lieu.
   */
  async changerStatut(
    id: string,
    saisie: ChangerStatutInput,
    operateurId: string | null,
    rolesOperateur: readonly string[] = [],
  ): Promise<EntrepriseFiche> {
    const avant = await this.lire(id);

    if (avant.status === saisie.statut) {
      throw ApiException.conflict(`Tenant already ${saisie.statut}`, [
        { field: 'statut', rule: 'deja-dans-cet-etat', params: { statut: avant.status } },
      ]);
    }

    refuserPendantLaBascule(avant);

    const maintenant = new Date();
    // Trois colonnes, et aucune autre. Ni les comptes, ni les rôles, ni
    // quoi que ce soit du client : la réactivation n'a rien à défaire.
    await this.ecrireEntreprise(avant, {
      status: saisie.statut,
      statusReason: saisie.motif,
      statusChangedAt: maintenant,
    });

    if (saisie.statut === 'SUSPENDED') {
      // `CA-3` — immédiatement, et pas à la prochaine expiration : un
      // utilisateur connecté au moment de la suspension doit être dehors.
      // Dans la base où vivent ses sessions (`HRP-136`).
      const fermees = await this.dansSaBase(avant, () =>
        this.sessions.revokeAllForTenant(id, maintenant),
      );
      logger.info('Entreprise suspendue', { tenantId: id, operateurId, sessionsFermees: fermees });
    } else {
      logger.info('Entreprise réactivée', { tenantId: id, operateurId });
    }

    await this.consigner(id, {
      action:
        saisie.statut === 'SUSPENDED' ? ACTIONS_ABONNEMENT.SUSPENDRE : ACTIONS_ABONNEMENT.REACTIVER,
      before: { statut: avant.status },
      after: { statut: saisie.statut },
      motif: saisie.motif,
      operateurId,
      rolesOperateur,
    });

    return this.fiche(id);
  }

  /** Change l'offre souscrite — plafond d'effectif et modules (`CA-4`, `CA-5`). */
  async changerOffre(
    id: string,
    saisie: ChangerOffreInput,
    operateurId: string | null,
    rolesOperateur: readonly string[] = [],
  ): Promise<EntrepriseFiche> {
    const avant = await this.lire(id);

    // Doublons retirés et ordre figé : l'offre est comparée d'un audit à
    // l'autre, et deux listes identiques ne doivent pas se lire comme un
    // changement parce que les cases ont été cochées dans un autre ordre.
    const modules = [...new Set(saisie.modulesActifs)].sort();

    refuserPendantLaBascule(avant);
    await this.ecrireEntreprise(avant, {
      maxEmployees: saisie.maxEmployes,
      activeModules: modules,
    });

    logger.info('Offre modifiée', { tenantId: id, operateurId });

    await this.consigner(id, {
      action: ACTIONS_ABONNEMENT.CHANGER_OFFRE,
      before: { maxEmployes: avant.maxEmployees, modulesActifs: [...avant.activeModules].sort() },
      after: { maxEmployes: saisie.maxEmployes, modulesActifs: modules },
      motif: saisie.motif,
      operateurId,
      rolesOperateur,
    });

    return this.fiche(id);
  }

  /**
   * Refuse la création d'un employé de plus quand l'offre est pleine (`CA-4`).
   *
   * Appelée par le domaine employés (`HRP-033`), qui seul sait compter ses
   * actifs. Elle est ici, et non dans ce domaine, parce que la limite
   * appartient au contrat d'abonnement : l'y laisser éviterait qu'un second
   * point de création, demain, redéfinisse la règle à sa façon.
   */
  async assurerCapaciteEmploye(tenantId: string, employesActifs: number): Promise<void> {
    const entreprise = await runWithoutTenant(MOTIF_EXEMPTION, () =>
      this.prisma.db.tenant.findUnique({
        where: { id: tenantId },
        select: { maxEmployees: true },
      }),
    );

    const max = entreprise?.maxEmployees ?? null;
    if (!limiteEmployesAtteinte(max, employesActifs)) return;

    throw ApiException.conflict(`Employee limit of ${String(max)} reached`, [
      {
        field: 'offre',
        rule: LIMITE_EMPLOYES_ATTEINTE,
        // Le plafond, pas l'effectif : l'écran a besoin de dire « votre offre
        // en couvre 50 », pas de republier un compte d'employés.
        params: { max: max ?? 0 },
      },
    ]);
  }

  /** Entreprise, ou 404 — l'identifiant d'une autre entreprise n'existe pas. */
  private async lire(id: string) {
    const entreprise = await runWithoutTenant(MOTIF_EXEMPTION, () =>
      this.prisma.db.tenant.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          slug: true,
          legalId: true,
          country: true,
          currency: true,
          defaultTimeZone: true,
          status: true,
          statusReason: true,
          statusChangedAt: true,
          maxEmployees: true,
          activeModules: true,
          createdAt: true,
          hostingMode: true,
          databaseKey: true,
          hostingChangedAt: true,
        },
      }),
    );

    if (!entreprise) throw ApiException.notFound('Tenant');
    return entreprise;
  }

  /**
   * Exécute `fn` dans la base qui porte aujourd'hui les données de
   * l'entreprise (`HRP-136`) : sa base dédiée une fois la bascule faite, la
   * partagée sinon. Pendant une bascule, la source est intacte — c'est elle.
   */
  private dansSaBase<T>(entreprise: Hebergee, fn: () => Promise<T>): Promise<T> {
    if (entreprise.hostingMode !== 'DEDICATED') return fn();
    return this.prisma.bases.dansLaBaseDe(entreprise.id, MOTIF_EXEMPTION, fn);
  }

  /**
   * Écrit les colonnes de la console sur la ligne du registre **et** sur sa
   * copie dans la base dédiée (`HRP-136`).
   *
   * Deux lignes et non une, parce que la base dédiée porte sa propre ligne
   * `tenant` — toutes ses clés étrangères la visent — et que c'est elle que
   * la session relit (`HRP-021`) : une suspension écrite au seul registre ne
   * suspendrait personne. Seules les colonnes de la console sont reportées ;
   * celles que l'entreprise règle elle-même vivent dans sa base.
   */
  private async ecrireEntreprise(
    entreprise: Hebergee,
    data: Prisma.TenantUpdateInput,
  ): Promise<void> {
    await runWithoutTenant(MOTIF_EXEMPTION, () =>
      this.prisma.db.tenant.update({ where: { id: entreprise.id }, data }),
    );
    if (entreprise.hostingMode === 'DEDICATED') {
      await this.dansSaBase(entreprise, () =>
        runWithoutTenant(MOTIF_EXEMPTION, () =>
          this.prisma.db.tenant.update({ where: { id: entreprise.id }, data }),
        ),
      );
    }
  }

  /**
   * Consigne l'acte dans le journal de **l'entreprise concernée** (`CA-5`).
   *
   * Pas dans un journal de plateforme : une suspension est l'événement le plus
   * conséquent qu'un client puisse subir, et c'est dans son propre journal
   * qu'il doit pouvoir lire quand elle a eu lieu et pourquoi. Le motif y part
   * tel quel — il est opposable, et un client coupé a le droit de connaître la
   * raison qu'on lui oppose.
   */
  private async consigner(
    tenantId: string,
    entree: {
      action: string;
      before: Valeurs;
      after: Valeurs;
      motif: string;
      operateurId: string | null;
      rolesOperateur: readonly string[];
    },
  ): Promise<void> {
    // Un compte opérateur n'existe que dans la base partagée (`HRP-022`) : dans
    // une base dédiée, la clé étrangère de l'acteur le refuserait. L'entrée y
    // part sans acteur, l'opérateur nommé dans `after` — l'acte reste lisible
    // dans le journal de l'entreprise, ce que `CA-5` de `HRP-021` demande.
    const dediee = this.prisma.bases.routeDe(tenantId).mode === 'DEDICATED';
    await runWithTenant(
      tenantId,
      () =>
        this.audit.consigner({
          resourceType: AUDIT_RESOURCES.ENTREPRISE,
          resourceId: tenantId,
          action: entree.action,
          actorUserId: dediee ? null : entree.operateurId,
          actorRoles: entree.rolesOperateur,
          before: entree.before,
          after: dediee ? { ...entree.after, operateurId: entree.operateurId } : entree.after,
          reason: entree.motif,
        }),
      {
        ...(entree.operateurId ? { userId: entree.operateurId } : {}),
        roles: entree.rolesOperateur,
      },
    );
  }
}

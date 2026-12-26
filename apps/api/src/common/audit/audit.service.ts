import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  type AuditFiltresResponse,
  paginate,
  toSkipTake,
  type EffectiveRights,
  type Paginated,
  type PaginationQuery,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { PrismaService, type ScopedPrismaClient } from '../../prisma/prisma.service';
import { contexteAuditCourant } from './audit-context';
import { construireLigne, masquerEntree, type EntreeAudit, type Valeurs } from './audit-entry';
import { flushAuditEvents, registerAuditSink } from './audit-log';

/**
 * Journal d'audit métier (HRP-026).
 *
 * Service générique, appelé par tous les modules qui touchent à une évaluation,
 * une permission, une politique ou une approbation de prime. Il existe avant
 * eux pour une raison précise : poser la trace après coup obligerait à rouvrir
 * quarante tickets pour y glisser un appel.
 *
 * **Écrire dans la transaction de l'opération.** `consigner` accepte le client
 * de transaction en second argument, et c'est le mode normal (`CA-4`) : une
 * opération annulée ne doit laisser aucune trace d'un fait qui n'a pas eu lieu.
 * Passer le client global à côté d'une transaction ouverte produirait
 * exactement ce mensonge-là.
 */

/** Tout ce qu'une transaction Prisma expose encore de ce journal. */
export type ClientAudit = Pick<ScopedPrismaClient, 'journalAudit'>;

/** Filtres de recherche — les quatre de `HRP-027`, CA-1. */
export interface FiltreAudit {
  /** Début de période, inclus. */
  depuis?: Date | undefined;
  /** Fin de période, exclue. */
  jusqua?: Date | undefined;
  actorUserId?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  action?: string | undefined;
  /**
   * Restriction de portée (`HRP-027`, CA-3) : seules les entrées dont l'acteur
   * figure dans cette liste sont rendues. Absente, aucune restriction — la
   * portée « entreprise » n'ajoute rien au filtre de tenant.
   */
  acteursAutorises?: readonly string[] | undefined;
}

export interface EntreeAuditLue {
  id: string;
  tenantId: string | null;
  occurredAt: Date;
  actorUserId: string | null;
  actorRoles: string[];
  resourceType: string;
  resourceId: string | null;
  action: string;
  before: Valeurs | null;
  after: Valeurs | null;
  sensitiveFields: string[];
  reason: string | null;
  ipAddress: string | null;
  traceId: string | null;
}

@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Raccorde les événements d'authentification déjà posés (`HRP-013`
   * à `HRP-015`) au journal. Leurs points d'appel n'ont pas à le savoir.
   */
  onModuleInit(): void {
    registerAuditSink(async (event, details) => {
      await this.consignerDetache({
        resourceType: details.target?.type ?? 'authentification',
        resourceId: details.target?.id ?? null,
        action: event,
        tenantId: details.tenantId ?? null,
        actorUserId: details.userId ?? null,
        reason: details.reason ?? details.outcome ?? null,
      });
    });
  }

  async onModuleDestroy(): Promise<void> {
    registerAuditSink(undefined);
    await flushAuditEvents();
  }

  /**
   * Consigne un acte, **dans la transaction de l'opération métier**.
   *
   * @param client client de transaction. Omis, l'entrée est écrite seule — ce
   *   qui ne convient qu'aux actes sans transaction (consultation, export).
   */
  async consigner(entree: EntreeAudit, client: ClientAudit = this.prisma.db): Promise<void> {
    await client.journalAudit.create({
      data: construireLigne(entree, contexteAuditCourant()),
    });
  }

  /**
   * Consigne **plusieurs faits d'un même geste**, dans la transaction de
   * l'appelant (`HRP-086`).
   *
   * Un acte qui porte sur mille lignes — la clôture d'une campagne arrête
   * mille évaluations — laisse mille faits, un par dossier : c'est là qu'on
   * viendra les chercher, et une entrée unique portant mille identifiants ne
   * se retrouverait sur le dossier de personne. Les écrire une par une
   * aurait fait de la trace le coût de l'opération.
   *
   * La table reste en **ajout seul** (`HRP-026`) : `createMany` n'écrit rien
   * de plus que `create`, il écrit la même chose en une fois.
   */
  async consignerPlusieurs(
    entrees: readonly EntreeAudit[],
    client: ClientAudit = this.prisma.db,
  ): Promise<void> {
    if (entrees.length === 0) return;
    const contexte = contexteAuditCourant();
    await client.journalAudit.createMany({
      data: entrees.map((entree) => construireLigne(entree, contexte)),
    });
  }

  /**
   * Consigne un fait **hors** de toute transaction et hors portée tenant.
   *
   * Réservé à ce qui survient avant qu'une entreprise soit en portée — échec
   * de connexion, acte d'un compte opérateur — ou à ce qui doit survivre à
   * l'annulation de l'opération, comme un refus d'accès. N'échoue jamais.
   */
  async consignerDetache(entree: EntreeAudit): Promise<void> {
    await this.prisma.auditStore(construireLigne(entree, contexteAuditCourant()));
  }

  /**
   * Relit le journal de l'entreprise en portée, du plus récent au plus ancien.
   *
   * Les champs sensibles sont masqués selon les droits du lecteur (`CA-3`).
   * `droits` omis : tout est masqué — le refus par défaut vaut ici comme
   * ailleurs (`HRP-017`). L'écran et sa permission `securite.journal.consulter`
   * sont l'affaire de `HRP-027` ; ce service ne décide que du contenu rendu.
   */
  async rechercher(
    filtre: FiltreAudit,
    pagination: PaginationQuery,
    droits?: EffectiveRights,
  ): Promise<Paginated<EntreeAuditLue>> {
    const where = {
      ...(filtre.depuis || filtre.jusqua
        ? {
            occurredAt: {
              ...(filtre.depuis ? { gte: filtre.depuis } : {}),
              ...(filtre.jusqua ? { lt: filtre.jusqua } : {}),
            },
          }
        : {}),

      ...(filtre.resourceType ? { resourceType: filtre.resourceType } : {}),
      ...(filtre.resourceId ? { resourceId: filtre.resourceId } : {}),
      ...(filtre.action ? { action: filtre.action } : {}),
      // Le filtre demandé et la restriction de portée se **cumulent** : un
      // auditeur restreint qui cherche les actes de quelqu'un d'autre ne doit
      // pas récupérer les siens à la place.
      ...(filtre.actorUserId || filtre.acteursAutorises
        ? {
            actorUserId: {
              ...(filtre.actorUserId ? { equals: filtre.actorUserId } : {}),
              ...(filtre.acteursAutorises ? { in: [...filtre.acteursAutorises] } : {}),
            },
          }
        : {}),
    };

    // Les deux requêtes dans la même transaction : sans cela, une écriture
    // concurrente rendrait un total qui ne correspond plus à la page affichée.
    const [lignes, total] = await this.prisma.db.$transaction([
      this.prisma.db.journalAudit.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        ...toSkipTake(pagination),
      }),
      this.prisma.db.journalAudit.count({ where }),
    ]);

    const entrees = lignes.map((ligne) =>
      masquerEntree(
        {
          ...ligne,
          before: (ligne.before ?? null) as Valeurs | null,
          after: (ligne.after ?? null) as Valeurs | null,
        },
        droits,
      ),
    );

    return paginate(entrees, total, pagination);
  }

  /** Auteurs, types de ressource et actions présents au journal. */
  async filtresDisponibles(
    restriction: Pick<FiltreAudit, 'acteursAutorises'>,
  ): Promise<AuditFiltresResponse> {
    const where = restriction.acteursAutorises
      ? { actorUserId: { in: [...restriction.acteursAutorises] } }
      : {};
    const [auteurs, types, actions] = await Promise.all([
      this.prisma.db.journalAudit.groupBy({ by: ['actorUserId'], where }),
      this.prisma.db.journalAudit.groupBy({ by: ['resourceType'], where }),
      this.prisma.db.journalAudit.groupBy({ by: ['action'], where }),
    ]);
    const ids = auteurs.flatMap(({ actorUserId }) => (actorUserId === null ? [] : [actorUserId]));

    // Hors portée d'autorisation : la restriction ci-dessus a déjà choisi les
    // auteurs, et il n'en sort qu'un nom.
    const [comptes, dossiers] = await runWithoutAuthzScope(async () =>
      Promise.all([
        this.prisma.db.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, email: true },
        }),
        this.prisma.db.employee.findMany({
          where: { userId: { in: ids } },
          select: { userId: true, firstName: true, lastName: true },
        }),
      ]),
    );
    const noms = new Map(dossiers.map((d) => [d.userId, `${d.firstName} ${d.lastName}`]));
    const parOrdre = (a: string, b: string): number => a.localeCompare(b, 'fr');

    return {
      acteurs: comptes
        .map(({ id, email }) => ({ id, nom: noms.get(id) ?? email }))
        .sort((a, b) => parOrdre(a.nom, b.nom)),
      typesRessource: types.map(({ resourceType }) => resourceType).sort(parOrdre),
      actions: actions.map(({ action }) => action).sort(parOrdre),
    };
  }
}

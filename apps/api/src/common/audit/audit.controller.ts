import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  auditQuerySchema,
  type AuditEntryResponse,
  type AuditFiltresResponse,
  type AuditQueryInput,
  type Paginated,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../../authz/permission.decorator';
import { zodPipe } from '../pipes/zod-validation.pipe';
import { AUDIT_ACTIONS } from './audit-entry';
import { AuditService, type FiltreAudit } from './audit.service';

/**
 * Lecture du journal d'audit (HRP-027).
 *
 * Un seul endpoint, en lecture seule — et c'est tout ce qu'il y aura jamais :
 * l'absence de route d'écriture est le premier des trois niveaux
 * d'immuabilité du journal (`HRP-026`, CA-2).
 */
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /**
   * Journal de l'entreprise, du plus récent au plus ancien.
   *
   * Les valeurs sensibles sont masquées selon les droits du lecteur, à la
   * lecture et non à l'écriture (`CA-4` de `HRP-026`) : la clé reste visible,
   * seule la valeur disparaît.
   */
  @Get()
  @RequierePermission(PERMISSIONS.SECURITE_JOURNAL_CONSULTER)
  async lister(
    @Query(zodPipe(auditQuerySchema)) query: AuditQueryInput,
    @Req() request: Request,
  ): Promise<Paginated<AuditEntryResponse>> {
    const acteur = request.auth;

    const filtre: FiltreAudit = {
      ...(query.depuis ? { depuis: query.depuis } : {}),
      ...(query.jusqua ? { jusqua: query.jusqua } : {}),
      ...(query.acteur ? { actorUserId: query.acteur } : {}),
      ...(query.typeRessource ? { resourceType: query.typeRessource } : {}),
      ...(query.idRessource ? { resourceId: query.idRessource } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...this.restrictionDePortee(request),
    };

    const page = await this.audit.rechercher(
      filtre,
      { page: query.page, pageSize: query.pageSize },
      acteur?.rights,
    );

    // « La consultation du journal est elle-même auditée » : un journal dont
    // personne ne sait qui l'a lu protège mal les données qu'il décrit. Hors
    // transaction — la lecture n'en ouvre aucune — et sans attendre, pour ne
    // pas faire payer l'écriture à l'affichage.
    void this.audit.consignerDetache({
      resourceType: 'journal_audit',
      action: AUDIT_ACTIONS.CONSULTER,
      after: {
        filtres: Object.keys(query).filter(
          (cle) => cle !== 'page' && cle !== 'pageSize',
        ) as string[],
        resultats: page.total,
      },
    });

    return {
      ...page,
      items: page.items.map(enReponse),
    };
  }

  /**
   * Les valeurs présentes au journal, sous la **même restriction** que la
   * liste : proposer un auteur dont on ne peut lire aucune ligne dirait qu'il
   * a agi. Rien n'est consigné — aucune entrée n'est montrée.
   */
  @Get('filtres')
  @RequierePermission(PERMISSIONS.SECURITE_JOURNAL_CONSULTER)
  async filtres(@Req() request: Request): Promise<AuditFiltresResponse> {
    return this.audit.filtresDisponibles(this.restrictionDePortee(request));
  }

  /**
   * Restriction de portée du lecteur (`CA-3`).
   *
   * Portée « entreprise » : rien à ajouter, le filtre de tenant suffit — c'est
   * le cas de l'Administrateur et de l'Auditeur par défaut.
   *
   * Portée plus étroite : le lecteur ne voit que **ses propres** événements.
   * La forme complète — « les événements des employés de son périmètre » —
   * suppose de relier une entrée d'audit à un employé, donc les tables RH de
   * `HRP-032` ; en attendant, restreindre à soi est la seule réponse qui ne
   * montre rien de trop.
   */
  private restrictionDePortee(request: Request): Pick<FiltreAudit, 'acteursAutorises'> {
    const condition = request.authz?.condition;
    if (!condition || condition.kind === 'tous') return {};

    return { acteursAutorises: request.auth ? [request.auth.userId] : [] };
  }
}

function enReponse(entree: {
  id: string;
  occurredAt: Date;
  actorUserId: string | null;
  actorRoles: string[];
  resourceType: string;
  resourceId: string | null;
  action: string;
  before: unknown;
  after: unknown;
  sensitiveFields: string[];
  reason: string | null;
  ipAddress: string | null;
  traceId: string | null;
}): AuditEntryResponse {
  return {
    id: entree.id,
    occurredAt: entree.occurredAt.toISOString(),
    actorUserId: entree.actorUserId,
    actorRoles: entree.actorRoles,
    resourceType: entree.resourceType,
    resourceId: entree.resourceId,
    action: entree.action,
    before: (entree.before ?? null) as Record<string, unknown> | null,
    after: (entree.after ?? null) as Record<string, unknown> | null,
    sensitiveFields: entree.sensitiveFields,
    reason: entree.reason,
    ipAddress: entree.ipAddress,
    traceId: entree.traceId,
  };
}

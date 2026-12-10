import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  PERMISSIONS,
  arbreQuerySchema,
  exportOrganigrammeSchema,
  type ApercuExportOrganigramme,
  type ExportOrganigrammeQuery,
  idEmployeSchema,
  organigrammeQuerySchema,
  type Arbre,
  type ArbreQuery,
  type CheminHierarchique,
  type FicheOrganigramme,
  type OrganigrammeQuery,
  type Paginated,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { OrganigrammeExportService } from './export-organigramme/organigramme-export.service';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { OrganigrammeService } from './organigramme.service';

/**
 * Organigramme — vue tableau, écran `EMP-ORG-001` (HRP-049).
 *
 * `organisation.organigramme.consulter`, que le rôle Employé implicite accorde
 * à tous : lire l'organisation de son entreprise n'est pas un privilège. Ce
 * que cela n'ouvre pas est aussi clair — ni coordonnées, ni salaire, ni
 * matricule : la projection s'en charge (`CA-6`).
 *
 * `RG-ORG-02` veut que la vue arbre (`HRP-050`) lise la même source et
 * applique le même contrôle : elle entrera dans ce contrôleur, pas à côté.
 */
@Controller('organigramme')
export class OrganigrammeController {
  constructor(
    private readonly organigramme: OrganigrammeService,
    private readonly exports: OrganigrammeExportService,
    private readonly audit: AuditService,
  ) {}

  @Get('tableau')
  @RequierePermission(PERMISSIONS.ORGANISATION_ORGANIGRAMME_CONSULTER)
  async tableau(
    @Query(zodPipe(organigrammeQuerySchema)) query: OrganigrammeQuery,
  ): Promise<Paginated<FicheOrganigramme>> {
    return this.organigramme.tableau(query);
  }

  /**
   * Un niveau d'arbre (`CA-1`, `CA-2`).
   *
   * Sans `racine`, **toutes les racines** — les employés sans manager
   * (`RG-ORG-03`). Avec, la branche demandée : c'est ainsi que le dépliage
   * charge à la demande plutôt que de tout descendre d'un coup.
   */
  @Get('arbre')
  @RequierePermission(PERMISSIONS.ORGANISATION_ORGANIGRAMME_CONSULTER)
  async arbre(@Query(zodPipe(arbreQuerySchema)) query: ArbreQuery): Promise<Arbre> {
    return this.organigramme.arbre(query);
  }

  /**
   * Le chemin hiérarchique d'une personne (`HRP-051`, CA-1 et CA-4).
   *
   * Rend la chaîne **et** l'arbre réduit à ce chemin : l'écran déplie et met
   * en évidence sans redemander branche par branche, et sans faire descendre
   * l'organisation entière.
   */
  @Get('chemin/:employeId')
  @RequierePermission(PERMISSIONS.ORGANISATION_ORGANIGRAMME_CONSULTER)
  async chemin(
    @Param('employeId', zodPipe(idEmployeSchema)) employeId: string,
  ): Promise<CheminHierarchique> {
    return this.organigramme.chemin(employeId);
  }

  /**
   * `HRP-128`, `CA-3` — ce que produira l'export, avant de le produire :
   * combien de personnes, sur combien de pages, et si la page unique sera
   * lisible. Ne produit aucun fichier, donc ne consigne rien.
   *
   * `apercu-export` et non `export/apercu` : un segment `export` est ce que
   * le filet de `HRP-101` appelle un export, et l'aperçu consommerait alors
   * le quota de téléchargement de celui qui hésite.
   */
  @Get('apercu-export')
  @RequierePermission(PERMISSIONS.ORGANISATION_ORGANIGRAMME_EXPORTER)
  async apercuExport(
    @Query(zodPipe(exportOrganigrammeSchema)) query: ExportOrganigrammeQuery,
  ): Promise<ApercuExportOrganigramme> {
    return this.exports.apercu(query);
  }

  /**
   * `HRP-128` — l'arbre en PDF (paginé, vectoriel) ou en SVG, que l'écran
   * pixellise en PNG.
   *
   * Le fichier est composé **avant** d'être envoyé, à l'inverse du CSV de
   * l'annuaire qui part en flux : un PDF porte sa table de positions à la
   * fin, il n'existe pas à moitié. La trace est donc écrite **entre les
   * deux** — après la composition, quand le nombre de personnes est réel,
   * et avant l'envoi, pour qu'un échec d'écriture au journal n'en laisse
   * sortir aucun (`HRP-042`, `CA-7`). Le refus, lui, part au journal par la
   * garde, la permission étant déclarée sensible (`CA-4`, `TST-027`).
   */
  @Get('export')
  @RequierePermission(PERMISSIONS.ORGANISATION_ORGANIGRAMME_EXPORTER)
  @LimiteExport()
  async exporter(
    @Query(zodPipe(exportOrganigrammeSchema)) query: ExportOrganigrammeQuery,
    @Res() reponse: Response,
  ): Promise<void> {
    const fichier = await this.exports.produire(query);

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.ORGANIGRAMME,
      action: AUDIT_ACTIONS.EXPORTER,
      after: {
        format: query.format,
        miseEnPage: fichier.apercu.pageUnique ? 'PAGE_UNIQUE' : 'PAGINEE',
        perimetre: query.racine !== undefined ? 'BRANCHE' : 'COMPLET',
        racineId: query.racine ?? null,
        profondeur: query.profondeur ?? null,
        personnes: fichier.apercu.personnes,
        pages: fichier.apercu.pages,
      },
      reason: 'export de l’organigramme',
    });

    reponse.setHeader('Content-Type', fichier.type);
    reponse.setHeader('Content-Disposition', `attachment; filename="${fichier.nomFichier}"`);
    reponse.setHeader('Cache-Control', 'no-store');
    reponse.end(fichier.contenu);
  }
}

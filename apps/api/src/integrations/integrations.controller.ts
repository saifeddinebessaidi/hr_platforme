import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import {
  PERMISSIONS,
  creerJetonServiceSchema,
  exportPaieSchema,
  fluxPaieSchema,
  periodePaieSchema,
  type ApercuExportPaie,
  type CreerJetonServiceInput,
  type ExportPaie,
  type ExportPaieInput,
  type FluxPaie,
  type FluxPaieInput,
  type JetonServiceCree,
  type JetonServiceVue,
  type PeriodePaieInput,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { AppelServiceInterceptor } from './appel-service.interceptor';
import { csvPaie, nomFichierPaie } from './csv-paie';
import { ElementsPaieService } from './elements-paie.service';
import { AppelDeService, SEGMENT_SERVICE } from './jeton-service';
import { JetonsServiceService } from './jetons-service.service';

const idSchema = z.string().uuid();

/** Un matricule tel que le dossier le porte (`HRP-036`) : jamais un identifiant interne. */
const matriculeSchema = z.string().trim().min(1).max(32);

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

/**
 * Les jetons de service de l'entreprise (`HRP-134`, `CA-2`). Une permission
 * pour les trois gestes : lister ce qui est ouvert, ouvrir, fermer sont le
 * même réglage de sécurité, et la lecture seule n'aurait rien à montrer
 * qu'un auditeur ne lise déjà au journal.
 */
@Controller('administration/jetons-service')
export class JetonsServiceController {
  constructor(private readonly jetons: JetonsServiceService) {}

  @Get()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER)
  async lister(): Promise<JetonServiceVue[]> {
    return this.jetons.lister();
  }

  /** `CA-2` — la seule réponse qui porte la valeur du jeton. */
  @Post()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER)
  async emettre(
    @Body(zodPipe(creerJetonServiceSchema)) corps: CreerJetonServiceInput,
    @Req() requete: Request,
    @Res({ passthrough: true }) reponse: Response,
  ): Promise<JetonServiceCree> {
    // La valeur ne doit séjourner dans aucun cache intermédiaire.
    reponse.setHeader('Cache-Control', 'no-store');
    return this.jetons.emettre(corps, acteur(requete));
  }

  @Post(':id/revoquer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER)
  async revoquer(@Param('id') id: string, @Req() requete: Request): Promise<JetonServiceVue> {
    const parse = idSchema.safeParse(id);
    if (!parse.success) throw ApiException.notFound('Service token');
    return this.jetons.revoquer(parse.data, acteur(requete));
  }
}

/**
 * L'export de paie à l'écran (`HRP-134`, `CA-1`) — le geste du responsable
 * RH, **sous sa portée** : un responsable d'un site exporte son site.
 */
@Controller('paie')
export class PaieController {
  constructor(
    private readonly elements: ElementsPaieService,
    private readonly audit: AuditService,
  ) {}

  /** Ce que l'export contiendrait — des compteurs, pour décider avant de télécharger. */
  @Get('apercu')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_PAIE_EXPORTER)
  async apercu(
    @Query(zodPipe(periodePaieSchema)) periode: PeriodePaieInput,
    @Req() requete: Request,
  ): Promise<ApercuExportPaie> {
    return this.elements.apercu(periode, requete.auth?.modulesActifs ?? []);
  }

  /**
   * La trace est écrite **avant** l'envoi (`HRP-042`) : un fichier sans
   * trace n'existe pas. Elle porte la période, le volume et les colonnes,
   * jamais les lignes.
   */
  @Get('export')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_PAIE_EXPORTER)
  @LimiteExport()
  async exporter(
    @Query(zodPipe(exportPaieSchema)) filtre: ExportPaieInput,
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const contenu = await this.elements.periode(
      { du: filtre.du, au: filtre.au },
      requete.auth?.modulesActifs ?? [],
    );

    await this.audit.consigner({
      action: AUDIT_ACTIONS.EXPORTER,
      resourceType: AUDIT_RESOURCES.ELEMENTS_PAIE,
      resourceId: `${filtre.du}_${filtre.au}`,
      actorUserId: acteur(requete),
      after: {
        du: filtre.du,
        au: filtre.au,
        format: filtre.format,
        lignes: contenu.elements.length,
        corrections: contenu.elements.filter((e) => e.sens === 'CORRECTION').length,
        domainesFermes: contenu.domainesFermes,
      },
      reason: 'export des éléments de paie',
    });

    envoyer(reponse, contenu, filtre.format);
  }
}

/**
 * L'API de service (`HRP-134`) — **en lecture seule par construction** :
 * trois `GET`, et le middleware refuse toute autre méthode sous ce préfixe
 * (`CA-8`). Ouverte au seul périmètre `paie.lecture` (`CA-3`), à l'entreprise
 * du jeton (`CA-5`), limitée et tracée par l'intercepteur (`CA-6`, `CA-9`).
 */
@Controller(`${SEGMENT_SERVICE}/paie`)
@AppelDeService('paie.lecture')
@UseInterceptors(AppelServiceInterceptor)
export class ServicePaieController {
  constructor(private readonly elements: ElementsPaieService) {}

  /** `CA-1`, `CA-7` — les éléments enregistrés dans la période, corrections comprises. */
  @Get('elements')
  async elementsDeLaPeriode(
    @Query(zodPipe(exportPaieSchema)) filtre: ExportPaieInput,
    @Req() requete: Request,
    @Res({ passthrough: true }) reponse: Response,
  ): Promise<ExportPaie | string> {
    const contenu = await this.elements.periode(
      { du: filtre.du, au: filtre.au },
      requete.service?.modulesActifs ?? [],
    );
    requete.volumeService = contenu.elements.length;
    return rendu(reponse, contenu, filtre.format);
  }

  /** `CA-5` — un matricule d'une autre entreprise n'existe pas ici : 404. */
  @Get('employes/:matricule/elements')
  async elementsDUnEmploye(
    @Param('matricule') brut: string,
    @Query(zodPipe(periodePaieSchema)) periode: PeriodePaieInput,
    @Req() requete: Request,
  ): Promise<ExportPaie> {
    const matricule = matriculeSchema.safeParse(brut);
    if (!matricule.success) throw ApiException.notFound('Employee');
    const contenu = await this.elements.periode(
      periode,
      requete.service?.modulesActifs ?? [],
      matricule.data,
    );
    requete.volumeService = contenu.elements.length;
    return contenu;
  }

  /** Les événements depuis le dernier curseur — ce qu'un webhook aurait poussé. */
  @Get('flux')
  async flux(
    @Query(zodPipe(fluxPaieSchema)) filtre: FluxPaieInput,
    @Req() requete: Request,
  ): Promise<FluxPaie> {
    const page = await this.elements.flux(
      filtre.apres,
      filtre.limite,
      requete.service?.modulesActifs ?? [],
    );
    requete.volumeService = page.elements.length;
    return page;
  }
}

function enTetes(reponse: Response, contenu: ExportPaie, format: 'csv' | 'json'): void {
  reponse.setHeader('Cache-Control', 'no-store');
  reponse.setHeader('X-Domaines-Fermes', contenu.domainesFermes.join(',') || '-');
  reponse.setHeader(
    'Content-Disposition',
    `attachment; filename="${nomFichierPaie(contenu, format)}"`,
  );
}

function rendu(
  reponse: Response,
  contenu: ExportPaie,
  format: 'csv' | 'json',
): ExportPaie | string {
  if (format === 'json') return contenu;
  enTetes(reponse, contenu, format);
  reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
  return csvPaie(contenu);
}

function envoyer(reponse: Response, contenu: ExportPaie, format: 'csv' | 'json'): void {
  enTetes(reponse, contenu, format);
  if (format === 'json') {
    reponse.setHeader('Content-Type', 'application/json; charset=utf-8');
    reponse.send(JSON.stringify(contenu));
    return;
  }
  reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
  reponse.send(csvPaie(contenu));
}

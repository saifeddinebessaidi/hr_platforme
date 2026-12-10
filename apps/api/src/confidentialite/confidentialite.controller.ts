import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  anonymisationSchema,
  creationDemandeSchema,
  majDemandeSchema,
  majRetentionSchema,
  type ApercuAnonymisation,
  type CreationDemande,
  type DemandeAcces,
  type DemandeAnonymisation,
  type LigneRapportRetention,
  type MajDemande,
  type MajRetention,
  type PolitiqueComplete,
  type RapportRetention,
  type ResumeExportPersonnel,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../common/rate-limit/limite-debit.decorator';
import { AnonymisationService } from './anonymisation.service';
import { DemandesService } from './demandes.service';
import { ExportPersonnelService } from './export-personnel.service';
import { RetentionService } from './retention.service';

/**
 * Données et confidentialité — écran `CFG-PRV-001` (`HRP-099`, `NFR-CMP-01`).
 *
 * **Deux permissions et non une**, comme la structure (`HRP-034`), les
 * grilles (`HRP-077`) et les circuits (`HRP-067`) : `consulter` ouvre
 * l'écran — un auditeur relit les durées et le registre sans y toucher —,
 * `configurer` autorise à régler une durée et à tenir le registre. C'est ce
 * qui rend la lecture seule possible sans la bricoler à l'affichage.
 *
 * **Ni l'une ni l'autre n'ouvre l'export ou l'anonymisation.** Ces deux
 * gestes portent sur **un dossier** et déclarent donc des permissions du
 * domaine `employes`, où la portée les découpe : un responsable de site
 * répond aux demandes de son site. Rangées sous `administration`, elles
 * auraient porté une portée d'administration, c'est-à-dire aucune.
 *
 * **L'export part de la demande enregistrée et de rien d'autre.** Il n'existe
 * pas d'endpoint qui prendrait un identifiant d'employé : c'est la demande
 * qui fixe le périmètre, ce qui fait d'un coup que `CA-2` et `CA-6` ne
 * peuvent pas diverger — aucun export ne sort sans ligne au registre.
 */
@Controller('confidentialite')
export class ConfidentialiteController {
  constructor(
    private readonly retention: RetentionService,
    private readonly demandes: DemandesService,
    private readonly exports: ExportPersonnelService,
  ) {}

  // -------------------------------------------------------------------------
  // Rétention — CA-1, CA-5
  // -------------------------------------------------------------------------

  /** Les six catégories, réglées ou non (`CA-1`). */
  @Get('retention')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async politique(): Promise<PolitiqueComplete> {
    return this.retention.politique();
  }

  /**
   * Ce qu'un passage ferait **aujourd'hui**, sans rien écrire.
   *
   * Déclaré en lecture et avant `retention/:rien` : rien ne se règle sans
   * aperçu (`HRP-057`, `HRP-098`), et une purge annoncée en nombre de lignes
   * est le seul moyen de voir qu'une durée a été saisie en mois là où on
   * pensait en années.
   */
  @Get('retention/apercu')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async apercuRetention(): Promise<RapportRetention> {
    return this.retention.apercu();
  }

  /** Les derniers passages, relus dans le journal (`CA-1`). */
  @Get('retention/passages')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async passages(): Promise<readonly RapportRetention[]> {
    return this.retention.passages();
  }

  /**
   * Ce qu'une durée **proposée** purgerait aujourd'hui (`HRP-057`, `HRP-098`).
   *
   * `POST` bien qu'il n'écrive rien, et sous la permission de **configurer** :
   * l'aperçu est une étape de l'écriture (`HRP-057`, même arbitrage), et il
   * révèle des volumes par catégorie.
   */
  @Post('retention/simuler')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async simulerRetention(
    @Body(zodPipe(majRetentionSchema)) maj: MajRetention,
  ): Promise<LigneRapportRetention> {
    return this.retention.simuler(maj);
  }

  /** Règle — ou débranche — une durée. */
  @Patch('retention')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async regler(
    @Body(zodPipe(majRetentionSchema)) maj: MajRetention,
    @Req() requete: Request,
  ): Promise<PolitiqueComplete> {
    return this.retention.regler(maj, requete.auth?.userId ?? null);
  }

  // -------------------------------------------------------------------------
  // Registre des demandes — CA-6
  // -------------------------------------------------------------------------

  @Get('demandes')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async registre(): Promise<readonly DemandeAcces[]> {
    return this.demandes.lister();
  }

  @Post('demandes')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async enregistrer(
    @Body(zodPipe(creationDemandeSchema)) entree: CreationDemande,
  ): Promise<DemandeAcces> {
    return this.demandes.creer(entree);
  }

  @Patch('demandes/:demandeId')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async traiter(
    @Param('demandeId') demandeId: string,
    @Body(zodPipe(majDemandeSchema)) maj: MajDemande,
  ): Promise<DemandeAcces> {
    return this.demandes.modifier(demandeId, maj);
  }

  /**
   * Produit l'export des données personnelles de la personne visée (`CA-2`).
   *
   * Déclare `employes.donnees.exporter` et non la permission de l'écran :
   * sortir tout le dossier d'une personne — coordonnées comprises — n'est pas
   * le même geste que relire un registre, et la portée du **dossier** doit
   * s'y appliquer.
   */
  @Post('demandes/:demandeId/export')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.EMPLOYES_DONNEES_EXPORTER)
  @LimiteExport()
  async exporter(@Param('demandeId') demandeId: string): Promise<ResumeExportPersonnel> {
    const employeId = await this.demandes.dossierDe(demandeId);
    return this.exports.produire(employeId, demandeId);
  }
}

/**
 * Anonymisation d'un dossier (`HRP-099`, `CA-3`, `CA-4`, `CA-7`).
 *
 * **Sous `/employes/:employeId/`** et non sous `/confidentialite/` : le geste
 * porte sur un dossier, et sa permission est portée comme les dossiers le
 * sont. Un dossier hors périmètre répond donc **404** sans qu'un filtre soit
 * écrit ici (`HRP-017`).
 */
@Controller('employes/:employeId/donnees')
export class DonneesEmployeController {
  constructor(private readonly anonymisation: AnonymisationService) {}

  /** Ce qui sera remplacé, ce qui restera, et le refus s'il y en a un. */
  @Get('anonymisation')
  @RequierePermission(PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER)
  async apercu(@Param('employeId') employeId: string): Promise<ApercuAnonymisation> {
    return this.anonymisation.apercu(employeId);
  }

  /** Le geste, confirmation à l'appui (`CA-4`). */
  @Post('anonymisation')
  @RequierePermission(PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER)
  async anonymiser(
    @Param('employeId') employeId: string,
    @Body(zodPipe(anonymisationSchema)) corps: DemandeAnonymisation,
  ): Promise<ApercuAnonymisation> {
    return this.anonymisation.anonymiser(employeId, corps.confirmation);
  }
}

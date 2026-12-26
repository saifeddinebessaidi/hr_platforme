import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import {
  PERMISSIONS,
  analyseImportSchema,
  correspondanceAutomatique,
  lancerImportSchema,
  type AnalyseImportInput,
  type Correspondance,
  type CorrespondanceEnregistree,
  type LancerImportInput,
  type LigneApercu,
  type RapportImport,
} from '@hrp/shared';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ImportsService, type ResultatImport } from './imports.service';
import { CorrespondancesService } from './correspondances.service';

/**
 * Import en masse des employés (HRP-047).
 *
 * **Deux endpoints et deux gestes distincts**, et c'est le cœur de
 * `TST-030` : l'analyse ne laisse aucune trace et peut être rejouée autant de
 * fois qu'il le faut ; l'import écrit, en une transaction, et refuse de
 * commencer si le rapport porte la moindre erreur.
 *
 * La même permission les ouvre — `employes.fiche.creer` : importer, c'est
 * créer des dossiers, en nombre.
 */

/** Corps d'enregistrement d'une correspondance : champ → index de colonne. */
function correspondanceSchema() {
  return z.object({ correspondance: z.record(z.string(), z.int().min(0)) });
}

@Controller('imports/employes')
export class ImportsController {
  constructor(
    private readonly imports: ImportsService,
    private readonly correspondances: CorrespondancesService,
  ) {}

  /**
   * Analyse un fichier **sans rien écrire** (`CA-1`).
   *
   * Rend aussi la correspondance retenue : l'écran la montre, l'utilisateur la
   * corrige, et la renvoie telle quelle au second appel.
   */
  @Post('analyse')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async analyser(@Body(zodPipe(analyseImportSchema)) body: AnalyseImportInput): Promise<{
    rapport: RapportImport;
    entetes: string[];
    correspondance: Correspondance;
    apercu: LigneApercu[];
  }> {
    const contenu = Buffer.from(body.contenuBase64, 'base64');
    const enregistree = await this.correspondances.lire();
    const choisie = body.correspondance ?? enregistree.correspondance;

    const { rapport, entetes, apercu } = await this.imports.analyser(
      contenu,
      Object.keys(choisie).length > 0 ? choisie : undefined,
    );

    return {
      rapport,
      entetes,
      apercu,
      correspondance:
        Object.keys(choisie).length > 0 ? choisie : correspondanceAutomatique(entetes),
    };
  }

  /** Écrit le lot, ou rien (`CA-2`, `TST-030`). */
  @Post()
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async importer(
    @Body(zodPipe(lancerImportSchema)) body: LancerImportInput,
  ): Promise<ResultatImport> {
    return this.imports.importer(
      Buffer.from(body.contenuBase64, 'base64'),
      body.options,
      body.nomFichier,
      body.correspondance,
    );
  }

  /** La correspondance enregistrée, pour ne pas la refaire (`CA-5`). */
  @Get('correspondance')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async lireLaCorrespondance(): Promise<CorrespondanceEnregistree> {
    return this.correspondances.lire();
  }

  @Put('correspondance')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async enregistrerLaCorrespondance(
    @Body(zodPipe(correspondanceSchema())) body: { correspondance: Correspondance },
  ): Promise<CorrespondanceEnregistree> {
    return this.correspondances.enregistrer(body.correspondance);
  }
}

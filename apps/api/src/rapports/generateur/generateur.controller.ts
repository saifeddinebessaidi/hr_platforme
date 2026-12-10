import { Body, Controller, Get, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  CSV_BOM,
  PERMISSIONS,
  calculRapportEnregistreSchema,
  calculRapportSchema,
  estimationRapportSchema,
  ligneCsv,
  partagesRapportSchema,
  rapportComposeSchema,
  type CalculRapport,
  type DefinitionRapport,
  type DestinatairePartage,
  type DomaineCatalogue,
  type EffectiveRights,
  type EstimationRapport,
  type ExecutionRapportVue,
  type PartagesRapport,
  type PorteRapport,
  type RapportCalcule,
  type RapportComposeVue,
  type RapportsComposes,
  type ReponseCalculRapport,
  type SaisieRapportCompose,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { zodPipe } from '../../common/pipes/zod-validation.pipe';
import { LimiteExport } from '../../common/rate-limit/limite-debit.decorator';
import { entetesCsvRapport, lignesCsvRapport, nomFichierRapportCompose } from './csv-rapport';
import { GenerateurRapportsService } from './generateur.service';
import { RapportsComposesService } from './rapports-composes.service';

const identifiant = zodPipe(z.uuid());
const confirmationQuery = zodPipe(
  z.object({ confirmation: z.enum(['true', 'false']).optional() }).strict(),
);

/**
 * Le générateur de rapports, par la porte RH (`HRP-132`, `EXI-REP-04`).
 *
 * **Deux portes, un moteur** (`HRP-095`, même raison) : un endpoint déclare
 * exactement une permission (`HRP-017`), le responsable RH lit par
 * `rapports.rh.consulter`, le manager par `rapports.equipe.consulter`, et la
 * portée de la permission déclarée **est** le périmètre — l'extension
 * `authz-scope` la pose sur chaque dossier lu, axes compris. `CA-3` n'a donc
 * pas une ligne de code à lui : le même rapport partagé, ouvert par l'autre
 * porte, est recalculé sur un autre périmètre parce que la requête est
 * partie d'ailleurs.
 *
 * **Le calcul est un `POST`** : il peut créer une exécution différée
 * (`CA-6`), et aucune mutation ne passe par un `GET` (`HRP-101`). Il ne
 * laisse aucune trace d'audit — composer revient à poser au tableau de bord
 * plusieurs questions à la fois, ce qui ne se consigne pas non plus.
 *
 * **Les routes littérales précèdent `:id`** : Nest les essaie dans l'ordre
 * de déclaration (`HRP-096`, même précaution).
 */
@Controller('rapports/composes')
export class GenerateurRhController {
  constructor(
    private readonly generateur: GenerateurRapportsService,
    private readonly rapports: RapportsComposesService,
  ) {}

  /** `CA-1` — domaines, indicateurs et dimensions compatibles, filtrés par les droits. */
  @Get('catalogue')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  catalogue(@Req() requete: Request): readonly DomaineCatalogue[] {
    return this.generateur.catalogue(droitsDe(requete));
  }

  @Get()
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async lister(@Req() requete: Request): Promise<RapportsComposes> {
    return this.rapports.lister(acteur(requete), droitsDe(requete), PORTE);
  }

  /** `CA-6` — l'estimation précède l'exécution. */
  @Post('estimer')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async estimer(
    @Body(zodPipe(estimationRapportSchema)) corps: { definition: DefinitionRapport },
    @Req() requete: Request,
  ): Promise<EstimationRapport> {
    return this.generateur.estimer(corps.definition, droitsDe(requete));
  }

  /** Une composition non enregistrée. */
  @Post('calculer')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async calculer(
    @Body(zodPipe(calculRapportSchema)) corps: CalculRapport,
    @Req() requete: Request,
  ): Promise<ReponseCalculRapport> {
    return this.generateur.calculer(corps.definition, PORTE, droitsDe(requete), {
      confirmation: corps.confirmation === true,
      rapportId: null,
      demandeurId: acteur(requete),
    });
  }

  @Get('executions/:id')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async execution(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<ExecutionRapportVue> {
    return this.generateur.execution(id, acteur(requete), PORTE);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async lire(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.lire(id, acteur(requete), droitsDe(requete));
  }

  /** `CA-3` — un rapport enregistré se recalcule à chaque ouverture, sur le périmètre de qui l'ouvre. */
  @Post(':id/calculer')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async calculerEnregistre(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(calculRapportEnregistreSchema)) corps: { confirmation?: boolean },
    @Req() requete: Request,
  ): Promise<ReponseCalculRapport> {
    return calculerEnregistre(this.rapports, this.generateur, id, PORTE, corps, requete);
  }
}

const PORTE: PorteRapport = 'RH';

/**
 * La même lecture, pour la population des managers (`CA-3`) — mêmes
 * services, seule la permission déclarée change, et avec elle la portée.
 */
@Controller('rapports/equipe/composes')
export class GenerateurEquipeController {
  constructor(
    private readonly generateur: GenerateurRapportsService,
    private readonly rapports: RapportsComposesService,
  ) {}

  @Get('catalogue')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  catalogue(@Req() requete: Request): readonly DomaineCatalogue[] {
    return this.generateur.catalogue(droitsDe(requete));
  }

  @Get()
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async lister(@Req() requete: Request): Promise<RapportsComposes> {
    return this.rapports.lister(acteur(requete), droitsDe(requete), PORTE_EQUIPE);
  }

  @Post('estimer')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async estimer(
    @Body(zodPipe(estimationRapportSchema)) corps: { definition: DefinitionRapport },
    @Req() requete: Request,
  ): Promise<EstimationRapport> {
    return this.generateur.estimer(corps.definition, droitsDe(requete));
  }

  @Post('calculer')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async calculer(
    @Body(zodPipe(calculRapportSchema)) corps: CalculRapport,
    @Req() requete: Request,
  ): Promise<ReponseCalculRapport> {
    return this.generateur.calculer(corps.definition, PORTE_EQUIPE, droitsDe(requete), {
      confirmation: corps.confirmation === true,
      rapportId: null,
      demandeurId: acteur(requete),
    });
  }

  @Get('executions/:id')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async execution(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<ExecutionRapportVue> {
    return this.generateur.execution(id, acteur(requete), PORTE_EQUIPE);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async lire(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.lire(id, acteur(requete), droitsDe(requete));
  }

  @Post(':id/calculer')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async calculerEnregistre(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(calculRapportEnregistreSchema)) corps: { confirmation?: boolean },
    @Req() requete: Request,
  ): Promise<ReponseCalculRapport> {
    return calculerEnregistre(this.rapports, this.generateur, id, PORTE_EQUIPE, corps, requete);
  }
}

const PORTE_EQUIPE: PorteRapport = 'EQUIPE';

/**
 * Enregistrer, modifier, partager, archiver, reprendre (`HRP-132`).
 *
 * **Une permission propre** (`rapports.compose.gerer`), qui ne donne rien à
 * lire : chacun ouvre ensuite le rapport par sa porte (`CA-3`). Elle est
 * déclarée **après** le contrôleur de lecture dans le module, pour que
 * `GET :id` n'y capte aucune route littérale.
 */
@Controller('rapports/composes')
export class GestionRapportsComposesController {
  constructor(private readonly rapports: RapportsComposesService) {}

  @Post()
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async creer(
    @Body(zodPipe(rapportComposeSchema)) corps: SaisieRapportCompose,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.creer(corps, acteur(requete));
  }

  @Put(':id')
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async modifier(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(rapportComposeSchema)) corps: SaisieRapportCompose,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.modifier(id, corps, acteur(requete), droitsDe(requete));
  }

  /** Les comptes à qui partager, avec la porte de chacun. */
  @Get(':id/destinataires')
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async destinataires(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<readonly DestinatairePartage[]> {
    const rapport = await this.rapports.lire(id, acteur(requete), droitsDe(requete));
    return this.rapports.destinatairesEligibles(rapport.definition);
  }

  @Put(':id/partages')
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async partager(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(partagesRapportSchema)) corps: PartagesRapport,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.partager(id, corps, acteur(requete), droitsDe(requete));
  }

  @Post(':id/archiver')
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async archiver(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.archiver(id, acteur(requete), droitsDe(requete));
  }

  /** `CA-8` — le rapport d'un auteur parti. */
  @Post(':id/reprendre')
  @RequierePermission(PERMISSIONS.RAPPORTS_COMPOSE_GERER)
  async reprendre(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<RapportComposeVue> {
    return this.rapports.reprendre(id, acteur(requete), droitsDe(requete));
  }
}

/**
 * L'export d'un rapport composé (`CA-5`) — les règles de `HRP-097`, toutes :
 * permission **sensible** `rapports.rh.exporter` (refus consigné par la
 * garde, `HRP-042`), quota d'export partagé (`@LimiteExport`, `HRP-101`),
 * seuil de ré-identification déjà posé sur chaque cellule (`CA-4`),
 * neutralisation des formules (`ligneCsv`), trace **après l'écriture et
 * avant la fermeture**.
 *
 * **Pas d'export pour un manager** (`HRP-097`, même écart) : il n'existe pas
 * de `rapports.equipe.exporter`. Et **pas d'export d'une composition non
 * enregistrée** (écart assumé) : la trace se rattache à un rapport qu'on
 * peut nommer, ou à l'exécution qui l'a produit.
 */
@Controller('rapports/composes')
export class ExportRapportsComposesController {
  constructor(
    private readonly generateur: GenerateurRapportsService,
    private readonly rapports: RapportsComposesService,
    private readonly audit: AuditService,
  ) {}

  @Get('executions/:id/export')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_EXPORTER)
  @LimiteExport()
  async exporterExecution(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const { rapport, rapportId } = await this.generateur.resultatExportable(
      id,
      acteur(requete),
      droitsDe(requete),
    );
    await this.envoyer(reponse, rapport, rapportId, id);
  }

  @Get(':id/export')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_EXPORTER)
  @LimiteExport()
  async exporter(
    @Param('id', identifiant) id: string,
    @Query(confirmationQuery) query: { confirmation?: 'true' | 'false' },
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const droits = droitsDe(requete);
    // Préparé avant le premier octet : un refus doit pouvoir porter son code
    // (`HRP-097`, `CA-6`).
    const definition = await this.rapports.definitionPourCalcul(id, acteur(requete), droits);
    const rapport = await this.generateur.pourExport(
      definition,
      droits,
      query.confirmation === 'true',
    );
    await this.envoyer(reponse, rapport, id, null);
  }

  private async envoyer(
    reponse: Response,
    rapport: RapportCalcule,
    rapportId: string | null,
    executionId: string | null,
  ): Promise<void> {
    const lignes = lignesCsvRapport(rapport);
    reponse.setHeader('Content-Type', 'text/csv; charset=utf-8');
    reponse.setHeader(
      'Content-Disposition',
      `attachment; filename="${nomFichierRapportCompose(rapportId ?? executionId ?? 'adhoc')}"`,
    );
    reponse.write(CSV_BOM + ligneCsv(entetesCsvRapport(rapport)) + lignes.join(''));

    const { definition } = rapport;
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
      resourceId: rapportId,
      action: AUDIT_ACTIONS.EXPORTER,
      after: {
        lignes: lignes.length,
        indicateurs: rapport.indicateurs.map((i) => i.code),
        dimensions: [...definition.dimensions],
        granularite: definition.granularite,
        periodeDebut: definition.periode.debut,
        periodeFin: definition.periode.fin,
        departementId: definition.filtres.departementId ?? null,
        siteId: definition.filtres.siteId ?? null,
        gradeId:
          definition.filtres.gradeId === null ? 'SANS_GRADE' : (definition.filtres.gradeId ?? null),
        executionId,
        population: rapport.population,
      },
      reason: 'export CSV d’un rapport composé',
    });

    reponse.end();
  }
}

async function calculerEnregistre(
  rapports: RapportsComposesService,
  generateur: GenerateurRapportsService,
  id: string,
  porte: PorteRapport,
  corps: { confirmation?: boolean },
  requete: Request,
): Promise<ReponseCalculRapport> {
  const droits = droitsDe(requete);
  const lecteur = acteur(requete);
  const definition = await rapports.definitionPourCalcul(id, lecteur, droits);
  return generateur.calculer(definition, porte, droits, {
    confirmation: corps.confirmation === true,
    rapportId: id,
    demandeurId: lecteur,
  });
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

function droitsDe(requete: Request): EffectiveRights {
  const droits = requete.auth?.rights;
  if (!droits) throw ApiException.unauthenticated();
  return droits;
}

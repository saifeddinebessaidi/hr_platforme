import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  ajustementCalibrationSchema,
  creerSessionCalibrationSchema,
  decisionValidationSchema,
  idModeleSchema,
  inclureEvaluationSchema,
  parametresEvaluationSchema,
} from '@hrp/shared';
import type {
  AjustementCalibrationInput,
  CopieAValider,
  CreerSessionCalibrationInput,
  DecisionValidationInput,
  ParametresEvaluation,
  SessionCalibrationCreee,
  SessionCalibrationDetail,
  SessionCalibrationResume,
  ValidationAttendue,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { monDossierEventuel } from '../moi/mon-dossier';
import { PrismaService } from '../prisma/prisma.service';
import { CalibrationService, type Appelant } from './calibration.service';
import { ValidationN2Service, type DecisionValidation } from './validation-n2.service';

/**
 * Paramètres d'évaluation de l'entreprise (`HRP-135`, `CA-8`).
 *
 * **Deux permissions et non une** (`HRP-034`, `HRP-077`) : ceux de la
 * campagne — la lecture ouvre l'écran, `configurer` l'écriture.
 */
@Controller('performance/parametres')
export class ParametresEvaluationController {
  constructor(private readonly calibration: CalibrationService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER)
  async lire(): Promise<ParametresEvaluation> {
    return this.calibration.parametres();
  }

  @Put()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER)
  async modifier(
    @Body(zodPipe(parametresEvaluationSchema)) corps: ParametresEvaluation,
  ): Promise<ParametresEvaluation> {
    return this.calibration.modifierParametres(corps);
  }
}

/**
 * La validation N+2 (`HRP-135`, `CA-1`, `CA-2`) — **aucun paramètre ne
 * désigne la population** (`HRP-081`) : la relation vient de la session.
 */
@Controller('performance/validations')
export class ValidationsEvaluationController {
  constructor(private readonly validation: ValidationN2Service) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER)
  async file(@Req() requete: Request): Promise<ValidationAttendue[]> {
    return this.validation.file(requete);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER)
  async lire(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<CopieAValider> {
    return this.validation.lire(requete, id);
  }

  @Post(':id')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER)
  async decider(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(decisionValidationSchema)) corps: DecisionValidationInput,
  ): Promise<DecisionValidation> {
    return this.validation.decider(requete, id, corps);
  }
}

/**
 * Sessions de calibration, vue des RH (`HRP-135`, `CA-3` à `CA-7`).
 *
 * **Deux préfixes, deux permissions** (`HRP-017`, `HRP-124`) : les RH
 * animent toutes les sessions ; un manager n'ouvre que celles où il est
 * convié, en lecture seule (`CA-9`).
 */
@Controller('performance/calibration/sessions')
export class CalibrationController {
  constructor(
    private readonly calibration: CalibrationService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async lister(@Req() requete: Request): Promise<SessionCalibrationResume[]> {
    return this.calibration.lister(await appelant(this.prisma, requete), 'GERER');
  }

  @Post()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async creer(
    @Req() requete: Request,
    @Body(zodPipe(creerSessionCalibrationSchema)) corps: CreerSessionCalibrationInput,
  ): Promise<SessionCalibrationCreee> {
    return this.calibration.creer(await appelant(this.prisma, requete), corps);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async detail(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<SessionCalibrationDetail> {
    return this.calibration.detail(await appelant(this.prisma, requete), id, 'GERER');
  }

  @Post(':id/evaluations')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async inclure(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(inclureEvaluationSchema)) corps: { evaluationId: string },
  ): Promise<SessionCalibrationDetail> {
    return this.calibration.inclure(await appelant(this.prisma, requete), id, corps.evaluationId);
  }

  @Post(':id/ajustements')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async ajuster(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(ajustementCalibrationSchema)) corps: AjustementCalibrationInput,
  ): Promise<SessionCalibrationDetail> {
    return this.calibration.ajuster(await appelant(this.prisma, requete), id, corps);
  }

  @Post(':id/cloturer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_GERER)
  async cloturer(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<SessionCalibrationDetail> {
    return this.calibration.cloturer(await appelant(this.prisma, requete), id);
  }
}

/** Les sessions où l'on est convié (`CA-9`) — lecture seule, relation dans le `where`. */
@Controller('performance/calibration/mes-sessions')
export class MesCalibrationsController {
  constructor(
    private readonly calibration: CalibrationService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_PARTICIPER)
  async lister(@Req() requete: Request): Promise<SessionCalibrationResume[]> {
    return this.calibration.lister(await appelant(this.prisma, requete), 'PARTICIPER');
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_CALIBRATION_PARTICIPER)
  async detail(
    @Req() requete: Request,
    @Param('id', zodPipe(idModeleSchema)) id: string,
  ): Promise<SessionCalibrationDetail> {
    return this.calibration.detail(await appelant(this.prisma, requete), id, 'PARTICIPER');
  }
}

async function appelant(prisma: PrismaService, requete: Request): Promise<Appelant> {
  // La garde a déjà exigé une session : ce refus existe pour que le type ne
  // mente pas (`HRP-106`).
  const userId = requete.auth?.userId;
  if (!userId) throw ApiException.forbidden();
  return { userId, dossierId: await monDossierEventuel(prisma, requete) };
}

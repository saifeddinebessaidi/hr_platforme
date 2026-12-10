import {
  PERMISSIONS,
  saisirLignePlanificationSchema,
  type CampagnePlanification,
  type LignePlanificationPrime,
  type PlanificationPrime,
  type SaisirLignePlanificationInput,
  type SoumissionPlanificationPrime,
} from '@hrp/shared';
import { Body, Controller, Get, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { PlanificationPrimeService } from './planification.service';

const idSchema = z.string().uuid();

/**
 * Écran `REW-PLN-001` — planification des primes d'une équipe (HRP-121).
 *
 * **Toutes les routes déclarent `primes.recommandation.creer`**, lectures
 * comprises : elle désigne la population des managers (`HRP-065`,
 * `HRP-081`, `HRP-107`, même arbitrage), et c'est **sa portée** — l'équipe
 * directe — qui fait le tableau (`CA-5`). Une lecture déclarée en
 * `consulter` aurait servi aux RH le périmètre de toute l'entreprise sur un
 * écran de saisie qu'elles ne peuvent pas remplir.
 *
 * **La ligne se désigne par le dossier** (`PUT …/equipe/:employeId`), écart
 * assumé avec la spécification qui prévoyait `PATCH /primes/recommandations/:id` :
 * tant que rien n'est saisi, il n'existe aucune pièce à nommer, et exiger
 * son identifiant aurait obligé l'écran à en créer une au chargement — c'est-
 * à-dire à écrire pendant une lecture. `PATCH /primes/recommandations/:id`
 * reste ouvert (`HRP-120`) et emprunte la même règle de justification.
 */
@Controller('primes/campagnes')
export class PlanificationPrimeController {
  constructor(private readonly planification: PlanificationPrimeService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async campagnes(): Promise<CampagnePlanification[]> {
    return this.planification.campagnes();
  }

  /** `CA-1`, `CA-3`, `CA-6`, `CA-8`, `CA-9`. */
  @Get(':id/equipe')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async lire(@Param('id') id: string, @Req() requete: Request): Promise<PlanificationPrime> {
    return this.planification.lire(idSchema.parse(id), requete);
  }

  /** `CA-2`, `CA-6`, `CA-7` — l'enregistrement automatique passe ici. */
  @Put(':id/equipe/:employeId')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async saisir(
    @Param('id') id: string,
    @Param('employeId') employeId: string,
    @Body(zodPipe(saisirLignePlanificationSchema)) corps: SaisirLignePlanificationInput,
    @Req() requete: Request,
  ): Promise<LignePlanificationPrime> {
    return this.planification.saisir(
      idSchema.parse(id),
      idSchema.parse(employeId),
      corps,
      requete,
      acteur(requete),
    );
  }

  /** `CA-4` — acceptée hors enveloppe, et signalée. */
  @Post(':id/soumettre')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async soumettre(
    @Param('id') id: string,
    @Req() requete: Request,
  ): Promise<SoumissionPlanificationPrime> {
    return this.planification.soumettre(idSchema.parse(id), requete, acteur(requete));
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

import {
  PERMISSIONS,
  creerRecommandationSchema,
  listerRecommandationsSchema,
  modifierRecommandationSchema,
  type CreerRecommandationInput,
  type ListerRecommandationsInput,
  type ModifierRecommandationInput,
  type RecommandationPrime,
} from '@hrp/shared';
import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { RecommandationsPrimeService } from './recommandations.service';

const idSchema = z.string().uuid();

/**
 * Recommandations de prime (`HRP-120`, `RG-PRI-01`, `EXI-PRI-03`).
 *
 * **Deux permissions et deux populations** (`HRP-034`, `HRP-077`, `HRP-109`,
 * `HRP-113`, même partage) : `primes.recommandation.creer` désigne les
 * **managers**, seuls à recommander ; `primes.recommandation.consulter`
 * ouvre la lecture aux RH, à la Finance et à l'auditeur, qui doivent voir ce
 * qu'ils vont valider, approuver ou relire. La lecture seule n'est donc pas
 * bricolée à l'affichage — c'est une permission de moins.
 *
 * **Aucun geste du circuit ici** : valider, approuver, autoriser et
 * confirmer un versement sont ceux de `HRP-122`, avec leur séparation des
 * tâches (`RG-PRI-03`, `CA-PRI-02`). Les ouvrir d'avance aurait offert un
 * chemin pour engager un budget sans que personne ait décidé de l'ouvrir
 * (`HRP-058`, `HRP-119`, même arbitrage).
 *
 * **Aucun `DELETE`** : une recommandation se corrige tant qu'elle est au
 * brouillon, et le circuit l'annule ensuite — l'effacer retirerait du
 * journal un montant qui a circulé (`HRP-033`, `HRP-109`, `HRP-117`).
 *
 * **Aucune entrée de menu** (`HRP-092`, `HRP-111`, `HRP-114`) : l'écran est
 * `REW-REC-001` (`HRP-121`), qui portera la sienne.
 */
@Controller('primes/recommandations')
export class RecommandationsPrimeController {
  constructor(private readonly recommandations: RecommandationsPrimeService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER)
  async lister(
    @Query(zodPipe(listerRecommandationsSchema)) requete: ListerRecommandationsInput,
  ): Promise<RecommandationPrime[]> {
    return this.recommandations.lister(requete.campagneId);
  }

  /** `CA-3`, `CA-4` — base, taux, score, multiplicateur, plafond, version. */
  @Get(':id')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER)
  async lire(@Param('id') id: string): Promise<RecommandationPrime> {
    return this.recommandations.lire(idSchema.parse(id));
  }

  /** `CA-1` — le serveur calcule la suggestion, la fige et la range. */
  @Post()
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async creer(
    @Body(zodPipe(creerRecommandationSchema)) corps: CreerRecommandationInput,
    @Req() requete: Request,
  ): Promise<RecommandationPrime> {
    return this.recommandations.creer(corps, requete, acteur(requete));
  }

  /** `CA-5` — arrêter le montant retenu ; tout écart se justifie. */
  @Patch(':id')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async modifier(
    @Param('id') id: string,
    @Body(zodPipe(modifierRecommandationSchema)) corps: ModifierRecommandationInput,
    @Req() requete: Request,
  ): Promise<RecommandationPrime> {
    return this.recommandations.modifier(idSchema.parse(id), corps, acteur(requete));
  }

  /** Le geste du manager : la recommandation quitte sa main. */
  @Post(':id/recommander')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CREER)
  async recommander(
    @Param('id') id: string,
    @Req() requete: Request,
  ): Promise<RecommandationPrime> {
    return this.recommandations.recommander(idSchema.parse(id), acteur(requete));
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

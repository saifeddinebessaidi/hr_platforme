import {
  PERMISSIONS,
  deciderLotPrimeSchema,
  type DeciderLotPrimeInput,
  type DecisionLotPrime,
  type EtapeHistoriquePrime,
  type FilePrimes,
  type LotPrime,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CircuitPrimeService } from './circuit.service';

const idSchema = z.string().uuid();

/**
 * Circuit RH → Finance → autorisation des primes (HRP-122, `EXI-PRI-04`).
 *
 * **Deux routes de décision et non une** : une route déclare exactement une
 * permission (`HRP-017`), et les deux portes n'en ont pas la même —
 * `primes.prime.valider` pour les RH, `primes.prime.approuver` pour la
 * Finance. Une route `…/decider` aurait dû choisir, et la plus ouverte aurait
 * laissé les RH approuver.
 *
 * **Le lot se désigne par la campagne et le département** (`CA-5`), l'étape
 * voyageant dans le corps : une décision prise sur une page affichée avant
 * qu'une ligne revienne ne tranche pas, par la même adresse, des primes qui
 * viennent d'arriver.
 *
 * **`REW-APP-001` lit une file par porte** (`HRP-124`) : deux routes de
 * lecture et non un paramètre, pour la même raison que les deux routes de
 * décision — chacune déclare la permission de sa porte, et la portée qui
 * s'applique est la sienne. Écart assumé avec la spécification
 * (`/primes/approbations`, `…/lot`, `…/rejeter`) : les gestes existent
 * depuis `HRP-122`, le rejet d'une ligne voyage dans la décision du lot, et
 * un second chemin aurait fini par ne plus contrôler le budget dans le même
 * ordre (`HRP-079`, `HRP-089`).
 */
@Controller('primes')
export class CircuitPrimeController {
  constructor(private readonly circuit: CircuitPrimeService) {}

  /**
   * Les lots en circuit, sous la portée de l'appelant — **sans les primes
   * qu'il ne peut pas traiter**, comptées par motif (`HRP-123`, `CA-7`).
   */
  @Get('circuit/lots')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER)
  async lots(@Req() requete: Request): Promise<LotPrime[]> {
    return this.circuit.lots(acteur(requete));
  }

  /** `HRP-124` — la file des RH : lots, anomalies, enveloppe, comparaison. */
  @Get('circuit/file/validation')
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_VALIDER)
  async fileValidation(@Req() requete: Request): Promise<FilePrimes> {
    return this.circuit.file('VALIDATION_RH', acteur(requete));
  }

  /** `HRP-124`, `CA-8` — la file de la Finance, fermée à qui n'approuve pas. */
  @Get('circuit/file/approbation')
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_APPROUVER)
  async fileApprobation(@Req() requete: Request): Promise<FilePrimes> {
    return this.circuit.file('APPROBATION_FINANCE', acteur(requete));
  }

  /** `CA-1`, `CA-2`, `CA-4`, `CA-5`, `CA-6` — la porte des RH. */
  @Post('circuit/lots/:campagneId/:departementId/valider')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_VALIDER)
  async valider(
    @Param('campagneId') campagneId: string,
    @Param('departementId') departementId: string,
    @Body(zodPipe(deciderLotPrimeSchema)) corps: DeciderLotPrimeInput,
    @Req() requete: Request,
  ): Promise<DecisionLotPrime> {
    return this.circuit.decider(
      'VALIDATION_RH',
      idSchema.parse(campagneId),
      idSchema.parse(departementId),
      corps,
      acteur(requete),
    );
  }

  /** `CA-3`, `CA-4`, `CA-5`, `CA-6` — la porte de la Finance, et le budget. */
  @Post('circuit/lots/:campagneId/:departementId/approuver')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PRIMES_PRIME_APPROUVER)
  async approuver(
    @Param('campagneId') campagneId: string,
    @Param('departementId') departementId: string,
    @Body(zodPipe(deciderLotPrimeSchema)) corps: DeciderLotPrimeInput,
    @Req() requete: Request,
  ): Promise<DecisionLotPrime> {
    return this.circuit.decider(
      'APPROBATION_FINANCE',
      idSchema.parse(campagneId),
      idSchema.parse(departementId),
      corps,
      acteur(requete),
    );
  }

  /** `CA-7` — le circuit complet d'une prime. */
  @Get('recommandations/:id/historique')
  @RequierePermission(PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER)
  async historique(@Param('id') id: string): Promise<EtapeHistoriquePrime[]> {
    return this.circuit.historique(idSchema.parse(id));
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

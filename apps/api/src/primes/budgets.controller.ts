import {
  PERMISSIONS,
  allouerBudgetPrimeSchema,
  demanderExceptionBudgetSchema,
  reviserBudgetPrimeSchema,
  suiviBudgetPrimeSchema,
  trancherExceptionBudgetSchema,
  type AllouerBudgetPrimeInput,
  type BudgetPrime,
  type DemanderExceptionBudgetInput,
  type ExceptionBudgetPrime,
  type ReviserBudgetPrimeInput,
  type SuiviBudgetPrime,
  type SuiviBudgetPrimeInput,
  type TrancherExceptionBudgetInput,
} from '@hrp/shared';
import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { BudgetsPrimeService } from './budgets.service';

const idSchema = z.string().uuid();

/**
 * Budgets de primes (`HRP-119`, `EXI-PRI-02`, `RG-PRI-02`).
 *
 * **Trois permissions et trois populations.**
 * `primes.budget.consulter` ouvre le suivi — les RH et la Finance arbitrent
 * ensemble l'écart entre le besoin remonté et l'enveloppe (`CA-3`), et
 * l'auditeur vient relire un dépassement. `primes.budget.gerer` autorise à
 * allouer et réviser : c'est la Finance. `primes.budget.deroger` accorde une
 * exception, et **aucun rôle qui approuve des primes ne la détient**
 * (`CA-4`) : laissée à l'approbateur, l'exception se serait accordée
 * elle-même et `RG-PRI-02` n'aurait rien coûté.
 *
 * **Aucun endpoint n'approuve une prime ici** : le contrôle budgétaire est
 * appelé **dans la transaction** de l'approbation (`HRP-122`), et l'exposer
 * offrirait un chemin pour consommer une enveloppe sans décision (`HRP-058`,
 * `HRP-083`, même arbitrage).
 *
 * **Aucun `DELETE`** : un budget se révise à zéro, il ne s'efface pas — la
 * trace de ce qui a été voté est ce qu'un contrôle vient lire (`HRP-033`,
 * `HRP-109`, `HRP-117`).
 */
@Controller('primes/budgets')
export class BudgetsPrimeController {
  constructor(private readonly budgets: BudgetsPrimeService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_CONSULTER)
  async lister(
    @Query(zodPipe(suiviBudgetPrimeSchema)) requete: SuiviBudgetPrimeInput,
  ): Promise<BudgetPrime[]> {
    return this.budgets.lister(requete.exercice);
  }

  /** `CA-3` — alloué, recommandé, approuvé, écart, pour tout un exercice. */
  @Get('suivi')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_CONSULTER)
  async suivi(
    @Query(zodPipe(suiviBudgetPrimeSchema)) requete: SuiviBudgetPrimeInput,
  ): Promise<SuiviBudgetPrime[]> {
    return this.budgets.suivi(requete.exercice);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_CONSULTER)
  async lire(@Param('id') id: string): Promise<BudgetPrime> {
    return this.budgets.lire(this.identifiant(id));
  }

  @Get(':id/exceptions')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_CONSULTER)
  async exceptions(@Param('id') id: string): Promise<ExceptionBudgetPrime[]> {
    return this.budgets.exceptions(this.identifiant(id));
  }

  @Post()
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_GERER)
  async allouer(
    @Body(zodPipe(allouerBudgetPrimeSchema)) corps: AllouerBudgetPrimeInput,
    @Req() requete: Request,
  ): Promise<BudgetPrime> {
    return this.budgets.allouer(corps, this.acteur(requete));
  }

  /** `CA-7` — réviser en cours de campagne, motif obligatoire. */
  @Put(':id')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_GERER)
  async reviser(
    @Param('id') id: string,
    @Body(zodPipe(reviserBudgetPrimeSchema)) corps: ReviserBudgetPrimeInput,
    @Req() requete: Request,
  ): Promise<BudgetPrime> {
    return this.budgets.reviser(this.identifiant(id), corps, this.acteur(requete));
  }

  /**
   * `CA-4` — demander une exception.
   *
   * Déclarée en `gerer` : c'est celui qui bute sur l'enveloppe qui la
   * demande. Ce n'est **pas** lui qui la tranche.
   */
  @Post(':id/exceptions')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_GERER)
  async demanderException(
    @Param('id') id: string,
    @Body(zodPipe(demanderExceptionBudgetSchema)) corps: DemanderExceptionBudgetInput,
    @Req() requete: Request,
  ): Promise<ExceptionBudgetPrime> {
    return this.budgets.demanderException(this.identifiant(id), corps, this.acteur(requete));
  }

  /** `CA-4` — trancher, à un niveau supérieur. */
  @Post('exceptions/:exceptionId')
  @RequierePermission(PERMISSIONS.PRIMES_BUDGET_DEROGER)
  async trancherException(
    @Param('exceptionId') exceptionId: string,
    @Body(zodPipe(trancherExceptionBudgetSchema)) corps: TrancherExceptionBudgetInput,
    @Req() requete: Request,
  ): Promise<ExceptionBudgetPrime> {
    return this.budgets.trancherException(
      this.identifiant(exceptionId),
      corps.statut,
      this.acteur(requete),
    );
  }

  private identifiant(id: string): string {
    const resultat = idSchema.safeParse(id);
    if (!resultat.success) throw ApiException.notFound('budget_prime');
    return resultat.data;
  }

  /** L'appelant, tel que la session l'a établi (`HRP-117`, même garde). */
  private acteur(requete: Request): string {
    const userId = requete.auth?.userId;
    if (!userId) throw ApiException.forbidden();
    return userId;
  }
}

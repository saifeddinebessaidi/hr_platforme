import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { PERMISSIONS, type SuiviBases } from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { BasesConsoleService } from './bases.service';

/**
 * Console opérateur — bases de données (`HRP-136`, `CA-2`).
 *
 * Lecture sous `plateforme.entreprise.lire`, comme la liste des entreprises :
 * c'est le même métier, et une permission de plus pour un tableau qui ne
 * montre que des noms de migration aurait été un droit que personne
 * n'accorde séparément (`HRP-092`, même arbitrage). La revérification est un
 * `POST` — elle ne modifie aucune donnée, mais elle ouvre des connexions et
 * n'a rien à faire dans une requête qu'un navigateur peut précharger.
 */
@Controller('console/bases')
export class BasesConsoleController {
  constructor(private readonly bases: BasesConsoleService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)
  suivi(): Promise<SuiviBases> {
    return this.bases.suivi();
  }

  @Post('verifier')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)
  verifier(): Promise<SuiviBases> {
    return this.bases.verifier();
  }
}

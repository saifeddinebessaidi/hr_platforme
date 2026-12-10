import type { RelationAuDossier } from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { HierarchyService } from '../authz/hierarchy.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * « À quel titre j'ouvre ce dossier ? » — **une seule définition**
 * (`HRP-045`, extraite par `HRP-105`).
 *
 * La question est née avec les documents, mais elle n'a rien de documentaire :
 * les compétences la posent à l'identique, et `HRP-110` la posera encore. Elle
 * vivait dans `DocumentsService`, qui en reste le premier appelant ; l'y
 * laisser aurait obligé un module de compétences à dépendre d'un service de
 * documents pour décider d'un droit — et, pire, aurait fait de ce résolveur un
 * endroit qu'on modifie « pour les documents » sans voir ce qu'on casse
 * ailleurs.
 *
 * **La relation n'est pas la portée.** La portée d'une requête est celle de la
 * permission que la route déclare ; s'y fier ferait répondre 404 au
 * responsable RH sur le dossier d'autrui (`HRP-055`, même arbitrage). La
 * relation, elle, dit à quel titre on ouvre — et c'est ce titre qui décide du
 * geste permis, et, pour les compétences, de la **source** enregistrée.
 */
@Injectable()
export class RelationDossierService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hierarchie: HierarchyService,
  ) {}

  /**
   * Lien entre l'appelant et un dossier.
   *
   * L'ordre des cas est celui du plus large au plus étroit, et il compte : un
   * responsable RH qui est aussi manager doit ouvrir en RH, pas en manager —
   * sinon ses propres droits se restreindraient selon la personne consultée.
   *
   * `aucune` n'est pas une erreur ici : c'est à l'appelant d'en faire un 404
   * et, le cas échéant, d'en consigner la tentative.
   */
  async pour(
    employeId: string,
    droits: { tous: boolean; equipe: boolean; userId: string | null },
  ): Promise<RelationAuDossier> {
    if (droits.tous) return 'tous';

    const moi = droits.userId === null ? null : await this.employeDuCompte(droits.userId);
    if (moi !== null && moi === employeId) return 'propre';

    if (droits.equipe && moi !== null) {
      const equipe = await runWithoutAuthzScope(async () => this.hierarchie.equipeDirecte(moi));
      if (equipe.includes(employeId)) return 'equipe';
    }

    return 'aucune';
  }

  /** Le dossier rattaché à un compte, hors portée — on résout, on n'ouvre rien. */
  async employeDuCompte(userId: string): Promise<string | null> {
    const ligne = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({ where: { userId }, select: { id: true } }),
    );
    return ligne?.id ?? null;
  }
}

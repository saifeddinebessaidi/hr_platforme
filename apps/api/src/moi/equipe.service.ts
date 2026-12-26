import { Injectable } from '@nestjs/common';
import { composerEquipe, type DossierEquipe, type MonEquipe } from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { jourCourant } from '../conges/solde.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Mon équipe — écran `EMP-ESP-003` (HRP-071, `EXI-ESP-03`).
 *
 * Quatre décisions portent ce service.
 *
 * **La lecture sort de la portée d'autorisation**, comme l'annuaire
 * (`HRP-041`) et le calendrier d'équipe (`HRP-060`) : `moi.equipe.consulter`
 * est détenue par tout le monde en portée `propre`, et sous cette portée un
 * salarié ne verrait que lui-même — un écran « mon équipe » qui ne montre
 * que soi n'en est pas un. Ce qui rend la levée acceptable est la
 * **projection** : un nom, un poste, une adresse professionnelle. L'isolation
 * par entreprise, elle, n'est jamais levée.
 *
 * **Une requête pour les dossiers, une pour les absences.** Le `OR` couvre
 * d'un coup les pairs, le manager, les collaborateurs et le repli par
 * département : quatre requêtes auraient dit la même chose quatre fois, et
 * se seraient désaccordées à la première correction.
 *
 * **L'absence ne rend qu'un identifiant** (`CA-4`, `RG-CON-05`). La requête
 * ne sélectionne *rien* d'autre — ni type, ni dates, ni motif : il n'existe
 * donc aucun chemin par lequel l'un d'eux entrerait dans la réponse, et la
 * règle cesse d'être une consigne de relecture (même raisonnement que le
 * gabarit unique de `HRP-066`).
 *
 * **Le drapeau `visibleDesCollegues` ouvre ou ferme la ligne**, il ne lève
 * jamais l'anonymat du motif (`HRP-056`) : un type qui ne se montre pas aux
 * collègues ne rend pas son porteur « présent », il le laisse simplement
 * hors de cette liste.
 */
@Injectable()
export class MonEquipeService {
  constructor(private readonly prisma: PrismaService) {}

  async equipe(employeId: string): Promise<MonEquipe> {
    return runWithoutAuthzScope(async () => {
      const moi = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: {
          id: true,
          managerId: true,
          departmentId: true,
          department: { select: { name: true } },
        },
      });
      if (!moi) throw ApiException.notFound('employe');

      const lignes = await this.prisma.db.employee.findMany({
        where: {
          // `CA-6` — un parti ne figure pas dans la liste. Filtré **ici** et
          // nulle part ailleurs : deux filtres à deux endroits finissent par
          // filtrer différemment (`HRP-061`).
          status: { not: 'LEFT' },
          OR: [
            // Mon manager, mes pairs, mes collaborateurs.
            ...(moi.managerId ? [{ id: moi.managerId }, { managerId: moi.managerId }] : []),
            { managerId: moi.id },
            // `CA-5` — le repli : sans manager, le département. La condition
            // est posée dans la même requête plutôt que dans une seconde,
            // qu'il aurait fallu tenir d'accord avec celle-ci.
            ...(moi.managerId ? [] : [{ departmentId: moi.departmentId }]),
          ],
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          jobTitle: true,
          workEmail: true,
          managerId: true,
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      });

      const dossiers: DossierEquipe[] = lignes.map((ligne) => ({
        id: ligne.id,
        nom: `${ligne.firstName} ${ligne.lastName}`,
        poste: ligne.jobTitle,
        emailPro: ligne.workEmail,
        managerId: ligne.managerId,
      }));

      return composerEquipe(
        { id: moi.id, managerId: moi.managerId, departement: moi.department.name },
        dossiers,
        await this.absentsAujourdhui(dossiers.map((dossier) => dossier.id)),
      );
    });
  }

  /**
   * Qui, parmi ces dossiers, est absent aujourd'hui (`CA-4`).
   *
   * Une absence **accordée** seulement : une demande en attente peut encore
   * être refusée, et annoncer quelqu'un absent sur une demande qu'on peut
   * refuser ferait de cet écran un indicateur de sollicitations.
   *
   * La date se compare en **jour civil** : une absence est un jour, pas un
   * instant (`HRP-059`).
   */
  private async absentsAujourdhui(employeIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (employeIds.length === 0) return new Set();

    const aujourdhui = new Date(`${jourCourant()}T00:00:00.000Z`);
    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: {
        status: 'APPROVED',
        durationMinutes: null,
        employeeId: { in: [...employeIds] },
        startDate: { lte: aujourdhui },
        endDate: { gte: aujourdhui },
        leaveType: { visibleToColleagues: true },
      },
      // Rien d'autre que l'identifiant : la projection la plus close qui
      // soit, et donc la seule qui ne puisse pas fuir.
      select: { employeeId: true },
    });

    return new Set(lignes.map((ligne) => ligne.employeeId));
  }
}

import { Injectable } from '@nestjs/common';
import {
  bornesDuMois,
  construireMonMois,
  projeterAbsenceCollegue,
  projeterMonAbsence,
  type MonCalendrier,
  type MonCalendrierQuery,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { feriesDuSiteDeLEmploye } from '../conges/feries';
import { jourCourant } from '../conges/solde.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Mon calendrier — zone calendrier de Mon espace (HRP-072, `EXI-ESP-04`,
 * `CA-ESP-03`, `RG-CON-05`, `TST-004`).
 *
 * Quatre décisions portent ce service.
 *
 * **Deux lectures, deux projections, et elles ne se croisent jamais.** Mes
 * demandes et celles de mes collègues sont lues séparément, puis projetées
 * par deux fonctions distinctes (`HRP-072`). Une lecture unique suivie d'un
 * `if (ligne.employeId === moi)` aurait mis la règle de confidentialité à
 * l'intérieur d'une boucle, là où elle se serait un jour perdue ; ici c'est
 * la **forme du type** qui l'applique.
 *
 * **Deux endpoints et non un**, comme `HRP-065` l'avait déjà posé : celui du
 * manager rend le type, celui-ci ne le rend jamais. Un endpoint unique qui
 * choisirait sa projection d'après les droits de l'appelant serait un endroit
 * de plus où se tromper — et la projection la plus bavarde serait celle
 * rendue par défaut.
 *
 * **Les collègues n'apparaissent qu'accordés** (`CA-4`), mes demandes
 * apparaissent aussi en attente (`CA-3`) : une demande encore refusable n'est
 * pas une absence, et l'annoncer ferait du calendrier un registre des
 * intentions de chacun. La mienne, elle, m'intéresse justement parce qu'elle
 * attend.
 *
 * **La portée est levée pour les collègues**, comme `absencesEquipe`
 * (`HRP-060`) et l'annuaire (`HRP-041`) : sous portée `propre`, un calendrier
 * d'équipe ne montrerait que soi. Ce qui rend la levée acceptable est
 * exactement la projection ci-dessus — un nom et deux dates. L'isolation par
 * entreprise, elle, n'est jamais levée.
 */
@Injectable()
export class MonCalendrierService {
  constructor(private readonly prisma: PrismaService) {}

  async calendrier(employeId: string, query: MonCalendrierQuery): Promise<MonCalendrier> {
    const mois = query.mois ?? jourCourant().slice(0, 7);
    const { debut, fin } = bornesDuMois(mois);

    const [miennes, collegues, joursFeries] = await Promise.all([
      this.mesAbsences(employeId, debut, fin),
      this.absencesDesCollegues(employeId, debut, fin),
      feriesDuSiteDeLEmploye(this.prisma, employeId, debut, fin),
    ]);

    return {
      mois,
      debut,
      fin,
      miennes,
      collegues,
      joursFeries,
      jours: construireMonMois({ debut, fin, miennes, collegues, feries: joursFeries }),
    };
  }

  /**
   * Mes demandes du mois, **validées comme en attente** (`CA-3`).
   *
   * Lues sous la portée ordinaire : `conges.demande.consulter` est `propre`
   * pour tout le monde, et c'est exactement la population voulue. Rien à
   * lever ici — à la différence des collègues.
   */
  private async mesAbsences(employeId: string, debut: string, fin: string) {
    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: {
        employeeId: employeId,
        status: { in: ['APPROVED', 'PENDING'] },
        startDate: { lte: versDate(fin) },
        endDate: { gte: versDate(debut) },
      },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        status: true,
        halfDays: true,
        leaveType: { select: { code: true, name: true, color: true } },
      },
      orderBy: { startDate: 'asc' },
    });

    return lignes.map((ligne) =>
      projeterMonAbsence({
        demandeId: ligne.id,
        typeCode: ligne.leaveType.code,
        typeLibelle: ligne.leaveType.name,
        typeCouleur: ligne.leaveType.color,
        debut: jour(ligne.startDate),
        fin: jour(ligne.endDate),
        statut: ligne.status === 'APPROVED' ? 'VALIDEE' : 'EN_ATTENTE',
        demiJournees: ligne.halfDays,
      }),
    );
  }

  /**
   * Les absences de mon équipe, **accordées seulement** (`CA-1`, `CA-4`).
   *
   * Le `select` ne demande ni type ni statut : la projection ne pourrait pas
   * les rendre de toute façon, mais ne pas les lire du tout ferme la question
   * une seconde fois, y compris pour qui inspecterait les journaux de
   * requêtes.
   *
   * `visibleToColleagues` **ouvre ou ferme la ligne** et ne lève jamais
   * l'anonymat du motif (`HRP-056`) : un type que l'entreprise a choisi de
   * ne pas montrer laisse son porteur hors de ce calendrier, il n'y entre pas
   * sous une forme abrégée.
   */
  private async absencesDesCollegues(employeId: string, debut: string, fin: string) {
    return runWithoutAuthzScope(async () => {
      const moi = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: { managerId: true },
      });
      if (!moi) throw ApiException.notFound('employe');
      if (!moi.managerId) return [];

      const lignes = await this.prisma.db.leaveRequest.findMany({
        where: {
          status: 'APPROVED',
          durationMinutes: null,
          employeeId: { not: employeId },
          startDate: { lte: versDate(fin) },
          endDate: { gte: versDate(debut) },
          leaveType: { visibleToColleagues: true },
          employee: {
            status: { not: 'LEFT' },
            OR: [{ managerId: moi.managerId }, { id: moi.managerId }],
          },
        },
        select: {
          startDate: true,
          endDate: true,
          employeeId: true,
          employee: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ startDate: 'asc' }],
      });

      return lignes.map((ligne) =>
        projeterAbsenceCollegue({
          employeId: ligne.employeeId,
          nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
          debut: jour(ligne.startDate),
          fin: jour(ligne.endDate),
        }),
      );
    });
  }
}

function versDate(valeur: string): Date {
  return new Date(`${valeur}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

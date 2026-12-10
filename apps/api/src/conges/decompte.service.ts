import { Injectable } from '@nestjs/common';
import {
  calculerJoursDecomptes,
  type Decompte,
  type DecompteQuery,
  type JourFerie,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Décompte d'une absence (HRP-059, `RG-CON-03`).
 *
 * Le service ne **calcule rien** : il rassemble les trois entrées du calcul —
 * le rythme de travail du dossier, le mode du type de congé, les jours fériés
 * du calendrier de son site — et les passe à `calculerJoursDecomptes`, la
 * fonction pure que la demande (`HRP-061`), sa validation et le calendrier
 * d'équipe (`HRP-064`) appelleront aussi. C'est ce partage qui fait la
 * valeur du ticket : deux implémentations du même décompte ne divergeraient
 * pas tout de suite, elles divergeraient sur un jour férié tombant un lundi,
 * six mois plus tard, sans que personne ne s'en aperçoive avant la paie.
 *
 * **Le fuseau du site n'entre pas dans le calcul, et c'est voulu.** Une date
 * civile est un jour, pas un instant : du 5 au 9 janvier compte cinq jours à
 * Tunis comme à Montréal. `site.time_zone` sert à dire quel jour il est
 * *aujourd'hui* — question que ce module ne pose jamais, puisqu'on lui donne
 * un début et une fin. Passer par un fuseau ici ne rendrait rien de plus
 * juste et déplacerait les bornes d'un jour selon la machine.
 *
 * **Un site sans calendrier n'est pas une erreur** : ses jours fériés sont la
 * liste vide, et l'absence se décompte en jours travaillés. Refuser aurait
 * bloqué toute demande d'une entreprise qui n'a pas encore paramétré ses
 * calendriers, alors que `HRP-048` l'y amène précisément par étapes.
 */
@Injectable()
export class DecompteCongesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ce que coûte une absence au dossier `employeId`.
   *
   * Le dossier est lu par le client **filtré** : hors portée, il n'existe
   * pas, et la réponse est un 404 comme partout ailleurs (`HRP-017`).
   */
  async calculer(employeId: string, query: DecompteQuery): Promise<Decompte> {
    const employe = await this.prisma.db.employee.findUnique({
      where: { id: employeId },
      select: {
        workPattern: true,
        site: { select: { holidayCalendarId: true } },
      },
    });
    if (!employe) throw ApiException.notFound('employe');

    const type = await this.prisma.db.leaveType.findUnique({
      where: { id: query.typeCongeId },
      select: { countingMode: true },
    });
    if (!type) throw ApiException.notFound('type_conge');

    return calculerJoursDecomptes({
      debut: query.debut,
      fin: query.fin,
      debutDemiJournee: query.debutDemiJournee,
      finDemiJournee: query.finDemiJournee,
      modeDecompte: type.countingMode,
      // Le `CHECK` de la colonne garantit sept entrées non toutes nulles :
      // il n'y a pas de défaut à poser ici, et en poser un aurait masqué une
      // ligne corrompue plutôt que de la faire voir.
      rythme: employe.workPattern,
      joursFeries: await this.joursFeries(
        employe.site.holidayCalendarId,
        query.debut,
        query.fin,
        type.countingMode,
      ),
    });
  }

  /**
   * Les jours fériés du calendrier du site qui tombent dans la période.
   *
   * Bornée à la période plutôt que chargée en entier : un calendrier porte
   * une ligne par jour et par année, et une entreprise de dix ans en compte
   * quelques centaines pour une demande qui en traverse cinq.
   *
   * Les jours **non observés** sont exclus en SQL et non après coup : un jour
   * férié qui n'est pas chômé dans ce pays ne doit pas même arriver jusqu'au
   * calcul, où rien ne distinguerait plus « absent de la liste » de « présent
   * mais travaillé ».
   */
  private async joursFeries(
    calendrierId: string | null,
    debut: string,
    fin: string,
    mode: string,
  ): Promise<JourFerie[]> {
    // En jours calendaires, le calendrier ne sert à rien (`CA-4`) : autant ne
    // pas l'interroger du tout.
    if (calendrierId === null || mode === 'CALENDAIRE') return [];

    const jours = await this.prisma.db.holiday.findMany({
      where: {
        calendarId: calendrierId,
        observed: true,
        date: { gte: new Date(`${debut}T00:00:00.000Z`), lte: new Date(`${fin}T00:00:00.000Z`) },
      },
      select: { date: true, label: true },
      orderBy: { date: 'asc' },
    });

    return jours.map((jour) => ({
      date: jour.date.toISOString().slice(0, 10),
      libelle: jour.label,
    }));
  }
}

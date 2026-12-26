import { Injectable } from '@nestjs/common';
import {
  bornesDuMois,
  construireLaGrille,
  type AbsenceCalendrier,
  type CalendrierEquipe,
  type CalendrierPresences,
  type CalendrierQuery,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { jourCourant } from './solde.service';

/** Les statuts qui figurent au calendrier. Un refus n'est pas une absence. */
const STATUTS_AU_CALENDRIER = ['APPROVED', 'PENDING'] as const;

/**
 * Tableau de bord des congés — écran `LEA-DSH-001` (HRP-065, `EXI-CON-05`).
 *
 * Quatre décisions portent ce service.
 *
 * **La portée fait la population, le paramètre ne fait que la resserrer.**
 * `Employee` et `LeaveRequest` sont dans `SCOPED_MODELS` : la condition est
 * posée par l'extension Prisma à partir de l'attribution de l'appelant, et
 * aucune ligne de ce fichier ne filtre par équipe. Un manager voit son équipe
 * directe, un responsable RH son périmètre — c'est `CA-3` sans une ligne de
 * code, et `CA-5` aussi : un département hors de la population ne contient,
 * vu d'ici, aucun dossier, et répondre « calendrier vide » aurait laissé
 * croire que l'équipe d'en face ne prend jamais de congés.
 *
 * **Le calendrier du manager n'est pas celui des collègues.** `EXI-CON-05`
 * donne ici le **type** de chaque absence, là où `RG-CON-05` ne laisse voir
 * qu'« Absent(e) » (`HRP-072`). Ce sont deux projections de la même donnée :
 * elles vivent donc dans deux endpoints portant deux permissions distinctes,
 * plutôt que dans un endpoint qui choisirait sa projection — un endpoint qui
 * choisit finit par choisir mal.
 *
 * **Le motif n'entre dans aucun calendrier**, pas même celui du manager : il
 * est sur la demande, et le manager qui en a besoin l'ouvre.
 *
 * **Une demande en attente est montrée, mais ne compte pas comme absence.**
 * Elle figure dans `absences` avec son statut — un manager gère la couverture
 * à venir, pas seulement celle qui est acquise — mais la grille ne compte
 * qu'une absence **validée** : signaler une tension à partir de demandes que
 * l'on peut encore refuser ferait du seuil de `CA-4` un compteur de
 * sollicitations.
 */
@Injectable()
export class CalendrierCongesService {
  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------------
  // CA-2, CA-3, CA-4, CA-5, CA-7 — le calendrier
  // -------------------------------------------------------------------------

  async calendrier(query: CalendrierQuery, aujourdhui = jourCourant()): Promise<CalendrierEquipe> {
    const mois = query.mois ?? aujourdhui.slice(0, 7);
    const { debut, fin } = bornesDuMois(mois);

    const population = {
      status: { not: 'LEFT' as const },
      ...(query.departementId ? { departmentId: { in: query.departementId } } : {}),
      ...(query.siteId ? { siteId: query.siteId } : {}),
    };

    /*
     * `CA-5` — le filtre doit désigner **quelque chose de ma population**.
     *
     * La portée a déjà fait son travail : une requête filtrée sur le
     * département du voisin ne rend rien. Rendre un calendrier vide aurait
     * laissé croire que l'équipe d'en face ne prend jamais de congés, ce qui
     * est une information et une information fausse — d'où le **404**, qui
     * est la réponse de la plateforme à ce qui n'existe pas pour vous.
     *
     * Le prix : un département réellement vide répond 404 lui aussi. C'est
     * acceptable — un département sans personne n'a pas de calendrier.
     */
    const effectif = await this.prisma.db.employee.count({ where: population });
    if (effectif === 0 && (query.departementId || query.siteId)) {
      throw ApiException.notFound('calendrier_equipe');
    }

    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: {
        status: { in: [...STATUTS_AU_CALENDRIER] },
        // Une autorisation d'absence de quelques heures n'est pas un jour
        // d'absence : elle ne remplit ni une case, ni la tension du jour.
        durationMinutes: null,
        // Intersection d'intervalles : deux périodes se chevauchent si
        // chacune commence avant que l'autre ne finisse.
        startDate: { lte: versDate(fin) },
        endDate: { gte: versDate(debut) },
        employee: population,
      },
      select: {
        id: true,
        employeeId: true,
        startDate: true,
        endDate: true,
        status: true,
        employee: { select: { firstName: true, lastName: true } },
        leaveType: { select: { code: true, name: true, color: true } },
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });

    const absences: AbsenceCalendrier[] = lignes.map((ligne) => ({
      demandeId: ligne.id,
      employeId: ligne.employeeId,
      nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
      typeCode: ligne.leaveType.code,
      typeLibelle: ligne.leaveType.name,
      typeCouleur: ligne.leaveType.color,
      debut: jour(ligne.startDate),
      fin: jour(ligne.endDate),
      statut: ligne.status === 'APPROVED' ? 'VALIDEE' : 'EN_ATTENTE',
    }));

    return {
      mois,
      debut,
      fin,
      effectif,
      absences,
      jours: construireLaGrille({
        debut,
        fin,
        // Seules les absences **acquises** comptent dans la tension.
        absences: absences.filter((absence) => absence.statut === 'VALIDEE'),
        feries: await this.feriesDeLaPopulation(population, debut, fin),
        effectif,
      }),
    };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Le calendrier en lecture seule de l'administration
   * (`conges.calendrier.superviser`).
   *
   * Même population, même grille, mêmes jours fériés que `calendrier` — la
   * portée de la permission déclarée par la route fait le périmètre — mais
   * **seules les absences accordées**, et le `select` ne demande ni le type
   * ni l'identifiant de la demande : la question est fermée en SQL comme
   * dans la forme du type (`HRP-072`).
   */
  async presences(
    query: CalendrierQuery,
    aujourdhui = jourCourant(),
  ): Promise<CalendrierPresences> {
    const mois = query.mois ?? aujourdhui.slice(0, 7);
    const { debut, fin } = bornesDuMois(mois);
    const population = {
      status: { not: 'LEFT' as const },
      ...(query.departementId ? { departmentId: { in: query.departementId } } : {}),
      ...(query.siteId ? { siteId: query.siteId } : {}),
    };

    const effectif = await this.prisma.db.employee.count({ where: population });
    if (effectif === 0 && (query.departementId || query.siteId)) {
      throw ApiException.notFound('calendrier_equipe');
    }

    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: {
        status: 'APPROVED',
        durationMinutes: null,
        startDate: { lte: versDate(fin) },
        endDate: { gte: versDate(debut) },
        employee: population,
      },
      select: {
        employeeId: true,
        startDate: true,
        endDate: true,
        employee: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });

    const absences = lignes.map((ligne) => ({
      employeId: ligne.employeeId,
      nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
      debut: jour(ligne.startDate),
      fin: jour(ligne.endDate),
    }));

    return {
      mois,
      debut,
      fin,
      effectif,
      absences,
      jours: construireLaGrille({
        debut,
        fin,
        absences,
        feries: await this.feriesDeLaPopulation(population, debut, fin),
        effectif,
      }),
    };
  }

  /**
   * Les jours fériés qui concernent la population affichée (`CA-7`).
   *
   * L'**union des calendriers des sites présents**, et non « le calendrier du
   * site » : une équipe peut être répartie sur deux pays, et choisir l'un des
   * deux aurait affiché à Tunis les fêtes de Lagos. Un jour porté par un seul
   * site reste affiché — il explique l'absence de ceux qui en dépendent —, et
   * c'est le libellé qui le dit.
   */
  private async feriesDeLaPopulation(
    population: object,
    debut: string,
    fin: string,
  ): Promise<{ date: string; libelle: string }[]> {
    const sites = await this.prisma.db.employee.findMany({
      where: population,
      select: { siteId: true },
      distinct: ['siteId'],
    });
    const siteIds = sites
      .map((site) => site.siteId)
      .filter((id): id is string => id !== null && id !== undefined);
    if (siteIds.length === 0) return [];

    const calendriers = await this.prisma.db.site.findMany({
      where: { id: { in: siteIds } },
      select: { holidayCalendarId: true },
    });
    const calendrierIds = [
      ...new Set(
        calendriers
          .map((site) => site.holidayCalendarId)
          .filter((id): id is string => id !== null && id !== undefined),
      ),
    ];
    if (calendrierIds.length === 0) return [];

    const jours = await this.prisma.db.holiday.findMany({
      where: {
        calendarId: { in: calendrierIds },
        observed: true,
        date: { gte: versDate(debut), lte: versDate(fin) },
      },
      select: { date: true, label: true },
      orderBy: { date: 'asc' },
    });

    // Deux sites peuvent partager le même jour : un seul suffit à l'afficher.
    const parDate = new Map<string, string>();
    for (const ferie of jours) parDate.set(jour(ferie.date), ferie.label);
    return [...parDate].map(([date, libelle]) => ({ date, libelle }));
  }
}

function versDate(valeur: string): Date {
  return new Date(`${valeur}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

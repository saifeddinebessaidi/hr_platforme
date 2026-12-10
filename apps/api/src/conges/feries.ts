import { runWithoutAuthzScope } from '../authz/authz-context';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Jours fériés du site d'un dossier (`HRP-056`).
 *
 * Extrait de `MonEspaceService` (`HRP-069`) au moment où `HRP-072` en a eu
 * besoin à son tour : la question « quels sont les fériés de cette
 * personne ? » n'a qu'une réponse, et une seconde copie aurait divergé au
 * premier calendrier national ajouté.
 *
 * Les calendriers de `HRP-065` restent distincts, et c'est voulu : celui du
 * manager demande les fériés d'une **population**, qui peut couvrir plusieurs
 * sites. Même donnée, deux questions.
 *
 * Un site **sans calendrier rattaché** rend une liste vide plutôt qu'une
 * erreur : c'est l'état d'une entreprise qui n'a pas encore paramétré ses
 * congés, et son employé doit pouvoir ouvrir son calendrier quand même.
 */
export async function feriesDuSiteDeLEmploye(
  prisma: PrismaService,
  employeId: string,
  debut: string,
  fin: string,
): Promise<{ date: string; libelle: string }[]> {
  const dossier = await runWithoutAuthzScope(
    async () =>
      await prisma.db.employee.findUnique({
        where: { id: employeId },
        select: { site: { select: { holidayCalendarId: true } } },
      }),
  );

  const calendrierId = dossier?.site?.holidayCalendarId;
  if (!calendrierId) return [];

  const jours = await prisma.db.holiday.findMany({
    where: {
      calendarId: calendrierId,
      observed: true,
      date: { gte: new Date(`${debut}T00:00:00.000Z`), lte: new Date(`${fin}T00:00:00.000Z`) },
    },
    select: { date: true, label: true },
    orderBy: { date: 'asc' },
  });

  return jours.map((ferie) => ({
    date: ferie.date.toISOString().slice(0, 10),
    libelle: ferie.label,
  }));
}

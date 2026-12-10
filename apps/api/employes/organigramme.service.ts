import { Injectable } from '@nestjs/common';
import {
  PROFONDEUR_ARBRE_MAX,
  STATUT_TERMINAL,
  construireLArbre,
  paginate,
  toSkipTake,
  type Arbre,
  type ArbreQuery,
  type CheminHierarchique,
  type LigneArbre,
  type EmployeStatut,
  type FicheOrganigramme,
  type OrganigrammeQuery,
  type Paginated,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ordreOrganigramme, whereOrganigramme } from './organigramme-query';

/**
 * Organigramme — vue tableau (HRP-049).
 *
 * **Aucune table.** `RG-ORG-01` l'exige, et c'est ce qui fait qu'il ne peut
 * pas se périmer : l'organisation est lue sur les liens manager et
 * département, à l'instant où on la demande. Une table dédiée aurait eu à
 * être resynchronisée à chaque réembauche, chaque départ, chaque mobilité —
 * et aurait fini par mentir un jour où personne ne regardait.
 *
 * La lecture sort de la portée d'autorisation pour la même raison que
 * l'annuaire (`HRP-041`) : la permission d'organigramme est accordée à tous en
 * portée `propre`, et sous cette portée chacun ne verrait que lui-même. Ce qui
 * rend la levée acceptable est la **projection** — nom, poste, rattachements,
 * statut : rien de personnel, rien de salarial (`CA-6`).
 */

/** Colonnes lues. Ce qui n'est pas ici ne sort pas. */
const COLONNES = {
  id: true,
  firstName: true,
  lastName: true,
  jobTitle: true,
  workEmail: true,
  departmentId: true,
  siteId: true,
  status: true,
  managerId: true,
  manager: { select: { firstName: true, lastName: true } },
} as const;

interface LigneOrganigramme {
  id: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  workEmail: string;
  departmentId: string;
  siteId: string;
  status: string;
  managerId: string | null;
  manager: { firstName: string; lastName: string } | null;
}

function fiche(ligne: LigneOrganigramme): FicheOrganigramme {
  return {
    id: ligne.id,
    prenom: ligne.firstName,
    nom: ligne.lastName,
    poste: ligne.jobTitle,
    emailPro: ligne.workEmail,
    departementId: ligne.departmentId,
    siteId: ligne.siteId,
    statut: ligne.status as EmployeStatut,
    managerId: ligne.managerId,
    managerNom: ligne.manager ? `${ligne.manager.firstName} ${ligne.manager.lastName}` : null,
  };
}

/**
 * La population regardée par l'arbre (`HRP-052`, CA-1).
 *
 * Sans filtre, tout le monde sauf les partis — `RG-ORG-02`. Avec, **ce
 * statut seul** : le statut demandé remplace le masquage par défaut plutôt
 * que de s'y ajouter, exactement comme dans la vue tableau, sans quoi
 * demander « parti » ne rendrait jamais rien.
 */
function population(statut?: EmployeStatut): EmployeStatut | { not: EmployeStatut } {
  return statut ?? { not: STATUT_TERMINAL };
}

@Injectable()
export class OrganigrammeService {
  constructor(private readonly prisma: PrismaService) {}

  /** Une page de l'organigramme, filtres combinés (`CA-1`, `CA-2`). */
  async tableau(query: OrganigrammeQuery): Promise<Paginated<FicheOrganigramme>> {
    const where = whereOrganigramme(query);

    // `await` à l'intérieur de la sortie de portée : une promesse Prisma ne
    // s'exécute qu'à sa résolution, et la rendre au contexte appelant la
    // ferait repasser par la portée qu'on vient de quitter.
    return runWithoutAuthzScope(async () => {
      const lignes = await this.prisma.db.employee.findMany({
        where,
        select: COLONNES,
        orderBy: ordreOrganigramme(query.tri, query.sens),
        ...toSkipTake(query),
      });
      const total = await this.prisma.db.employee.count({ where });

      return paginate((lignes as LigneOrganigramme[]).map(fiche), total, query);
    });
  }

  // -------------------------------------------------------------------------
  // Vue arbre — HRP-050
  // -------------------------------------------------------------------------

  /**
   * Un niveau d'arbre, à partir des racines ou d'un nœud donné.
   *
   * **En SQL récursif**, et non par N requêtes : descendre cinq niveaux à
   * coups d'appels successifs ferait un aller-retour par nœud, et
   * `NFR-PER-02` ne tiendrait pas sur deux mille dossiers.
   *
   * Conséquence à ne pas perdre de vue : le SQL brut **traverse l'extension
   * d'isolation sans être filtré**. Le `tenant_id` est donc posé à la main,
   * et il vient du contexte — jamais d'un paramètre d'appel. C'est la même
   * règle que `HierarchyService` (`HRP-017`).
   */
  async arbre(query: ArbreQuery): Promise<Arbre> {
    const tenantId = requireTenantId();
    const racine = query.racine ?? null;
    const statut = query.statut ?? null;
    // `CA-3` de `HRP-051` — une branche de département a pour sommet son
    // responsable ; à défaut, les employés du département dont le manager est
    // ailleurs, qui en sont les points d'entrée réels.
    const graines =
      racine !== null || query.departementId === undefined
        ? null
        : await this.grainesDuDepartement(query.departementId, query.statut);

    const lignes = await this.prisma.db.$queryRawUnsafe<
      {
        id: string;
        manager_id: string | null;
        first_name: string;
        last_name: string;
        job_title: string;
        department_id: string;
        site_id: string;
        status: string;
        profondeur: number;
        cycle: boolean;
      }[]
    >(
      `WITH RECURSIVE arbre AS (
         SELECT e."id", e."manager_id", e."first_name", e."last_name", e."job_title",
                e."department_id", e."site_id", e."status",
                0 AS profondeur, ARRAY[e."id"] AS chemin, false AS cycle
           FROM "employee" e
          WHERE e."tenant_id" = $1::uuid
            AND (($6::text IS NULL AND e."status" <> $4) OR e."status" = $6::employee_status)
            AND (CASE
                   WHEN $5::uuid[] IS NOT NULL THEN e."id" = ANY($5::uuid[])
                   WHEN $2::uuid IS NOT NULL THEN e."id" = $2::uuid
                   -- HRP-052, CA-1 — filtrer une population détache des
                   -- branches : est racine celui dont le manager n'est pas
                   -- dans la population regardée. Garder « sans manager »
                   -- viderait l'écran au moment même où l'on resserre.
                   WHEN $6::text IS NOT NULL THEN
                     e."manager_id" IS NULL
                     OR NOT EXISTS (
                       SELECT 1 FROM "employee" m
                        WHERE m."id" = e."manager_id"
                          AND m."tenant_id" = $1::uuid
                          AND m."status" = $6::employee_status
                     )
                   ELSE e."manager_id" IS NULL
                 END)
         UNION ALL
         SELECT e."id", e."manager_id", e."first_name", e."last_name", e."job_title",
                e."department_id", e."site_id", e."status",
                a.profondeur + 1, a.chemin || e."id", e."id" = ANY(a.chemin)
           FROM "employee" e
           JOIN arbre a ON e."manager_id" = a."id"
          WHERE e."tenant_id" = $1::uuid
            AND (($6::text IS NULL AND e."status" <> $4) OR e."status" = $6::employee_status)
            AND a.profondeur + 1 < $3::int
            -- Une ligne qui referme un cycle est rendue **une fois**, puis ne
            -- descend plus : la récursion s'arrête, et l'anomalie reste
            -- visible (CA-7). L'exclure tout à fait la rendrait muette.
            AND NOT a.cycle
       )
       SELECT * FROM arbre`,
      tenantId,
      racine,
      query.profondeur,
      STATUT_TERMINAL,
      graines,
      statut,
    );

    const plates: LigneArbre[] = lignes.map((ligne) => ({
      id: ligne.id,
      managerId: ligne.manager_id,
      prenom: ligne.first_name,
      nom: ligne.last_name,
      poste: ligne.job_title,
      departementId: ligne.department_id,
      siteId: ligne.site_id,
      statut: ligne.status as EmployeStatut,
      profondeur: ligne.profondeur,
      cycle: ligne.cycle,
    }));

    return construireLArbre(
      plates,
      await this.compterLesEnfants(
        plates.map((l) => l.id),
        query.statut,
      ),
    );
  }

  /**
   * Collaborateurs directs de chaque nœud chargé.
   *
   * C'est ce compte — et non le nombre d'enfants réellement descendus — qui
   * décide si un nœud est dépliable (`CA-1`). Une requête groupée plutôt
   * qu'une par nœud : le chargement progressif ne doit pas se payer en
   * allers-retours.
   */
  private async compterLesEnfants(
    ids: readonly string[],
    statut?: EmployeStatut,
  ): Promise<Record<string, number>> {
    if (ids.length === 0) return {};

    const groupes = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.groupBy({
        by: ['managerId'],
        // Le compte suit le filtre : un nœud annonçant trois collaborateurs
        // et n'en dépliant qu'un se lirait comme une panne (`HRP-052`).
        where: { managerId: { in: [...ids] }, status: population(statut) },
        _count: { _all: true },
      }),
    );

    const comptes: Record<string, number> = {};
    for (const groupe of groupes) {
      if (groupe.managerId) comptes[groupe.managerId] = groupe._count._all;
    }
    return comptes;
  }

  /**
   * Points d'entrée d'une branche de département (`HRP-051`, CA-3).
   *
   * Le responsable désigné s'il existe. Sinon, les employés du département
   * dont le manager n'en fait pas partie : ce sont eux qui rattachent la
   * branche au reste de l'organisation, et prendre « tous ceux sans manager »
   * donnerait un arbre vide dès que le département en a un.
   */
  private async grainesDuDepartement(
    departementId: string,
    statut?: EmployeStatut,
  ): Promise<string[]> {
    return runWithoutAuthzScope(async () => {
      const departement = await this.prisma.db.department.findFirst({
        where: { id: departementId },
        select: { managerEmployeeId: true },
      });
      if (departement?.managerEmployeeId) {
        // Le responsable n'est un sommet que s'il appartient à la population
        // regardée : sous filtre « en préavis », un responsable actif serait
        // une racine hors sélection.
        const responsable = await this.prisma.db.employee.findFirst({
          where: { id: departement.managerEmployeeId, status: population(statut) },
          select: { id: true },
        });
        if (responsable) return [responsable.id];
      }

      const membres = await this.prisma.db.employee.findMany({
        where: { departmentId: departementId, status: population(statut) },
        select: { id: true, managerId: true },
      });
      const dedans = new Set(membres.map((membre) => membre.id));

      return membres
        .filter((membre) => membre.managerId === null || !dedans.has(membre.managerId))
        .map((membre) => membre.id);
    });
  }

  // -------------------------------------------------------------------------
  // Chemin hiérarchique — HRP-051
  // -------------------------------------------------------------------------

  /**
   * Remonte la chaîne de management d'une personne jusqu'à sa racine, et rend
   * **exactement** de quoi afficher ce chemin déplié (`CA-1`, `CA-4`).
   *
   * La remontée se fait en SQL récursif, en une fois : la faire en boucle
   * applicative coûterait un aller-retour par niveau, et c'est précisément au
   * huitième que la question se pose.
   *
   * La descente, elle, est **limitée aux enfants directs des nœuds du
   * chemin** : afficher où se situe quelqu'un ne doit pas faire descendre
   * l'organisation entière.
   */
  async chemin(employeId: string): Promise<CheminHierarchique> {
    const tenantId = requireTenantId();

    const remontee = await this.prisma.db.$queryRawUnsafe<
      { id: string; manager_id: string | null; profondeur: number; cycle: boolean }[]
    >(
      `WITH RECURSIVE remontee AS (
         SELECT e."id", e."manager_id", 0 AS profondeur, ARRAY[e."id"] AS chemin, false AS cycle
           FROM "employee" e
          WHERE e."tenant_id" = $1::uuid AND e."id" = $2::uuid AND e."status" <> $3
         UNION ALL
         SELECT m."id", m."manager_id", r.profondeur + 1, r.chemin || m."id",
                m."id" = ANY(r.chemin)
           FROM "employee" m
           JOIN remontee r ON r."manager_id" = m."id"
          WHERE m."tenant_id" = $1::uuid
            AND m."status" <> $3
            AND r.profondeur + 1 <= $4::int
            -- Une anomalie de données (HRP-050, CA-7) arrête la remontée au
            -- lieu de la faire tourner en rond.
            AND NOT r.cycle
       )
       SELECT "id", "manager_id", profondeur, cycle FROM remontee ORDER BY profondeur DESC`,
      tenantId,
      employeId,
      STATUT_TERMINAL,
      PROFONDEUR_ARBRE_MAX,
    );

    if (remontee.length === 0) throw ApiException.notFound('employe');

    const tronque = remontee.some((ligne) => ligne.cycle);
    // De la racine à la personne : c'est l'ordre de lecture, et celui dans
    // lequel l'écran déplie.
    const chemin = remontee.filter((ligne) => !ligne.cycle).map((ligne) => ligne.id);

    return { chemin, arbre: await this.arbreDuChemin(chemin), tronque };
  }

  /**
   * L'arbre réduit au chemin : chaque nœud du chemin, et leurs enfants
   * directs.
   *
   * Les frères sont rendus parce qu'un organigramme qui n'afficherait que la
   * ligne directe ne montrerait pas une position, seulement une filiation.
   */
  private async arbreDuChemin(chemin: readonly string[]): Promise<Arbre> {
    if (chemin.length === 0) return { racines: [], anomalies: [] };

    const lignes = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findMany({
        where: {
          status: { not: STATUT_TERMINAL },
          OR: [{ id: { in: [...chemin] } }, { managerId: { in: [...chemin] } }],
        },
        select: COLONNES,
      }),
    );

    const rang = new Map(chemin.map((id, index) => [id, index]));
    const plates: LigneArbre[] = (lignes as LigneOrganigramme[]).map((ligne) => ({
      id: ligne.id,
      managerId: ligne.managerId,
      prenom: ligne.firstName,
      nom: ligne.lastName,
      poste: ligne.jobTitle,
      departementId: ligne.departmentId,
      siteId: ligne.siteId,
      statut: ligne.status as EmployeStatut,
      // Seule la racine du chemin est une semence ; tout le reste se rattache.
      profondeur: rang.get(ligne.id) ?? chemin.length,
      cycle: false,
    }));

    return construireLArbre(plates, await this.compterLesEnfants(plates.map((l) => l.id)));
  }
}

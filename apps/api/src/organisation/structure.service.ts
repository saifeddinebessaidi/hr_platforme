import { Injectable, Optional } from '@nestjs/common';
import {
  REFUS_CONGES,
  cleLibelle,
  REFUS_STRUCTURE,
  type CreerDepartementInput,
  type CreerEquipeInput,
  type CreerGradeInput,
  type CreerRoleRhInput,
  type CreerSiteInput,
  type DepartementFiche,
  type EffectifDepartement,
  type EquipeFiche,
  type GradeFiche,
  type ModifierDepartementInput,
  type ModifierGradeInput,
  type ModifierSiteInput,
  type NatureCode,
  type RenommerStructureInput,
  type RoleRhFiche,
  type SiteFiche,
  type StructureStatut,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { annoncerCode, attribuerCode } from '../common/codes';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  compterCitations,
  refuserSiCite as refuserSiCiteCommun,
  type TableCitante,
} from './citations';
import { creeraitUneBoucle, tableDesParents } from '../common/hierarchie';

/**
 * Sites, départements et grades : les trois entités de référence de
 * l'entreprise (HRP-033).
 *
 * Elles arrivent **avant** les employés (`HRP-036`) parce qu'un employé s'y
 * rattache dès sa création. L'écran qui les édite est `HRP-034` ; ce service
 * porte les règles, pour qu'elles ne dépendent pas de l'écran — l'import CSV
 * (`HRP-047`) et l'assistant de création d'entreprise (`HRP-048`) écriront les
 * mêmes lignes sans repasser par un formulaire.
 *
 * Deux règles tiennent tout le reste :
 *
 *  • **une hiérarchie de départements ne se referme pas sur elle-même**
 *    (`CA-1`), vérifié sur l'état lu en base par une fonction pure ;
 *  • **rien ne se supprime dès que c'est cité** (`CA-2`) — archiver retire des
 *    listes de saisie sans toucher aux dossiers qui citent la ligne.
 *
 * L'isolation tenant n'apparaît nulle part dans ce fichier, et c'est voulu :
 * l'extension Prisma (`HRP-011`) pose le `tenant_id` sur chaque requête. Deux
 * entreprises peuvent donc nommer leur département « Produit » sans se gêner
 * (`CA-3`), et une ligne d'une autre entreprise est simplement introuvable —
 * **404, jamais 403**.
 */

/** Une colonne qui cite une entité de structure. Décrite dans `citations.ts`. */
export type { TableCitante };

/**
 * Qui cite quoi.
 *
 * `employee` **n'existe pas encore** : elle arrive avec `HRP-036`. Décrite
 * ici plutôt qu'attendue, exactement comme `HierarchyService` décrit la même
 * table pour la résolution de portée — le jour où elle existera, seule cette
 * constante aura eu à l'attendre, et le refus de `CA-2` marchera sans qu'une
 * ligne de ce service change.
 */
export interface SourcesCitantes {
  site: readonly TableCitante[];
  departement: readonly TableCitante[];
  grade: readonly TableCitante[];
}

export const CITATIONS_EMPLOYE: SourcesCitantes = {
  site: [{ table: 'employee', column: 'site_id' }],
  departement: [{ table: 'employee', column: 'department_id' }],
  grade: [{ table: 'employee', column: 'grade_id' }],
};

/** Un dossier cite son équipe et son rôle. */
const CITATIONS_EQUIPE: readonly TableCitante[] = [{ table: 'employee', column: 'team_id' }];
const CITATIONS_ROLE: readonly TableCitante[] = [{ table: 'employee', column: 'job_role_id' }];

/** Les natures de code que ce service attribue. */
type NatureStructure = Extract<NatureCode, 'SITE' | 'DEPARTEMENT' | 'EQUIPE' | 'ROLE_RH' | 'GRADE'>;

/** Le client de transaction, vu par ce service. */
export type ClientStructure = Pick<
  PrismaService['db'],
  'site' | 'department' | 'team' | 'jobRole' | 'grade' | 'journalAudit'
> &
  ClientAudit;

/** Code d'erreur PostgreSQL d'une violation d'unicité, remonté par Prisma. */
const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

/** `Decimal` de Prisma, ou `null`. Le journal et le contrat veulent du texte. */
function montant(valeur: { toFixed(decimales: number): string } | null): string | null {
  return valeur === null ? null : valeur.toFixed(2);
}

@Injectable()
export class StructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    // `@Optional()` : ce n'est pas un service injectable mais une description
    // de tables. La suite d'intégration y substitue une table témoin tant que
    // `employee` n'existe pas (`HRP-036`).
    @Optional() private readonly citations: SourcesCitantes = CITATIONS_EMPLOYE,
  ) {}

  // -------------------------------------------------------------------------
  // Sites
  // -------------------------------------------------------------------------

  async listerSites(inclureArchives = false): Promise<SiteFiche[]> {
    const lignes = await this.prisma.db.site.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
      include: CALENDRIER_DU_SITE,
    });
    return lignes.map(ficheSite);
  }

  async creerSite(input: CreerSiteInput): Promise<SiteFiche> {
    // Sans calendrier nommé, celui du pays s'il existe : un site oublié sans
    // jours fériés ne se découvre qu'au premier décompte.
    const calendrierId = input.calendrierJoursFeries
      ? await this.resoudreCalendrier(input.calendrierJoursFeries)
      : await this.calendrierDuPays(input.pays);

    return this.prisma.db.$transaction(async (tx) => {
      const code = input.code ?? (await this.attribuer(tx, 'SITE'));
      this.refuserNomEnDouble(await tx.site.findMany({ select: NOMMEE }), input.nom);
      const site = await this.creerOuRefuserLeDouble(
        () =>
          tx.site.create({
            data: {
              // Écrit explicitement parce que le type Prisma l'exige ; la
              // valeur est de toute façon réécrite sur le tenant en portée par
              // l'extension d'isolation (`HRP-011`).
              tenantId: requireTenantId(),
              code,
              name: input.nom,
              country: input.pays,
              city: input.ville,
              timeZone: input.fuseau,
              holidayCalendarId: calendrierId,
            },
            include: CALENDRIER_DU_SITE,
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `site code "${code}"`,
      );

      const fiche = ficheSite(site);
      await this.consigner(tx, AUDIT_RESOURCES.SITE, AUDIT_ACTIONS.CREER, fiche.id, null, fiche);
      return fiche;
    });
  }

  async modifierSite(id: string, input: ModifierSiteInput): Promise<SiteFiche> {
    // Résolu **avant** la transaction et par le client filtré : un calendrier
    // d'une autre entreprise est invisible, donc inconnu, donc refusé.
    const calendrierId =
      input.calendrierJoursFeries === undefined
        ? undefined
        : await this.resoudreCalendrier(input.calendrierJoursFeries);

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.site.findFirst({ where: { id }, include: CALENDRIER_DU_SITE });
      if (!avant) throw ApiException.notFound('site');
      if (input.nom !== undefined) {
        this.refuserNomEnDouble(await tx.site.findMany({ select: NOMMEE }), input.nom, id);
      }

      // Le pays change et personne ne nomme de calendrier : celui de l'ancien
      // pays n'a plus de raison de décider des jours fériés.
      const calendrier =
        calendrierId === undefined && input.pays !== undefined && input.pays !== avant.country
          ? await this.calendrierDuPays(input.pays)
          : calendrierId;

      const apres = await tx.site.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.pays !== undefined ? { country: input.pays } : {}),
          ...(input.ville !== undefined ? { city: input.ville } : {}),
          ...(input.fuseau !== undefined ? { timeZone: input.fuseau } : {}),
          ...(calendrier !== undefined ? { holidayCalendarId: calendrier } : {}),
        },
        include: CALENDRIER_DU_SITE,
      });

      const fiche = ficheSite(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.SITE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheSite(avant),
        fiche,
      );
      return fiche;
    });
  }

  /** Archive ou réactive un site. Aucun dossier n'est touché. */
  async changerStatutSite(id: string, statut: StructureStatut): Promise<SiteFiche> {
    return this.changerStatut(AUDIT_RESOURCES.SITE, id, statut, {
      lire: (tx) => tx.site.findFirst({ where: { id }, include: CALENDRIER_DU_SITE }),
      ecrire: (tx) =>
        tx.site.update({ where: { id }, data: { status: statut }, include: CALENDRIER_DU_SITE }),
      fiche: ficheSite,
      nom: 'site',
    });
  }

  /** Supprime un site **inutilisé**. Cité quelque part : refus (`CA-2`). */
  async supprimerSite(id: string): Promise<void> {
    const site = await this.prisma.db.site.findFirst({ where: { id }, select: { id: true } });
    if (!site) throw ApiException.notFound('site');

    await this.refuserSiCite('site', this.citations.site, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.site.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.SITE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Départements
  // -------------------------------------------------------------------------

  async listerDepartements(inclureArchives = false): Promise<DepartementFiche[]> {
    const lignes = await this.prisma.db.department.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
    });
    return lignes.map(ficheDepartement);
  }

  async creerDepartement(input: CreerDepartementInput): Promise<DepartementFiche> {
    const parentId = input.parentId ?? null;
    // Lu **avant** la transaction d'écriture et par le client filtré : un
    // parent d'une autre entreprise est invisible, donc introuvable, donc 404.
    if (parentId !== null) await this.exigerDepartement(parentId);

    return this.prisma.db.$transaction(async (tx) => {
      const code = input.code ?? (await this.attribuer(tx, 'DEPARTEMENT'));
      this.refuserNomEnDouble(await tx.department.findMany({ select: NOMMEE }), input.nom);
      const departement = await this.creerOuRefuserLeDouble(
        () =>
          tx.department.create({
            data: { tenantId: requireTenantId(), code, name: input.nom, parentId },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `department code "${code}"`,
      );

      const fiche = ficheDepartement(departement);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        fiche,
      );
      return fiche;
    });
  }

  /**
   * Modifie un département, **boucle refusée** (`CA-1`).
   *
   * La boucle est cherchée sur toute la chaîne, pas seulement sur le parent
   * immédiat : « A parent de B, puis B parent de A » se voit à l'œil nu, mais
   * « A → B → C, puis A sous C » est exactement la même faute trois écrans
   * plus loin.
   */
  async modifierDepartement(
    id: string,
    input: ModifierDepartementInput,
  ): Promise<DepartementFiche> {
    const avant = await this.exigerDepartement(id);

    if (input.parentId !== undefined) {
      const nouveauParent = input.parentId ?? null;
      if (nouveauParent !== null) await this.exigerDepartement(nouveauParent);

      const liens = await this.prisma.db.department.findMany({
        select: { id: true, parentId: true },
      });

      if (creeraitUneBoucle(tableDesParents(liens), id, nouveauParent)) {
        throw ApiException.conflict(`department ${id} cannot descend from its own subtree`, [
          { field: 'parentId', rule: REFUS_STRUCTURE.BOUCLE_DEPARTEMENT },
        ]);
      }
    }

    return this.prisma.db.$transaction(async (tx) => {
      if (input.nom !== undefined) {
        this.refuserNomEnDouble(await tx.department.findMany({ select: NOMMEE }), input.nom, id);
      }
      const apres = await tx.department.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId ?? null } : {}),
        },
      });

      const fiche = ficheDepartement(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheDepartement(avant),
        fiche,
      );
      return fiche;
    });
  }

  async changerStatutDepartement(id: string, statut: StructureStatut): Promise<DepartementFiche> {
    return this.changerStatut(AUDIT_RESOURCES.DEPARTEMENT, id, statut, {
      lire: (tx) => tx.department.findFirst({ where: { id } }),
      ecrire: (tx) => tx.department.update({ where: { id }, data: { status: statut } }),
      fiche: ficheDepartement,
      nom: 'department',
    });
  }

  /**
   * Supprime un département **vide** (`CA-2`).
   *
   * Deux citations le retiennent : ses sous-départements, et les employés qui
   * s'y rattachent. La seconde n'est comptable que lorsque `employee` existe
   * (`HRP-036`) — d'ici là elle vaut zéro, et la clé étrangère `Restrict`
   * posée par ce ticket reste le dernier rempart quoi qu'il arrive.
   */
  async supprimerDepartement(id: string): Promise<void> {
    await this.exigerDepartement(id);

    const enfants = await this.prisma.db.department.count({ where: { parentId: id } });
    if (enfants > 0) {
      throw ApiException.conflict(`department ${id} still has ${enfants} child department(s)`, [
        { field: 'id', rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { enfants } },
      ]);
    }

    const equipes = await this.prisma.db.team.count({ where: { departmentId: id } });
    if (equipes > 0) {
      throw ApiException.conflict(`department ${id} still has ${equipes} team(s)`, [
        { field: 'id', rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { equipes } },
      ]);
    }

    await this.refuserSiCite('department', this.citations.departement, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.department.delete({ where: { id } });
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.SUPPRIMER,
        id,
        null,
        null,
      );
    });
  }

  /**
   * Nombre d'employés rattachés à un département.
   *
   * Exposé pour l'avertissement d'archivage de `HRP-034` (CA-3) : « ce
   * département porte 14 employés, confirmez-vous ? ». Vaut zéro tant que
   * `employee` n'existe pas.
   */
  async compterEmployesDuDepartement(id: string): Promise<number> {
    return compterCitations(this.prisma, this.citations.departement, id);
  }

  /**
   * Ce que porte un département, au moment de décider de l'archiver
   * (`HRP-034`, CA-3).
   *
   * Les deux chiffres, pas seulement les employés : archiver une branche
   * laisse ses sous-départements rattachés à une ligne hors d'usage, et c'est
   * une conséquence qu'il vaut mieux lire avant de confirmer qu'après.
   */
  async effectifDepartement(id: string): Promise<EffectifDepartement> {
    await this.exigerDepartement(id);

    const [employes, equipes, sousDepartements] = await Promise.all([
      this.compterEmployesDuDepartement(id),
      this.prisma.db.team.count({ where: { departmentId: id } }),
      this.prisma.db.department.count({ where: { parentId: id } }),
    ]);

    return { employes, equipes, sousDepartements };
  }

  // -------------------------------------------------------------------------
  // Équipes — un cran sous le département
  // -------------------------------------------------------------------------

  async listerEquipes(inclureArchives = false): Promise<EquipeFiche[]> {
    const lignes = await this.prisma.db.team.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
    });
    return lignes.map(ficheEquipe);
  }

  async creerEquipe(input: CreerEquipeInput): Promise<EquipeFiche> {
    const departement = await this.exigerDepartement(input.departementId);
    this.refuserParentArchive('departementId', departement.status);

    return this.prisma.db.$transaction(async (tx) => {
      const code = input.code ?? (await this.attribuer(tx, 'EQUIPE'));
      const voisines = await tx.team.findMany({
        where: { departmentId: input.departementId },
        select: NOMMEE,
      });
      this.refuserNomEnDouble(voisines, input.nom);

      const equipe = await this.creerOuRefuserLeDouble(
        () =>
          tx.team.create({
            data: {
              tenantId: requireTenantId(),
              code,
              name: input.nom,
              departmentId: input.departementId,
            },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `team code "${code}"`,
      );

      const fiche = ficheEquipe(equipe);
      await this.consigner(tx, AUDIT_RESOURCES.EQUIPE, AUDIT_ACTIONS.CREER, fiche.id, null, fiche);
      return fiche;
    });
  }

  async renommerEquipe(id: string, input: RenommerStructureInput): Promise<EquipeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.team.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('team');

      const voisines = await tx.team.findMany({
        where: { departmentId: avant.departmentId },
        select: NOMMEE,
      });
      this.refuserNomEnDouble(voisines, input.nom, id);

      const fiche = ficheEquipe(await tx.team.update({ where: { id }, data: { name: input.nom } }));
      await this.consigner(
        tx,
        AUDIT_RESOURCES.EQUIPE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheEquipe(avant),
        fiche,
      );
      return fiche;
    });
  }

  async changerStatutEquipe(id: string, statut: StructureStatut): Promise<EquipeFiche> {
    return this.changerStatut(AUDIT_RESOURCES.EQUIPE, id, statut, {
      lire: (tx) => tx.team.findFirst({ where: { id } }),
      ecrire: (tx) => tx.team.update({ where: { id }, data: { status: statut } }),
      fiche: ficheEquipe,
      nom: 'team',
    });
  }

  async supprimerEquipe(id: string): Promise<void> {
    const equipe = await this.prisma.db.team.findFirst({ where: { id }, select: { id: true } });
    if (!equipe) throw ApiException.notFound('team');

    const roles = await this.prisma.db.jobRole.count({ where: { teamId: id } });
    if (roles > 0) {
      throw ApiException.conflict(`team ${id} still has ${roles} role(s)`, [
        { field: 'id', rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { roles } },
      ]);
    }
    await this.refuserSiCite('team', CITATIONS_EQUIPE, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.team.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.EQUIPE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Rôles RH — un cran sous l'équipe
  // -------------------------------------------------------------------------

  async listerRoles(inclureArchives = false): Promise<RoleRhFiche[]> {
    const lignes = await this.prisma.db.jobRole.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
    });
    return lignes.map(ficheRole);
  }

  async creerRole(input: CreerRoleRhInput): Promise<RoleRhFiche> {
    const equipe = await this.prisma.db.team.findFirst({ where: { id: input.equipeId } });
    if (!equipe) throw ApiException.notFound('team');
    this.refuserParentArchive('equipeId', equipe.status);

    return this.prisma.db.$transaction(async (tx) => {
      const code = input.code ?? (await this.attribuer(tx, 'ROLE_RH'));
      const voisins = await tx.jobRole.findMany({
        where: { teamId: input.equipeId },
        select: NOMMEE,
      });
      this.refuserNomEnDouble(voisins, input.nom);

      const role = await this.creerOuRefuserLeDouble(
        () =>
          tx.jobRole.create({
            data: { tenantId: requireTenantId(), code, name: input.nom, teamId: input.equipeId },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `job role code "${code}"`,
      );

      const fiche = ficheRole(role);
      await this.consigner(tx, AUDIT_RESOURCES.ROLE_RH, AUDIT_ACTIONS.CREER, fiche.id, null, fiche);
      return fiche;
    });
  }

  /**
   * Renomme un rôle. Les dossiers qui le portent gardent leur intitulé de
   * poste : celui-ci est un fait daté, que l'historique raconte.
   */
  async renommerRole(id: string, input: RenommerStructureInput): Promise<RoleRhFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.jobRole.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('job role');

      const voisins = await tx.jobRole.findMany({
        where: { teamId: avant.teamId },
        select: NOMMEE,
      });
      this.refuserNomEnDouble(voisins, input.nom, id);

      const fiche = ficheRole(
        await tx.jobRole.update({ where: { id }, data: { name: input.nom } }),
      );
      await this.consigner(
        tx,
        AUDIT_RESOURCES.ROLE_RH,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheRole(avant),
        fiche,
      );
      return fiche;
    });
  }

  async changerStatutRole(id: string, statut: StructureStatut): Promise<RoleRhFiche> {
    return this.changerStatut(AUDIT_RESOURCES.ROLE_RH, id, statut, {
      lire: (tx) => tx.jobRole.findFirst({ where: { id } }),
      ecrire: (tx) => tx.jobRole.update({ where: { id }, data: { status: statut } }),
      fiche: ficheRole,
      nom: 'job role',
    });
  }

  async supprimerRole(id: string): Promise<void> {
    const role = await this.prisma.db.jobRole.findFirst({ where: { id }, select: { id: true } });
    if (!role) throw ApiException.notFound('job role');
    await this.refuserSiCite('job role', CITATIONS_ROLE, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.jobRole.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.ROLE_RH, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Codes
  // -------------------------------------------------------------------------

  /** Le code qu'aurait la prochaine ligne. Il s'affiche, il ne se réserve pas. */
  async prochainCode(nature: NatureStructure): Promise<string> {
    return annoncerCode(nature, (prefixe) => this.codes(this.prisma.db, nature, prefixe));
  }

  private async attribuer(tx: ClientStructure, nature: NatureStructure): Promise<string> {
    return attribuerCode(tx, nature, (prefixe) => this.codes(tx, nature, prefixe));
  }

  private async codes(
    client: ClientStructure,
    nature: NatureStructure,
    prefixe: string,
  ): Promise<string[]> {
    const requete = {
      where: { code: { startsWith: `${prefixe}-` } },
      select: { code: true },
    } as const;
    const lignes =
      nature === 'SITE'
        ? await client.site.findMany(requete)
        : nature === 'DEPARTEMENT'
          ? await client.department.findMany(requete)
          : nature === 'EQUIPE'
            ? await client.team.findMany(requete)
            : nature === 'ROLE_RH'
              ? await client.jobRole.findMany(requete)
              : await client.grade.findMany(requete);
    return lignes.map((ligne) => ligne.code);
  }

  // -------------------------------------------------------------------------
  // Grades
  // -------------------------------------------------------------------------

  async listerGrades(inclureArchives = false): Promise<GradeFiche[]> {
    const lignes = await this.prisma.db.grade.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ level: 'asc' }],
    });
    return lignes.map(ficheGrade);
  }

  async creerGrade(input: CreerGradeInput): Promise<GradeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const code = input.code ?? (await this.attribuer(tx, 'GRADE'));
      this.refuserNomEnDouble(await tx.grade.findMany({ select: NOMMEE }), input.nom);
      const niveau =
        input.niveau ??
        ((await tx.grade.findFirst({ orderBy: { level: 'desc' }, select: { level: true } }))
          ?.level ?? 0) + 1;
      const grade = await this.creerOuRefuserLeDouble(
        () =>
          tx.grade.create({
            data: {
              tenantId: requireTenantId(),
              code,
              name: input.nom,
              level: niveau,
              salaryMin: input.salaireMin ?? null,
              salaryMax: input.salaireMax ?? null,
            },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `grade code "${code}" or level ${niveau}`,
      );

      const fiche = ficheGrade(grade);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.GRADE,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        fiche,
        CHAMPS_SALAIRE,
      );
      return fiche;
    });
  }

  async modifierGrade(id: string, input: ModifierGradeInput): Promise<GradeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.grade.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('grade');
      if (input.nom !== undefined) {
        this.refuserNomEnDouble(await tx.grade.findMany({ select: NOMMEE }), input.nom, id);
      }

      const apres = await this.creerOuRefuserLeDouble(
        () =>
          tx.grade.update({
            where: { id },
            data: {
              ...(input.nom !== undefined ? { name: input.nom } : {}),
              ...(input.niveau !== undefined ? { level: input.niveau } : {}),
              ...(input.salaireMin !== undefined ? { salaryMin: input.salaireMin ?? null } : {}),
              ...(input.salaireMax !== undefined ? { salaryMax: input.salaireMax ?? null } : {}),
            },
          }),
        REFUS_STRUCTURE.NIVEAU_EN_DOUBLE,
        `grade level ${String(input.niveau)}`,
      );

      const fiche = ficheGrade(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.GRADE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheGrade(avant),
        fiche,
        CHAMPS_SALAIRE,
      );
      return fiche;
    });
  }

  async changerStatutGrade(id: string, statut: StructureStatut): Promise<GradeFiche> {
    return this.changerStatut(AUDIT_RESOURCES.GRADE, id, statut, {
      lire: (tx) => tx.grade.findFirst({ where: { id } }),
      ecrire: (tx) => tx.grade.update({ where: { id }, data: { status: statut } }),
      fiche: ficheGrade,
      nom: 'grade',
      champsSensibles: CHAMPS_SALAIRE,
    });
  }

  async supprimerGrade(id: string): Promise<void> {
    const grade = await this.prisma.db.grade.findFirst({ where: { id }, select: { id: true } });
    if (!grade) throw ApiException.notFound('grade');

    await this.refuserSiCite('grade', this.citations.grade, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.grade.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.GRADE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Fabrique commune
  // -------------------------------------------------------------------------

  /**
   * Un **code** de calendrier devient un identifiant, ou rien (`HRP-056`,
   * CA-3).
   *
   * Le contrat porte le code et non l'identifiant : c'est la référence stable
   * d'une entité de référence, celle que citent déjà les fichiers d'import. Un
   * code inconnu est refusé plutôt qu'ignoré — accepter en silence laisserait
   * un site sans jours fériés sans que personne le sache, et c'est au moment
   * du décompte, six mois plus tard, que cela se verrait.
   */
  private async resoudreCalendrier(code: string | null | undefined): Promise<string | null> {
    if (code === null || code === undefined || code === '') return null;

    const calendrier = await this.prisma.db.holidayCalendar.findFirst({
      where: { code },
      select: { id: true },
    });
    if (!calendrier) {
      throw ApiException.validation([
        { field: 'calendrierJoursFeries', rule: REFUS_CONGES.CALENDRIER_INCONNU, params: { code } },
      ]);
    }

    return calendrier.id;
  }

  /** Le calendrier actif du pays, s'il y en a un. */
  private async calendrierDuPays(pays: string): Promise<string | null> {
    const calendrier = await this.prisma.db.holidayCalendar.findFirst({
      where: { country: pays, status: 'ACTIVE' },
      orderBy: { code: 'asc' },
      select: { id: true },
    });
    return calendrier?.id ?? null;
  }

  /**
   * Refuse un second « Tech » à côté du premier, accents et casse ignorés.
   *
   * Les lignes archivées comptent, et le refus le dit : ce n'est pas une
   * nouvelle ligne qu'il faut créer, c'est l'ancienne qu'il faut réactiver.
   */
  private refuserNomEnDouble(
    voisines: readonly { id: string; name: string; status: StructureStatut }[],
    nom: string,
    saufId?: string,
  ): void {
    const cle = cleLibelle(nom);
    const double = voisines.find((ligne) => ligne.id !== saufId && cleLibelle(ligne.name) === cle);
    if (!double) return;

    throw ApiException.conflict(`"${nom}" already exists`, [
      {
        field: 'nom',
        rule: REFUS_STRUCTURE.NOM_EN_DOUBLE,
        params: { nom: double.name, archivee: double.status === 'ARCHIVED' ? 'oui' : 'non' },
      },
    ]);
  }

  private refuserParentArchive(champ: string, statut: StructureStatut): void {
    if (statut !== 'ARCHIVED') return;
    throw ApiException.conflict(`${champ} refers to an archived record`, [
      { field: champ, rule: REFUS_STRUCTURE.PARENT_ARCHIVE },
    ]);
  }

  /** Lit un département de l'entreprise en portée, ou lève un 404. */
  private async exigerDepartement(id: string) {
    const departement = await this.prisma.db.department.findFirst({ where: { id } });
    if (!departement) throw ApiException.notFound('department');
    return departement;
  }

  /**
   * Archivage et réactivation, identiques pour les trois entités.
   *
   * Archiver **ne supprime rien** et ne touche aucun dossier : la ligne sort
   * des listes de saisie, les employés qui la citent la citent toujours. C'est
   * la même règle que la suspension d'une entreprise (`HRP-021`).
   */
  private async changerStatut<TLigne extends { id: string; status: StructureStatut }, TFiche>(
    resourceType: string,
    id: string,
    statut: StructureStatut,
    operations: {
      lire: (tx: ClientStructure) => Promise<TLigne | null>;
      ecrire: (tx: ClientStructure) => Promise<TLigne>;
      fiche: (ligne: TLigne) => TFiche;
      nom: string;
      champsSensibles?: readonly string[];
    },
  ): Promise<TFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await operations.lire(tx);
      if (!avant) throw ApiException.notFound(operations.nom);

      const apres = await operations.ecrire(tx);
      const fiche = operations.fiche(apres);

      await this.consigner(
        tx,
        resourceType,
        statut === 'ARCHIVED' ? AUDIT_ACTIONS.ARCHIVER : AUDIT_ACTIONS.MODIFIER,
        id,
        operations.fiche(avant) as unknown as Valeurs,
        fiche as unknown as Valeurs,
        operations.champsSensibles,
      );
      return fiche;
    });
  }

  /**
   * Traduit une violation d'unicité en **409 nommé**.
   *
   * La vérification préalable serait plus bavarde mais pas plus sûre : entre
   * le `SELECT` et l'`INSERT`, deux onglets ouverts suffisent. L'index unique
   * est l'arbitre ; ce qui se code ici, c'est la phrase rendue à l'écran.
   */
  private async creerOuRefuserLeDouble<T>(
    operation: () => Promise<T>,
    regle: string,
    description: string,
  ): Promise<T> {
    try {
      return await operation();
    } catch (erreur) {
      if (estViolationDUnicite(erreur)) {
        throw ApiException.conflict(`${description} already exists in this tenant`, [
          { field: 'code', rule: regle },
        ]);
      }
      throw erreur;
    }
  }

  /**
   * Refuse la suppression dès qu'une ligne cite l'entité (`CA-2`).
   *
   * Le comptage lui-même vit dans `citations.ts` : il sert aussi aux champs
   * personnalisés (`HRP-035`), et deux copies d'une règle d'intégrité
   * finissent par ne plus dire la même chose.
   */
  private async refuserSiCite(
    nom: string,
    sources: readonly TableCitante[],
    id: string,
  ): Promise<void> {
    await refuserSiCiteCommun(this.prisma, nom, sources, id, REFUS_STRUCTURE.ENTITE_REFERENCEE);
  }

  /** Une entrée d'audit, dans la transaction de l'opération (`HRP-026`, CA-4). */
  private async consigner(
    tx: ClientStructure,
    resourceType: string,
    action: string,
    resourceId: string,
    before: unknown,
    after: unknown,
    champsSensibles?: readonly string[],
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType,
        resourceId,
        action,
        before: (before as Valeurs | null) ?? null,
        after: (after as Valeurs | null) ?? null,
        ...(champsSensibles ? { sensitiveFields: champsSensibles } : {}),
      },
      tx,
    );
  }
}

/** Le site rend le **code** de son calendrier, jamais l'identifiant. */
const CALENDRIER_DU_SITE = { holidayCalendar: { select: { code: true } } } as const;

/** Ce que le contrôle de doublon lit. */
const NOMMEE = { id: true, name: true, status: true } as const;

/** Champs dont la valeur est masquée au journal sans `employes.salaire.consulter`. */
const CHAMPS_SALAIRE = ['salaireMin', 'salaireMax'] as const;

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

function ficheSite(ligne: {
  id: string;
  code: string;
  name: string;
  country: string;
  city: string;
  timeZone: string;
  holidayCalendar: { code: string } | null;
  status: StructureStatut;
}): SiteFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    pays: ligne.country,
    ville: ligne.city,
    fuseau: ligne.timeZone,
    calendrierJoursFeries: ligne.holidayCalendar?.code ?? null,
    statut: ligne.status,
  };
}

function ficheDepartement(ligne: {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  managerEmployeeId: string | null;
  status: StructureStatut;
}): DepartementFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    parentId: ligne.parentId,
    responsableEmployeId: ligne.managerEmployeeId,
    statut: ligne.status,
  };
}

function ficheEquipe(ligne: {
  id: string;
  code: string;
  name: string;
  departmentId: string;
  status: StructureStatut;
}): EquipeFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    departementId: ligne.departmentId,
    statut: ligne.status,
  };
}

function ficheRole(ligne: {
  id: string;
  code: string;
  name: string;
  teamId: string;
  status: StructureStatut;
}): RoleRhFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    equipeId: ligne.teamId,
    statut: ligne.status,
  };
}

function ficheGrade(ligne: {
  id: string;
  code: string;
  name: string;
  level: number;
  salaryMin: { toFixed(decimales: number): string } | null;
  salaryMax: { toFixed(decimales: number): string } | null;
  status: StructureStatut;
}): GradeFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    niveau: ligne.level,
    salaireMin: montant(ligne.salaryMin),
    salaireMax: montant(ligne.salaryMax),
    statut: ligne.status,
  };
}

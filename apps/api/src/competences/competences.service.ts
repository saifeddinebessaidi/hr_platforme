import {
  associationRetenue,
  peutConfirmer,
  peutEcrire,
  sourcePour,
  type CompetenceDetenue,
  type CompetenceFiche,
  type CompetencesDuDossier,
  type CreerCompetenceInput,
  type EnregistrerCompetenceEmployeInput,
  type ListerCompetencesQuery,
  type ModifierCompetenceInput,
  type RelationAuDossier,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { compterCitations, refuserSiCite, type TableCitante } from '../organisation/citations';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Référentiel de compétences et compétences détenues (`HRP-105`,
 * `EXI-POS-03`).
 *
 * **Fondation de la mobilité interne.** Sans vocabulaire commun, « JS » et
 * « JavaScript » sont deux compétences, et la correspondance de `HRP-110` ne
 * trouve personne. Ce service n'est donc pas un CRUD de confort : c'est la
 * condition pour que `EXI-POS-04` existe.
 */

/**
 * Les tables qui citent une compétence (`HRP-033`, même outillage).
 *
 * `competence_poste` **n'existe pas encore** — elle arrive avec `HRP-106`,
 * qui la revendique déjà. La décrire ici fait que `CA-5` comptera les postes
 * sans qu'une ligne change le jour venu, exactement comme `SourcesCitantes`
 * décrivait `employee` avant `HRP-036` et comme `HRP-075` décrivait
 * `evaluation_campaign`.
 */
const SOURCES_CITANT_UNE_COMPETENCE: readonly TableCitante[] = [
  { table: 'employee_skill', column: 'skill_id' },
  { table: 'competence_poste', column: 'skill_id' },
  // `HRP-109` — un modèle de fiche de poste cite lui aussi le référentiel, et
  // l'oublier ici aurait laissé archiver une compétence que sept fiches
  // réclament encore.
  { table: 'competence_modele_poste', column: 'skill_id' },
];

interface LigneCompetence {
  id: string;
  label: string;
  category: CompetenceFiche['categorie'];
  description: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  mergedIntoId: string | null;
}

@Injectable()
export class CompetencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Référentiel — CA-1, CA-5, CA-6
  // -------------------------------------------------------------------------

  /**
   * Normalise un libellé **en demandant à la base**.
   *
   * Pas de normalisation en TypeScript : l'unicité est tenue par un index sur
   * `label_normalized`, que le déclencheur remplit, et recopier la règle ici
   * aurait créé le second auteur que ce projet refuse partout. La divergence
   * n'était d'ailleurs pas théorique — `unaccent` déplie les ligatures
   * (`œ` → `oe`) là où `NFD` ne décompose que les diacritiques, si bien que
   * « Maîtrise d'œuvre » et « Maîtrise d'oeuvre » auraient été distinctes pour
   * le service et identiques pour la base : création acceptée en apparence,
   * puis violation d'unicité brute à la figure de l'utilisateur.
   */
  private async normaliser(libelle: string): Promise<string> {
    const lignes = await this.prisma.db.$queryRaw<{ v: string }[]>`
      SELECT hrp_normaliser_libelle(${libelle}) AS v
    `;
    return lignes[0]?.v ?? '';
  }

  async lister(filtre: ListerCompetencesQuery): Promise<CompetenceFiche[]> {
    const recherche =
      filtre.recherche === undefined ? undefined : await this.normaliser(filtre.recherche);

    const lignes = await this.prisma.db.skill.findMany({
      where: {
        ...(filtre.categorie === undefined ? {} : { category: filtre.categorie }),
        ...(filtre.inclureArchivees === true ? {} : { status: 'ACTIVE' }),
        ...(recherche === undefined || recherche === ''
          ? {}
          : { labelNormalized: { contains: recherche } }),
      },
      orderBy: [{ category: 'asc' }, { labelNormalized: 'asc' }],
      select: {
        id: true,
        label: true,
        category: true,
        description: true,
        status: true,
        mergedIntoId: true,
        _count: { select: { employees: true } },
      },
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      libelle: ligne.label,
      categorie: ligne.category,
      description: ligne.description,
      archivee: ligne.status === 'ARCHIVED',
      fusionneeDansId: ligne.mergedIntoId,
      employesCount: ligne._count.employees,
    }));
  }

  async creer(input: CreerCompetenceInput, acteurUserId: string): Promise<CompetenceFiche> {
    await this.refuserSiLibellePris(input.libelle, null);

    const ligne = await this.prisma.db.skill.create({
      data: {
        tenantId: requireTenantId(),
        label: input.libelle,
        category: input.categorie,
        description: input.description ?? null,
        // Valeur de passage : le déclencheur la réécrit avant l'insertion.
        // La laisser vide ferait échouer le `NOT NULL` avant qu'il s'exécute.
        labelNormalized: '',
      },
      select: { id: true, label: true, category: true, description: true },
    });

    await this.audit.consigner({
      action: AUDIT_ACTIONS.CREER,
      resourceType: AUDIT_RESOURCES.COMPETENCE,
      resourceId: ligne.id,
      actorUserId: acteurUserId,
      after: { libelle: ligne.label, categorie: ligne.category },
    });

    return {
      id: ligne.id,
      libelle: ligne.label,
      categorie: ligne.category,
      description: ligne.description,
      archivee: false,
      fusionneeDansId: null,
      employesCount: 0,
    };
  }

  async modifier(
    id: string,
    input: ModifierCompetenceInput,
    acteurUserId: string,
  ): Promise<CompetenceFiche> {
    const avant = await this.lire(id);
    if (input.libelle !== undefined && input.libelle !== avant.label) {
      await this.refuserSiLibellePris(input.libelle, id);
    }

    await this.prisma.db.skill.update({
      where: { id },
      data: {
        ...(input.libelle === undefined ? {} : { label: input.libelle }),
        ...(input.categorie === undefined ? {} : { category: input.categorie }),
        ...(input.description === undefined ? {} : { description: input.description }),
      },
    });

    const apres = await this.lire(id);
    await this.consignerSiChange(id, avant, apres, acteurUserId);
    return this.ficheDe(apres);
  }

  /**
   * `CA-5` — une compétence citée **ne se supprime pas**.
   *
   * Règle des entités de référence du produit (`HRP-033`) : elle s'archive, et
   * les dossiers qui la portent continuent de la porter. Le refus dit
   * **combien** de lignes la citent, parce qu'un refus qui ne dit pas de
   * combien on s'écarte ne se corrige pas (`HRP-061`) — et le geste à faire à
   * la place est la fusion, que `CA-6` ouvre.
   */
  async supprimer(id: string, acteurUserId: string): Promise<void> {
    await this.lire(id);
    await refuserSiCite(
      this.prisma,
      'Competence',
      SOURCES_CITANT_UNE_COMPETENCE,
      id,
      'competence-citee',
    );

    await this.prisma.db.skill.delete({ where: { id } });
    await this.audit.consigner({
      action: AUDIT_ACTIONS.SUPPRIMER,
      resourceType: AUDIT_RESOURCES.COMPETENCE,
      resourceId: id,
      actorUserId: acteurUserId,
    });
  }

  async archiver(id: string, acteurUserId: string): Promise<CompetenceFiche> {
    const avant = await this.lire(id);
    if (avant.status === 'ARCHIVED') return this.ficheDe(avant);

    await this.prisma.db.skill.update({ where: { id }, data: { status: 'ARCHIVED' } });
    await this.audit.consigner({
      action: AUDIT_ACTIONS.ARCHIVER,
      resourceType: AUDIT_RESOURCES.COMPETENCE,
      resourceId: id,
      actorUserId: acteurUserId,
      before: { statut: 'ACTIVE' },
      after: { statut: 'ARCHIVED' },
    });
    return this.ficheDe(await this.lire(id));
  }

  // -------------------------------------------------------------------------
  // Fusion — CA-6
  // -------------------------------------------------------------------------

  /**
   * Fusionne `absorbeeId` dans `conserveeId` (`CA-6`).
   *
   * **Transactionnelle de bout en bout** : une fusion à moitié appliquée
   * laisserait une partie des dossiers sur une compétence archivée et
   * l'autre sur la conservée — c'est-à-dire exactement le doublon qu'on vient
   * supprimer, en pire, puisqu'il aurait l'air réglé.
   *
   * Un employé peut détenir **les deux** : les reporter toutes deux violerait
   * l'unicité `(employé, compétence)`, et en garder une au hasard ferait d'une
   * fusion un tirage au sort. `associationRetenue` tranche, en fonction pure
   * et selon un ordre déclaré — la source d'abord, parce que c'est l'arbitrage
   * du ticket lui-même.
   */
  async fusionner(
    conserveeId: string,
    absorbeeId: string,
    acteurUserId: string,
  ): Promise<CompetenceFiche> {
    if (conserveeId === absorbeeId) {
      throw ApiException.validation([{ field: 'absorbeeId', rule: 'fusion-sur-elle-meme' }]);
    }

    const conservee = await this.lire(conserveeId);
    const absorbee = await this.lire(absorbeeId);

    if (conservee.status === 'ARCHIVED') {
      throw ApiException.conflict('The surviving skill is archived', [
        { field: 'id', rule: 'fusion-vers-archivee' },
      ]);
    }

    const reportees = await this.prisma.db.$transaction(async (tx) => {
      const sources = await tx.employeeSkill.findMany({
        where: { skillId: absorbeeId },
        select: {
          id: true,
          employeeId: true,
          level: true,
          source: true,
          assessedOn: true,
          confirmedByUserId: true,
          confirmedAt: true,
          declaredByUserId: true,
        },
      });

      const cibles = await tx.employeeSkill.findMany({
        where: {
          skillId: conserveeId,
          employeeId: { in: sources.map((ligne) => ligne.employeeId) },
        },
        select: { id: true, employeeId: true, level: true, source: true, assessedOn: true },
      });
      const parEmploye = new Map(cibles.map((ligne) => [ligne.employeeId, ligne]));

      for (const ligne of sources) {
        const existante = parEmploye.get(ligne.employeeId);

        if (existante === undefined) {
          // Personne en face : la ligne change simplement de compétence.
          await tx.employeeSkill.update({
            where: { id: ligne.id },
            data: { skillId: conserveeId },
          });
          continue;
        }

        const retenue = associationRetenue(
          {
            niveau: existante.level,
            source: existante.source,
            evalueeLe: jourIso(existante.assessedOn),
          },
          { niveau: ligne.level, source: ligne.source, evalueeLe: jourIso(ligne.assessedOn) },
        );

        if (retenue === 'ABSORBEE') {
          await tx.employeeSkill.update({
            where: { id: existante.id },
            data: {
              level: ligne.level,
              source: ligne.source,
              assessedOn: ligne.assessedOn,
              declaredByUserId: ligne.declaredByUserId,
              confirmedByUserId: ligne.confirmedByUserId,
              confirmedAt: ligne.confirmedAt,
            },
          });
        }
        // La ligne absorbée disparaît dans les deux cas : son contenu a été
        // repris, ou il a perdu l'arbitrage.
        await tx.employeeSkill.delete({ where: { id: ligne.id } });
      }

      await tx.skill.update({
        where: { id: absorbeeId },
        data: { status: 'ARCHIVED', mergedIntoId: conserveeId },
      });

      return sources.length;
    });

    await this.audit.consigner({
      action: AUDIT_ACTIONS.FUSIONNER,
      resourceType: AUDIT_RESOURCES.COMPETENCE,
      resourceId: conserveeId,
      actorUserId: acteurUserId,
      after: {
        absorbeeId,
        absorbeeLibelle: absorbee.label,
        associationsReportees: reportees,
      },
    });

    return this.ficheDe(await this.lire(conserveeId));
  }

  // -------------------------------------------------------------------------
  // Compétences d'un dossier — CA-2, CA-3, CA-7
  // -------------------------------------------------------------------------

  async lireDuDossier(
    employeId: string,
    relation: RelationAuDossier,
  ): Promise<CompetencesDuDossier> {
    if (relation === 'aucune') throw ApiException.notFound('employe');

    const niveauMax = await this.niveauMax();
    const lignes = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeSkill.findMany({
        where: { employeeId: employeId },
        orderBy: [{ skill: { category: 'asc' } }, { skill: { labelNormalized: 'asc' } }],
        select: {
          id: true,
          skillId: true,
          level: true,
          source: true,
          assessedOn: true,
          confirmedAt: true,
          assistedExtraction: true,
          skill: { select: { label: true, category: true } },
          // Le nom vit sur le **dossier** et non sur le compte : un compte
          // porte une adresse, pas une identité (`HRP-012`).
          confirmedBy: { select: { employee: { select: { firstName: true, lastName: true } } } },
        },
      }),
    );

    return {
      employeId,
      niveauMax,
      competences: lignes.map((ligne): CompetenceDetenue => {
        const verdict = peutEcrire(relation, {
          source: ligne.source,
          confirmeeParUnManager: ligne.confirmedAt !== null,
        });
        return {
          id: ligne.id,
          competenceId: ligne.skillId,
          libelle: ligne.skill.label,
          categorie: ligne.skill.category,
          niveau: ligne.level,
          source: ligne.source,
          evalueeLe: jourIso(ligne.assessedOn),
          confirmeeParNom: nomDe(ligne.confirmedBy),
          confirmeeLe: ligne.confirmedAt?.toISOString() ?? null,
          extractionAssistee: ligne.assistedExtraction,
          modifiable: verdict.autorise,
          motifLectureSeule: verdict.motif,
        };
      }),
    };
  }

  /**
   * Enregistre une compétence sur un dossier (`CA-2`, `CA-7`).
   *
   * La **source n'est jamais reçue du client** : elle se déduit de la relation
   * (`sourcePour`). Et le refus de `CA-7` est un **403 et non un 422** —
   * « cette ligne ne vous appartient plus » n'est pas « cette valeur est mal
   * formée » (`HRP-035`, même arbitrage).
   */
  async enregistrer(
    employeId: string,
    input: EnregistrerCompetenceEmployeInput,
    relation: RelationAuDossier,
    acteurUserId: string,
    /**
     * `HRP-130`, `CA-3` — la ligne vient d'une proposition validée. Toute
     * autre écriture remet le drapeau à faux : une ligne réécrite à la main
     * n'est plus ce qui a été extrait, et l'écran ne doit pas le prétendre.
     */
    options: { extractionAssistee?: boolean } = {},
  ): Promise<CompetenceDetenue> {
    if (relation === 'aucune') throw ApiException.notFound('employe');
    const extractionAssistee = options.extractionAssistee === true;

    const source = sourcePour(relation);
    if (source === null) throw ApiException.notFound('employe');

    const competence = await this.lire(input.competenceId);
    if (competence.status === 'ARCHIVED') {
      throw ApiException.conflict('This skill is archived and can no longer be assigned', [
        { field: 'competenceId', rule: 'competence-archivee' },
      ]);
    }

    const niveauMax = await this.niveauMax();
    if (input.niveau > niveauMax) {
      throw ApiException.validation([
        { field: 'niveau', rule: 'niveau-hors-echelle', params: { maximum: niveauMax } },
      ]);
    }

    const existante = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeSkill.findFirst({
        where: { employeeId: employeId, skillId: input.competenceId },
        select: { id: true, level: true, source: true, confirmedAt: true },
      }),
    );

    const verdict = peutEcrire(
      relation,
      existante === null
        ? null
        : { source: existante.source, confirmeeParUnManager: existante.confirmedAt !== null },
    );
    if (!verdict.autorise) {
      throw ApiException.forbidden('This skill level was validated by the manager', [
        { field: 'niveau', rule: 'competence-confirmee', params: { motif: verdict.motif ?? '' } },
      ]);
    }

    const evalueeLe = new Date(`${input.evalueeLe ?? aujourdhuiIso()}T00:00:00.000Z`);

    // Une écriture par le manager ou les RH **vaut confirmation** : réclamer
    // un second geste pour acter ce qu'ils viennent de saisir eux-mêmes aurait
    // laissé des niveaux « non confirmés » que personne n'a jamais contestés.
    const confirmee = peutConfirmer(relation);

    const ligne = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeSkill.upsert({
        where: {
          tenantId_employeeId_skillId: {
            tenantId: requireTenantId(),
            employeeId: employeId,
            skillId: input.competenceId,
          },
        },
        create: {
          tenantId: requireTenantId(),
          employeeId: employeId,
          skillId: input.competenceId,
          level: input.niveau,
          source,
          assessedOn: evalueeLe,
          declaredByUserId: acteurUserId,
          confirmedByUserId: confirmee ? acteurUserId : null,
          confirmedAt: confirmee ? new Date() : null,
          assistedExtraction: extractionAssistee,
        },
        update: {
          level: input.niveau,
          source,
          assessedOn: evalueeLe,
          declaredByUserId: acteurUserId,
          confirmedByUserId: confirmee ? acteurUserId : null,
          confirmedAt: confirmee ? new Date() : null,
          assistedExtraction: extractionAssistee,
        },
        select: { id: true },
      }),
    );

    await this.audit.consigner({
      action: existante === null ? AUDIT_ACTIONS.CREER : AUDIT_ACTIONS.MODIFIER,
      resourceType: AUDIT_RESOURCES.COMPETENCE_EMPLOYE,
      // La ressource est le **dossier** et non la ligne : « qui a changé mon
      // niveau » se cherche sur la personne, et un identifiant de ligne
      // supprimée ne se retrouve sur le dossier de personne (`HRP-086`).
      resourceId: employeId,
      actorUserId: acteurUserId,
      ...(existante === null
        ? {}
        : { before: { niveau: existante.level, source: existante.source } }),
      after: {
        competenceId: input.competenceId,
        niveau: input.niveau,
        source,
        ...(extractionAssistee ? { extractionAssistee: true } : {}),
      },
    });

    const dossier = await this.lireDuDossier(employeId, relation);
    const rendue = dossier.competences.find((competence) => competence.id === ligne.id);
    if (rendue === undefined) throw ApiException.notFound('competence');
    return rendue;
  }

  async retirer(
    employeId: string,
    ligneId: string,
    relation: RelationAuDossier,
    acteurUserId: string,
  ): Promise<void> {
    if (relation === 'aucune') throw ApiException.notFound('employe');

    const existante = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeSkill.findFirst({
        where: { id: ligneId, employeeId: employeId },
        select: { id: true, skillId: true, level: true, source: true, confirmedAt: true },
      }),
    );
    if (existante === null) throw ApiException.notFound('competence');

    const verdict = peutEcrire(relation, {
      source: existante.source,
      confirmeeParUnManager: existante.confirmedAt !== null,
    });
    if (!verdict.autorise) {
      throw ApiException.forbidden('This skill level was validated by the manager', [
        { field: 'id', rule: 'competence-confirmee', params: { motif: verdict.motif ?? '' } },
      ]);
    }

    await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeSkill.delete({ where: { id: ligneId } }),
    );
    await this.audit.consigner({
      action: AUDIT_ACTIONS.SUPPRIMER,
      resourceType: AUDIT_RESOURCES.COMPETENCE_EMPLOYE,
      resourceId: employeId,
      actorUserId: acteurUserId,
      before: { ligneId, competenceId: existante.skillId, niveau: existante.level },
    });
  }

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  /** Le palier le plus haut de l'échelle de **cette** entreprise (`CA-2`). */
  async niveauMax(): Promise<number> {
    const tenant = await this.prisma.db.tenant.findFirst({
      where: { id: requireTenantId() },
      select: { skillLevelMax: true },
    });
    if (tenant === null) throw ApiException.notFound('entreprise');
    return tenant.skillLevelMax;
  }

  private async lire(id: string): Promise<LigneCompetence & { label: string }> {
    const ligne = await this.prisma.db.skill.findFirst({
      where: { id },
      select: {
        id: true,
        label: true,
        category: true,
        description: true,
        status: true,
        mergedIntoId: true,
      },
    });
    if (ligne === null) throw ApiException.notFound('competence');
    return ligne;
  }

  private async ficheDe(ligne: LigneCompetence): Promise<CompetenceFiche> {
    return {
      id: ligne.id,
      libelle: ligne.label,
      categorie: ligne.category,
      description: ligne.description,
      archivee: ligne.status === 'ARCHIVED',
      fusionneeDansId: ligne.mergedIntoId,
      employesCount: await compterCitations(this.prisma, SOURCES_CITANT_UNE_COMPETENCE, ligne.id),
    };
  }

  /**
   * `CA-1` — le libellé est unique dans l'entreprise, **accents et casse
   * ignorés**.
   *
   * Le refus est **vérifié avant d'écrire** plutôt que rattrapé sur l'erreur
   * d'unicité : il nomme la compétence déjà là, ce qui est l'information
   * utile — on venait créer « JS », on apprend que « JavaScript » existe.
   */
  private async refuserSiLibellePris(libelle: string, saufId: string | null): Promise<void> {
    const normalise = await this.normaliser(libelle);
    const existante = await this.prisma.db.skill.findFirst({
      where: { labelNormalized: normalise, ...(saufId === null ? {} : { id: { not: saufId } }) },
      select: { id: true, label: true },
    });
    if (existante === null) return;

    throw ApiException.conflict('A skill with this label already exists', [
      {
        field: 'libelle',
        rule: 'libelle-deja-pris',
        params: { id: existante.id, libelle: existante.label },
      },
    ]);
  }

  private async consignerSiChange(
    id: string,
    avant: LigneCompetence,
    apres: LigneCompetence,
    acteurUserId: string,
  ): Promise<void> {
    // L'audit ne consigne que ce qui a changé, et **rien** quand rien n'a
    // changé : une ligne « modifié » sans différence ferait croire à un geste
    // qui n'a pas eu lieu (`HRP-039`).
    const champs: Record<string, [unknown, unknown]> = {};
    if (avant.label !== apres.label) champs['libelle'] = [avant.label, apres.label];
    if (avant.category !== apres.category) champs['categorie'] = [avant.category, apres.category];
    if (avant.description !== apres.description) {
      champs['description'] = [avant.description, apres.description];
    }
    if (Object.keys(champs).length === 0) return;

    await this.audit.consigner({
      action: AUDIT_ACTIONS.MODIFIER,
      resourceType: AUDIT_RESOURCES.COMPETENCE,
      resourceId: id,
      actorUserId: acteurUserId,
      before: Object.fromEntries(
        Object.entries(champs).map(([cle, [avantValeur]]) => [cle, valeurAuditable(avantValeur)]),
      ),
      after: Object.fromEntries(
        Object.entries(champs).map(([cle, [, apresValeur]]) => [cle, valeurAuditable(apresValeur)]),
      ),
    });
  }
}

/** Le nom de la personne derrière un compte, quand elle a un dossier. */
function nomDe(
  compte: { employee: { firstName: string; lastName: string } | null } | null,
): string | null {
  if (compte?.employee == null) return null;
  return `${compte.employee.firstName} ${compte.employee.lastName}`;
}

/** Ce qu'une entrée d'audit sait porter. */
function valeurAuditable(valeur: unknown): string | number | boolean {
  if (typeof valeur === 'string' || typeof valeur === 'number' || typeof valeur === 'boolean') {
    return valeur;
  }
  return valeur === null || valeur === undefined ? '' : String(valeur);
}

/** Une date civile, sans fuseau (`HRP-059`). */
function jourIso(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function aujourdhuiIso(): string {
  return new Date().toISOString().slice(0, 10);
}

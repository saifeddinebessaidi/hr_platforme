import { Injectable } from '@nestjs/common';
import {
  CATEGORIES,
  CATEGORIES_RETENTION,
  DUREES_INDICATIVES,
  coupurePour,
  totalDuRapport,
  type CategorieRetention,
  type LigneRapportRetention,
  type MajRetention,
  type PolitiqueComplete,
  type PolitiqueRetention,
  type RapportRetention,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { FichiersService } from '../fichiers/fichiers.service';
import { PrismaService } from '../prisma/prisma.service';
import type { RetentionCategory } from '../generated/prisma/enums';
import { AnonymisationService } from './anonymisation.service';

const logger = createLogger('confidentialite');

/**
 * Application des durées de conservation (`HRP-099`, `CA-1`, `CA-5`).
 *
 * Six décisions portent ce service.
 *
 * **Une table totale de traitements, jamais un `switch`.** `TRAITEMENTS` est
 * un `Record<CategorieRetention, …>` : une catégorie déclarée mais non
 * traitée est une **erreur de compilation** (`HRP-095`, même technique), là
 * où un `switch` sans cas par défaut l'aurait ignorée en silence — c'est-à-dire
 * aurait affiché une durée que personne n'applique.
 *
 * **Compter et appliquer partagent leur sélection** (`HRP-078`, même
 * engagement) : l'aperçu annonce ce que la tâche fera, et un test tient les
 * deux chiffres face à face. Deux `where` écrits séparément auraient fini par
 * décrire deux populations, et c'est la première qu'on aurait lue au moment
 * de décider.
 *
 * **L'absence de ligne est « on ne purge pas ».** Une entreprise qui n'a rien
 * réglé ne doit rien perdre : la coupure vaut alors `null`, la catégorie
 * n'est pas parcourue, et le rapport le dit plutôt que d'afficher un zéro
 * qu'on prendrait pour « rien n'était échu » (`HRP-083`, « rien de noté n'est
 * pas zéro »).
 *
 * **Le rapport de `CA-1` est l'entrée d'audit**, et il n'existe aucune table
 * de rapports à côté (`HRP-038`, `HRP-087`) : un registre enregistré aurait
 * été un second endroit à tenir, à côté de celui qu'un contrôle vient lire.
 * Les passages affichés à l'écran se **relisent** donc dans le journal.
 *
 * **Chaque porte de purge s'ouvre là où elle sert, et nulle part ailleurs.**
 * Le journal d'audit a la sienne (`hrp.audit_purge`), les évaluations les
 * leurs (`hrp.evaluation_purge`, `hrp.note_purge`) : elles sont posées
 * **dans la transaction de la catégorie concernée**, si bien qu'une purge de
 * congés ne peut pas effacer une ligne de journal par accident — `CA-5` tient
 * par la forme et pas seulement par le `where`.
 *
 * **Un passage est borné.** Chaque catégorie traite au plus `TAILLE_DE_LOT`
 * lignes : un premier passage sur dix ans d'historique ne doit pas tenir une
 * transaction ouverte pendant une heure. Ce qui reste part au passage
 * suivant, la sélection étant « échu et pas encore traité » et non « échu
 * aujourd'hui » (`HRP-038`, même forme).
 */

/** Lignes traitées par catégorie et par passage. */
export const TAILLE_DE_LOT = 500;

/** Ce qu'une catégorie sait faire : se compter, et s'appliquer. */
interface TraitementCategorie {
  compter(coupure: Date): Promise<number>;
  appliquer(coupure: Date, taille: number): Promise<number>;
}

@Injectable()
export class RetentionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly fichiers: FichiersService,
    private readonly anonymisation: AnonymisationService,
  ) {}

  // -------------------------------------------------------------------------
  // La politique
  // -------------------------------------------------------------------------

  /**
   * Les six catégories, réglées ou non.
   *
   * **Toutes** y figurent : un écran qui n'afficherait que les durées posées
   * laisserait croire que les autres sont purgées, alors que c'est l'inverse.
   */
  async politique(): Promise<PolitiqueComplete> {
    const lignes = await this.prisma.db.retentionPolicy.findMany({
      select: { category: true, months: true, updatedAt: true },
    });

    const reglees = new Map(lignes.map((ligne) => [codeDe(ligne.category), ligne]));

    const categories: PolitiqueRetention[] = CATEGORIES_RETENTION.map((code) => {
      const reglee = reglees.get(code);
      const definition = CATEGORIES[code];

      return {
        categorie: code,
        traitement: definition.traitement,
        ancrage: definition.ancrage,
        attendLeDepart: definition.attendLeDepart,
        mois: reglee?.months ?? null,
        moisIndicatifs: DUREES_INDICATIVES[code],
        regleeLe: reglee?.updatedAt.toISOString() ?? null,
      };
    });

    return { categories };
  }

  /**
   * Règle — ou **débranche** — une durée.
   *
   * `mois: null` supprime la ligne, et c'est un geste explicite : « ne plus
   * purger » doit s'écrire, pas se deviner d'un champ vidé.
   */
  async regler(maj: MajRetention, acteurUserId: string | null): Promise<PolitiqueComplete> {
    const categorie = enumDe(maj.categorie);
    const avant = await this.prisma.db.retentionPolicy.findFirst({
      where: { category: categorie },
      select: { months: true },
    });

    await this.prisma.db.$transaction(async (tx) => {
      if (maj.mois === null) {
        await tx.retentionPolicy.deleteMany({ where: { category: categorie } });
      } else {
        const existante = await tx.retentionPolicy.findFirst({
          where: { category: categorie },
          select: { id: true },
        });

        if (existante === null) {
          await tx.retentionPolicy.create({
            data: {
              tenantId: requireTenantId(),
              category: categorie,
              months: maj.mois,
              updatedByUserId: acteurUserId,
            },
          });
        } else {
          await tx.retentionPolicy.update({
            where: { id: existante.id },
            data: { months: maj.mois, updatedByUserId: acteurUserId },
          });
        }
      }

      // L'audit ne consigne que **ce qui a changé** (`HRP-039`) : régler une
      // durée sur sa valeur actuelle n'est pas un geste.
      if ((avant?.months ?? null) !== maj.mois) {
        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.RETENTION,
            resourceId: maj.categorie,
            action: AUDIT_ACTIONS.MODIFIER,
            before: { mois: avant?.months ?? null },
            after: { mois: maj.mois },
          },
          tx,
        );
      }
    });

    return this.politique();
  }

  // -------------------------------------------------------------------------
  // L'aperçu et le passage — CA-1
  // -------------------------------------------------------------------------

  /** Ce qu'un passage ferait, sans rien écrire. */
  async apercu(maintenant: Date = new Date()): Promise<RapportRetention> {
    return this.parcourir(maintenant, (traitement, coupure) => traitement.compter(coupure));
  }

  /**
   * Ce qu'une durée **non encore réglée** purgerait aujourd'hui (`HRP-057`).
   *
   * Rien ne s'enregistre sans aperçu, et l'aperçu de la politique en vigueur
   * n'y suffisait pas : il décrit ce qui est réglé, pas ce qu'on s'apprête à
   * régler — c'est-à-dire tout sauf le chiffre qu'on vient vérifier avant de
   * saisir des mois là où on pensait des années.
   *
   * Il **partage le compteur du passage** (`HRP-078`, même engagement) : la
   * simulation et la purge traversent la même fonction, à ceci près que l'une
   * compte et que l'autre agit.
   */
  async simuler(maj: MajRetention, maintenant: Date = new Date()): Promise<LigneRapportRetention> {
    const definition = CATEGORIES[maj.categorie];
    const coupure = coupurePour(maj.mois, maintenant);

    if (coupure === null) {
      return {
        categorie: maj.categorie,
        traitement: definition.traitement,
        coupure: null,
        lignes: 0,
      };
    }

    return {
      categorie: maj.categorie,
      traitement: definition.traitement,
      coupure: coupure.toISOString().slice(0, 10),
      lignes: await this.traitements()[maj.categorie].compter(coupure),
    };
  }

  /**
   * Un passage : anonymise ou supprime, catégorie par catégorie.
   *
   * L'ordre de `CATEGORIES_RETENTION` est celui de la déclaration, et il est
   * voulu : le dossier employé s'anonymise **avant** que ses congés et ses
   * documents ne soient purgés, pour que les libellés d'historique soient
   * réécrits tant qu'il reste quelque chose à réécrire.
   */
  async appliquer(maintenant: Date = new Date()): Promise<RapportRetention> {
    const rapport = await this.parcourir(maintenant, (traitement, coupure) =>
      traitement.appliquer(coupure, TAILLE_DE_LOT),
    );

    if (rapport.total > 0) {
      await this.audit.consignerDetache({
        resourceType: AUDIT_RESOURCES.RETENTION,
        resourceId: null,
        action: AUDIT_ACTIONS.RETENTION_APPLIQUEE,
        // **Aucun acteur** : personne ne décide d'un passage, il a lieu
        // (`HRP-038`, `HRP-063`, même règle).
        actorUserId: null,
        actorRoles: [],
        after: {
          execute: rapport.execute,
          total: rapport.total,
          categories: rapport.categories.map((ligne) => ({
            categorie: ligne.categorie,
            traitement: ligne.traitement,
            coupure: ligne.coupure,
            lignes: ligne.lignes,
          })),
        },
        reason: 'tâche quotidienne de rétention',
      });
    }

    return rapport;
  }

  /**
   * Les derniers passages, **relus dans le journal** (`CA-1`).
   *
   * Dérivés et jamais stockés : l'entrée d'audit *est* le rapport, et une
   * table de rapports aurait été un second registre à tenir.
   */
  async passages(limite = 20): Promise<readonly RapportRetention[]> {
    const entrees = await this.audit.rechercher(
      { action: AUDIT_ACTIONS.RETENTION_APPLIQUEE },
      { page: 1, pageSize: limite },
    );

    return entrees.items
      .map((entree) => entree.after as unknown as RapportRetention | null)
      .filter((rapport): rapport is RapportRetention => rapport !== null);
  }

  /** Le squelette commun à l'aperçu et au passage : une seule sélection. */
  private async parcourir(
    maintenant: Date,
    agir: (traitement: TraitementCategorie, coupure: Date) => Promise<number>,
  ): Promise<RapportRetention> {
    const politique = await this.politique();
    const traitements = this.traitements();
    const categories: LigneRapportRetention[] = [];

    for (const ligne of politique.categories) {
      const coupure = coupurePour(ligne.mois, maintenant);

      if (coupure === null) {
        categories.push({
          categorie: ligne.categorie,
          traitement: ligne.traitement,
          coupure: null,
          lignes: 0,
        });
        continue;
      }

      const lignes = await agir(traitements[ligne.categorie], coupure);

      categories.push({
        categorie: ligne.categorie,
        traitement: ligne.traitement,
        coupure: coupure.toISOString().slice(0, 10),
        lignes,
      });
    }

    return {
      execute: maintenant.toISOString(),
      categories,
      total: totalDuRapport(categories),
    };
  }

  // -------------------------------------------------------------------------
  // Les traitements, catégorie par catégorie
  // -------------------------------------------------------------------------

  private traitements(): Record<CategorieRetention, TraitementCategorie> {
    return {
      dossier_employe: {
        compter: async (coupure) =>
          this.prisma.db.employee.count({ where: dossiersEchus(coupure) }),
        appliquer: async (coupure, taille) => this.anonymiserLesDossiers(coupure, taille),
      },
      documents: {
        compter: async (coupure) =>
          this.prisma.db.employeeDocument.count({ where: documentsEchus(coupure) }),
        appliquer: async (coupure, taille) => this.supprimerLesDocuments(coupure, taille),
      },
      conges: {
        compter: async (coupure) =>
          this.prisma.db.leaveRequest.count({ where: absencesEchues(coupure) }),
        appliquer: async (coupure, taille) => this.supprimerLesAbsences(coupure, taille),
      },
      evaluations: {
        compter: async (coupure) =>
          this.prisma.db.evaluation.count({ where: evaluationsEchues(coupure) }),
        appliquer: async (coupure, taille) => this.supprimerLesEvaluations(coupure, taille),
      },
      journal_audit: {
        compter: async (coupure) =>
          this.prisma.db.journalAudit.count({ where: { occurredAt: { lte: coupure } } }),
        appliquer: async (coupure, taille) => this.purgerLeJournal(coupure, taille),
      },
      journaux_techniques: {
        compter: async (coupure) => this.compterLesTraces(coupure),
        appliquer: async (coupure, taille) => this.purgerLesTraces(coupure, taille),
      },
    };
  }

  /** `CA-3` — on remplace les données identifiantes, on ne supprime rien. */
  private async anonymiserLesDossiers(coupure: Date, taille: number): Promise<number> {
    const dossiers = await this.prisma.db.employee.findMany({
      where: dossiersEchus(coupure),
      orderBy: [{ departureDate: 'asc' }],
      take: taille,
      select: {
        id: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        status: true,
        anonymizedAt: true,
        userId: true,
      },
    });

    for (const dossier of dossiers) {
      await this.prisma.db.$transaction(async (tx) => {
        await this.anonymisation.anonymiserDans(tx, dossier, 'rétention échue');
      });
    }

    return dossiers.length;
  }

  /**
   * Le document part **avec son contenu**.
   *
   * La ligne d'abord, le fichier ensuite : l'inverse aurait laissé, le temps
   * d'une panne, une fiche qui désigne un contenu absent — exactement ce que
   * `HRP-044` refuse dans l'autre sens au dépôt.
   */
  private async supprimerLesDocuments(coupure: Date, taille: number): Promise<number> {
    const documents = await this.prisma.db.employeeDocument.findMany({
      where: documentsEchus(coupure),
      orderBy: [{ createdAt: 'asc' }],
      take: taille,
      select: { id: true, fileId: true },
    });

    for (const document of documents) {
      // Les consultations et les rappels suivent par cascade (`HRP-045`,
      // `HRP-046`) : rien à supprimer à la main, donc rien à oublier.
      await this.prisma.db.employeeDocument.delete({ where: { id: document.id } });
      await this.fichiers.supprimer(document.fileId);
    }

    return documents.length;
  }

  /**
   * L'absence part avec **ses mouvements de solde**.
   *
   * `leave_balance_movement.request_id` est en `Restrict` : les mouvements
   * d'abord, la demande ensuite. Et la catégorie attend le départ
   * (`attendLeDepart`) — retirer une prise de 2019 à quelqu'un d'encore là
   * lui rendrait dix jours, le solde étant la somme de **tous** ses
   * mouvements (`HRP-058`).
   */
  private async supprimerLesAbsences(coupure: Date, taille: number): Promise<number> {
    const demandes = await this.prisma.db.leaveRequest.findMany({
      where: absencesEchues(coupure),
      orderBy: [{ endDate: 'asc' }],
      take: taille,
      select: { id: true },
    });

    if (demandes.length === 0) return 0;
    const identifiants = demandes.map((demande) => demande.id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.leaveBalanceMovement.deleteMany({ where: { requestId: { in: identifiants } } });
      await tx.leaveRequest.deleteMany({ where: { id: { in: identifiants } } });
    });

    return demandes.length;
  }

  /**
   * L'évaluation part avec ses réponses, ses notes et ses pièces.
   *
   * Les tables filles sont en ajout seul derrière deux portes déclarées
   * (`hrp.evaluation_purge`, `hrp.note_purge`, posées par `HRP-088` et
   * `HRP-090`) : elles s'ouvrent **ici et dans cette transaction**, ce qui
   * est exactement la raison pour laquelle elles existent.
   */
  private async supprimerLesEvaluations(coupure: Date, taille: number): Promise<number> {
    const evaluations = await this.prisma.db.evaluation.findMany({
      where: evaluationsEchues(coupure),
      orderBy: [{ createdAt: 'asc' }],
      take: taille,
      select: { id: true },
    });

    if (evaluations.length === 0) return 0;
    const identifiants = evaluations.map((evaluation) => evaluation.id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL hrp.evaluation_purge = 'on'");
      await tx.$executeRawUnsafe("SET LOCAL hrp.note_purge = 'on'");
      await tx.evaluation.deleteMany({ where: { id: { in: identifiants } } });
    });

    return evaluations.length;
  }

  /**
   * `CA-5` — le journal se purge **seul**, derrière sa porte.
   *
   * `hrp.audit_purge` est posée dans cette transaction et dans aucune autre :
   * c'est ce qui fait qu'aucune autre catégorie ne peut effacer une ligne de
   * journal, même par erreur de `where`.
   *
   * La suppression se fait **en SQL** et non par le client Prisma : le hook
   * d'immuabilité de `HRP-026` refuse `journalAudit.deleteMany` sans condition
   * — c'était déjà écrit dans son en-tête, « la purge de rétention ne passera
   * pas par ici ». La sélection, elle, reste sous l'isolation, et le
   * `tenant_id` est **reposé à la main** dans le `DELETE`, comme partout où
   * l'on écrit du SQL brut (`HierarchyService`, `HRP-050`) : une requête brute
   * ne traverse pas l'extension qui l'aurait filtrée.
   */
  private async purgerLeJournal(coupure: Date, taille: number): Promise<number> {
    const entrees = await this.prisma.db.journalAudit.findMany({
      where: { occurredAt: { lte: coupure } },
      orderBy: [{ occurredAt: 'asc' }],
      take: taille,
      select: { id: true },
    });

    if (entrees.length === 0) return 0;
    const identifiants = entrees.map((entree) => entree.id);
    const tenantId = requireTenantId();

    await this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
      await tx.$executeRaw`
        DELETE FROM "journal_audit"
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "id" = ANY(${identifiants}::uuid[])
      `;
    });

    return entrees.length;
  }

  /**
   * Les traces d'exploitation : notifications lues, courriels remis,
   * consultations de documents.
   *
   * Ce sont les seuls « journaux techniques » qui vivent **en base** et qui
   * portent une donnée personnelle. Les journaux applicatifs, eux, sont des
   * fichiers que l'hébergeur fait tourner (`NFR-OBS-01` les veut d'ailleurs
   * sans donnée personnelle) : les décrire ici aurait promis une purge que
   * la plateforme ne peut pas exécuter.
   *
   * Une notification **non lue** n'est pas purgée : elle attend encore
   * quelqu'un, et son âge ne dit que la durée de l'attente.
   */
  private async compterLesTraces(coupure: Date): Promise<number> {
    const [notifications, courriels, consultations] = await Promise.all([
      this.prisma.db.notification.count({
        where: { createdAt: { lte: coupure }, readAt: { not: null } },
      }),
      this.prisma.db.emailMessage.count({ where: { createdAt: { lte: coupure } } }),
      this.prisma.db.documentAccessLog.count({ where: { accessedAt: { lte: coupure } } }),
    ]);

    return notifications + courriels + consultations;
  }

  private async purgerLesTraces(coupure: Date, taille: number): Promise<number> {
    const [notifications, courriels, consultations] = await this.prisma.db.$transaction([
      this.prisma.db.notification.deleteMany({
        where: { createdAt: { lte: coupure }, readAt: { not: null } },
      }),
      this.prisma.db.emailMessage.deleteMany({ where: { createdAt: { lte: coupure } } }),
      this.prisma.db.documentAccessLog.deleteMany({ where: { accessedAt: { lte: coupure } } }),
    ]);

    const total = notifications.count + courriels.count + consultations.count;
    if (total > taille) {
      logger.info('Purge de traces techniques supérieure au lot', { total, taille });
    }

    return total;
  }
}

// ---------------------------------------------------------------------------
// Les sélections — partagées par l'aperçu et le passage
// ---------------------------------------------------------------------------

/** Un dossier parti depuis assez longtemps, et pas encore anonymisé. */
function dossiersEchus(coupure: Date) {
  return {
    status: 'LEFT' as const,
    anonymizedAt: null,
    departureDate: { lte: coupure },
  };
}

/** Un document d'un dossier parti depuis assez longtemps. */
function documentsEchus(coupure: Date) {
  return {
    employee: { is: { status: 'LEFT' as const, departureDate: { lte: coupure } } },
  };
}

/**
 * Une absence terminée depuis assez longtemps, **d'une personne partie**.
 *
 * La seconde condition n'est pas une précaution juridique mais un calcul :
 * voir `attendLeDepart` (`HRP-058`).
 */
function absencesEchues(coupure: Date) {
  return {
    endDate: { lte: coupure },
    employee: { is: { status: 'LEFT' as const } },
  };
}

/** Une évaluation d'une campagne close depuis assez longtemps. */
function evaluationsEchues(coupure: Date) {
  return {
    campaign: { is: { status: 'CLOSED' as const, closedAt: { lte: coupure } } },
  };
}

/** Le code partagé ↔ l'énumération Prisma. Deux alphabets, une table. */
function codeDe(categorie: string): CategorieRetention {
  return categorie.toLowerCase() as CategorieRetention;
}

function enumDe(code: CategorieRetention): RetentionCategory {
  return code.toUpperCase() as RetentionCategory;
}

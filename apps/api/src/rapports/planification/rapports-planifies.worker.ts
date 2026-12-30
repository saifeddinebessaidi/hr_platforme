import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  COMPOSITIONS,
  CSV_BOM,
  DELAI_NOUVELLE_TENTATIVE_MS,
  INDICATEURS,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  PERMISSION_DE_LA_PORTE,
  TENTATIVES_GENERATION_MAX,
  derniereEcheance,
  ligneCsv,
  nomFichierExport,
  periodeCouverte,
  pieceJointePour,
  porteDuDestinataire,
  type CodeIndicateur,
  type EffectiveRights,
  type MotifEcartEnvoi,
  type PorteRapport,
  type SelecteurTableauDeBord,
} from '@hrp/shared';
import { runWithAuthzScope, runWithoutAuthzScope } from '../../authz/authz-context';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { ScopeService } from '../../authz/scope.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { createLogger } from '../../common/logger/logger';
import { tachesDeFondActives } from '../../common/taches/taches-de-fond';
import {
  requireTenantId,
  runWithTenant,
  runWithoutTenant,
} from '../../common/tenant/tenant-context';
import type { PieceJointeCourriel } from '../../mail/mail.types';
import { NotificationService } from '../../notifications/notification.service';
import { PrismaService } from '../../prisma/prisma.service';
import { PopulationService } from '../../workflow/population.service';
import { CompositionService } from '../composition.service';
import { ligneCsvDe } from '../csv-composition';
import { IndicateursService } from '../indicateurs.service';
import { designer } from './planifications.service';

const logger = createLogger('rapports');

/**
 * Horaire et non quotidien : la sélection est un **état**, pas une date
 * (`HRP-038`), si bien qu'un passage de plus ne fait rien — et la nouvelle
 * tentative de `CA-7`, une heure après l'échec, n'attend pas le lendemain.
 */
export const INTERVALLE_RAPPORTS_PLANIFIES_MS = 60 * 60 * 1000;

/**
 * Au-delà, la pièce jointe n'est pas jointe et le lien part seul : un
 * courriel de dix mégaoctets est refusé par la moitié des serveurs, et
 * c'est le lien qui dit tout de toute façon.
 */
export const PIECE_JOINTE_MAX_OCTETS = 5 * 1024 * 1024;

export interface RapportPassageTache {
  suspendues: number;
  passages: number;
  envoyes: number;
  ecartes: number;
  echecs: number;
}

/**
 * `HRP-129` — les rapports planifiés.
 *
 * Trois temps, chacun sélectionné sur un **état** et jamais sur « aujourd'hui »
 * (`HRP-038`, `HRP-046`) :
 *
 *  1. **Suspendre** (`CA-6`) ce dont le créateur est parti. Avant tout envoi :
 *     une planification orpheline ne doit pas partir une fois de plus.
 *  2. **Réserver** chaque passage dû — clé `(planification, échéance)` — et,
 *     dans la même transaction, un envoi **par destinataire** en attente. On
 *     réserve d'abord, on envoie ensuite (`HRP-046`) : deux passes
 *     simultanées ne créent qu'un passage.
 *  3. **Envoyer** chaque envoi en attente ou à retenter, réclamé par un
 *     `updateMany` conditionné sur son compteur (`HRP-062`). Une passe tuée en
 *     route laisse un envoi réclamé, que la sélection reprend une heure plus
 *     tard : rien ne se perd, rien ne part deux fois.
 *
 * **Une génération par destinataire, sous sa portée** (`CA-2`) : ses droits
 * sont relus à l'échéance, la porte qu'il emprunterait à l'écran est choisie
 * par la fonction partagée, et le calcul tourne dans `runWithAuthzScope` —
 * la même extension Prisma que pour une requête HTTP (`HRP-017`). Il n'existe
 * aucun chemin par lequel le périmètre du créateur entrerait dans le calcul.
 */
@Injectable()
export class RapportsPlanifiesWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly scopes: ScopeService,
    private readonly indicateurs: IndicateursService,
    private readonly composition: CompositionService,
    private readonly notifications: NotificationService,
    private readonly populations: PopulationService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    if (!tachesDeFondActives()) return;
    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('RapportsPlanifiesWorker', () => this.tick()),
      INTERVALLE_RAPPORTS_PLANIFIES_MS,
    );
    this.minuterie.unref();
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.executer();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche des rapports planifiés', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  async executer(maintenant = new Date()): Promise<RapportPassageTache> {
    const rapport: RapportPassageTache = {
      suspendues: 0,
      passages: 0,
      envoyes: 0,
      ecartes: 0,
      echecs: 0,
    };
    await this.suspendreLesOrphelines(rapport);
    await this.reserverLesPassages(maintenant, rapport);
    await this.envoyer(maintenant, rapport);

    if (rapport.passages + rapport.suspendues + rapport.echecs > 0) {
      logger.info('Rapports planifiés traités', { ...rapport });
    }
    return rapport;
  }

  // -------------------------------------------------------------------------
  // 1. CA-6 — le créateur est parti
  // -------------------------------------------------------------------------

  /**
   * « Quitter l'entreprise », c'est un compte **coupé** (`HRP-025`, `HRP-038`)
   * — la coupure est le seul chemin, et la tâche n'a pas à savoir lequel des
   * deux l'a emprunté. La planification est **suspendue, pas supprimée** :
   * les RH décident de la reprendre, ce qui la leur attribue.
   *
   * Signalée à la **population** RH (`HRP-063`) — ceux qui détiennent le droit
   * de planifier en portée entreprise —, et consignée **sans acteur**
   * (`HRP-038`) : le départ était déjà décidé, personne ne suspend.
   */
  private async suspendreLesOrphelines(rapport: RapportPassageTache): Promise<void> {
    const orphelines = await runWithoutTenant(
      'planifications de rapports dont le créateur est parti (HRP-129)',
      async () =>
        await this.prisma.db.reportSchedule.findMany({
          where: { active: true, createdBy: { status: 'DISABLED' } },
          select: { id: true, tenantId: true },
          orderBy: { id: 'asc' },
        }),
    );

    for (const orpheline of orphelines) {
      await runWithTenant(orpheline.tenantId, async () => {
        const suspendue = await runWithoutAuthzScope(
          async () =>
            await this.prisma.db.$transaction(async (tx) => {
              const { count } = await tx.reportSchedule.updateMany({
                where: { id: orpheline.id, active: true },
                data: {
                  active: false,
                  suspendedAt: new Date(),
                  suspensionReason: 'CREATEUR_PARTI',
                },
              });
              if (count !== 1) return null;
              const ligne = await tx.reportSchedule.findUniqueOrThrow({
                where: { id: orpheline.id },
                select: {
                  indicatorCode: true,
                  createdByUserId: true,
                  createdBy: {
                    select: {
                      id: true,
                      email: true,
                      employee: { select: { firstName: true, lastName: true } },
                    },
                  },
                },
              });
              await this.audit.consigner(
                {
                  action: AUDIT_ACTIONS.SUSPENDRE,
                  resourceType: AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
                  resourceId: orpheline.id,
                  actorUserId: null,
                  before: { active: true },
                  after: {
                    active: false,
                    motif: 'CREATEUR_PARTI',
                    createurId: ligne.createdByUserId,
                  },
                  reason: 'créateur parti de l’entreprise',
                },
                tx,
              );
              return ligne;
            }),
        );
        if (!suspendue) return;
        rapport.suspendues += 1;

        // Après le commit (`HRP-060`) : une panne de notification ne doit
        // pas laisser une planification orpheline active.
        await this.notifications.envoyer({
          type: NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_SUSPENDUE,
          destinataires: await this.populations.detenteursEntreprise(
            PERMISSIONS.RAPPORTS_PLANIFICATION_GERER,
          ),
          resourceId: orpheline.id,
          variables: {
            rapport: libelleDe(suspendue.indicatorCode),
            createur: designer(suspendue.createdBy).nom,
          },
        });
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. La réservation — clé (planification, échéance)
  // -------------------------------------------------------------------------

  /**
   * Une entreprise **suspendue** (`HRP-021`) ou sans le module des rapports
   * n'envoie rien : la garde refuserait à ses comptes la lecture du rapport,
   * et un courriel ne doit pas ouvrir ce que l'écran ferme.
   */
  private async reserverLesPassages(maintenant: Date, rapport: RapportPassageTache): Promise<void> {
    const aujourdhui = maintenant.toISOString().slice(0, 10);
    const planifications = await runWithoutTenant(
      'échéances des rapports planifiés (HRP-129)',
      async () =>
        await this.prisma.db.reportSchedule.findMany({
          where: {
            active: true,
            tenant: { status: 'ACTIVE', activeModules: { has: 'rapports' } },
          },
          select: {
            id: true,
            tenantId: true,
            periodicity: true,
            runDay: true,
            startsOn: true,
            recipients: { select: { userId: true } },
          },
          orderBy: { id: 'asc' },
        }),
    );

    for (const planification of planifications) {
      const regle = { periodicite: planification.periodicity, jourExecution: planification.runDay };
      const echeance = derniereEcheance(regle, aujourdhui);
      // Avant la création ou la reprise : cette échéance-là n'était pas due.
      if (echeance < jourDe(planification.startsOn)) continue;
      const periode = periodeCouverte(regle, echeance);

      const cree = await runWithTenant(planification.tenantId, () =>
        runWithoutAuthzScope(
          async () =>
            await this.prisma.db.$transaction(async (tx) => {
              const { count } = await tx.reportScheduleRun.createMany({
                data: [
                  {
                    tenantId: planification.tenantId,
                    scheduleId: planification.id,
                    dueOn: dateCivile(echeance),
                    periodStart: dateCivile(periode.debut),
                    periodEnd: dateCivile(periode.fin),
                  },
                ],
                skipDuplicates: true,
              });
              if (count !== 1) return false;

              const passage = await tx.reportScheduleRun.findUniqueOrThrow({
                where: {
                  tenantId_scheduleId_dueOn: {
                    tenantId: planification.tenantId,
                    scheduleId: planification.id,
                    dueOn: dateCivile(echeance),
                  },
                },
                select: { id: true },
              });
              await tx.reportDelivery.createMany({
                data: planification.recipients.map((destinataire) => ({
                  tenantId: planification.tenantId,
                  runId: passage.id,
                  recipientUserId: destinataire.userId,
                  // L'horloge de la passe, pas une nouvelle : sinon l'envoi
                  // naîtrait après `maintenant` et attendrait la passe suivante.
                  nextAttemptAt: maintenant,
                })),
              });
              return true;
            }),
        ),
      );
      if (cree) rapport.passages += 1;
    }
  }

  // -------------------------------------------------------------------------
  // 3. L'envoi — un par destinataire
  // -------------------------------------------------------------------------

  private async envoyer(maintenant: Date, rapport: RapportPassageTache): Promise<void> {
    const envois = await runWithoutTenant(
      'envois de rapports planifiés (HRP-129)',
      async () =>
        await this.prisma.db.reportDelivery.findMany({
          where: {
            status: { in: ['EN_ATTENTE', 'ECHEC'] },
            attempts: { lt: TENTATIVES_GENERATION_MAX },
            nextAttemptAt: { lte: maintenant },
          },
          select: {
            id: true,
            tenantId: true,
            attempts: true,
            run: { select: { scheduleId: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
    );

    // `CA-3` — les écarts se signalent **une fois par planification**, avec
    // leur nombre : un message par destinataire écarté ferait douze
    // notifications le jour où un rôle est retiré à douze personnes.
    const ecartsParPlanification = new Map<string, { tenantId: string; nombre: number }>();

    for (const envoi of envois) {
      await runWithTenant(envoi.tenantId, async () => {
        const issue = await this.traiter(envoi.id, envoi.attempts, maintenant);
        if (issue === null) return;
        if (issue === 'ENVOYE') rapport.envoyes += 1;
        if (issue === 'ECHEC') rapport.echecs += 1;
        if (issue === 'ECARTE') {
          rapport.ecartes += 1;
          const courant = ecartsParPlanification.get(envoi.run.scheduleId);
          ecartsParPlanification.set(envoi.run.scheduleId, {
            tenantId: envoi.tenantId,
            nombre: (courant?.nombre ?? 0) + 1,
          });
        }
      });
    }

    for (const [planificationId, { tenantId, nombre }] of ecartsParPlanification) {
      await runWithTenant(tenantId, async () => {
        const planification = await this.planification(planificationId);
        if (!planification) return;
        await this.notifications.envoyer({
          type: NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_DESTINATAIRES_ECARTES,
          destinataires: [planification.createdByUserId],
          resourceId: planificationId,
          variables: { rapport: libelleDe(planification.indicatorCode), nombre },
        });
      });
    }
  }

  /**
   * Un envoi : réclamé, généré, envoyé — ou écarté, ou en échec.
   *
   * Rend `null` quand une autre passe l'a réclamé entre la sélection et ici.
   */
  private async traiter(
    envoiId: string,
    tentatives: number,
    maintenant: Date,
  ): Promise<'ENVOYE' | 'ECARTE' | 'ECHEC' | null> {
    // La réclamation porte la nouvelle tentative **et** un bail d'une heure :
    // une passe tuée pendant la génération laisse l'envoi reprenable, pas
    // perdu (`CA-7`).
    const { count } = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportDelivery.updateMany({
          where: {
            id: envoiId,
            attempts: tentatives,
            status: { in: ['EN_ATTENTE', 'ECHEC'] },
          },
          data: {
            attempts: tentatives + 1,
            nextAttemptAt: new Date(maintenant.getTime() + DELAI_NOUVELLE_TENTATIVE_MS),
          },
        }),
    );
    if (count !== 1) return null;

    const envoi = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportDelivery.findUniqueOrThrow({
          where: { id: envoiId },
          select: {
            recipientUserId: true,
            recipient: { select: { status: true } },
            run: {
              select: {
                periodStart: true,
                periodEnd: true,
                schedule: {
                  select: {
                    id: true,
                    indicatorCode: true,
                    departmentId: true,
                    siteId: true,
                    format: true,
                    createdByUserId: true,
                    tenant: { select: { scheduledReportAttachments: true } },
                  },
                },
              },
            },
          },
        }),
    );
    const planification = envoi.run.schedule;
    const code = planification.indicatorCode as CodeIndicateur;

    // `CA-3` — rien ne part vers un compte coupé ni vers qui a perdu le droit.
    if (envoi.recipient.status !== 'ACTIVE') {
      await this.ecarter(envoiId, 'COMPTE_INACTIF');
      return 'ECARTE';
    }
    const droits = await this.attributions.effectiveRightsFor(envoi.recipientUserId);
    const detient = (permission: Parameters<EffectiveRights['has']>[0]) => droits.has(permission);
    const porte = porteDuDestinataire(code, detient);
    const portee =
      porte &&
      this.scopes.conditionPour(PERMISSION_DE_LA_PORTE[porte], {
        userId: envoi.recipientUserId,
        tenantId: requireTenantId(),
        rights: droits,
      });
    if (!porte || !portee) {
      await this.ecarter(envoiId, 'PERMISSION');
      return 'ECARTE';
    }

    const selecteur: SelecteurTableauDeBord = {
      debut: jourDe(envoi.run.periodStart),
      fin: jourDe(envoi.run.periodEnd),
      ...(planification.departmentId ? { departementId: planification.departmentId } : {}),
      ...(planification.siteId ? { siteId: planification.siteId } : {}),
    };

    try {
      // `CA-2` — **sous la portée du destinataire**. `await` à l'intérieur :
      // une promesse Prisma rendue sans être attendue repasserait par la
      // portée qu'on croit avoir posée (piège `runWithoutAuthzScope`).
      const generation = await runWithAuthzScope(
        portee,
        async () => await this.generer(code, selecteur, droits, porte, planification),
      );

      if (generation.pieceJointe) {
        /*
         * `CA-5` — tracée **comme un export**, sous la même ressource et le
         * même verbe que celui de l'écran (`HRP-097`), et **avant** que le
         * fichier quitte le serveur (`HRP-042`) : un export sans trace n'est
         * pas un signal, une trace sans export se lit sur l'envoi en échec.
         * Le destinataire est nommé dans le détail ; l'acteur est nul,
         * personne ne l'a demandé ce jour-là.
         */
        await this.audit.consigner({
          action: AUDIT_ACTIONS.EXPORTER,
          resourceType: AUDIT_RESOURCES.RAPPORT,
          resourceId: code,
          actorUserId: null,
          after: {
            indicateur: code,
            composition: COMPOSITIONS[code].type,
            lignes: generation.pieceJointe.lignes,
            colonnes: [...generation.pieceJointe.colonnes],
            periodeDebut: selecteur.debut,
            periodeFin: selecteur.fin,
            departementId: selecteur.departementId ?? null,
            siteId: selecteur.siteId ?? null,
            canal: 'courriel',
            planificationId: planification.id,
            envoiId,
            destinataireId: envoi.recipientUserId,
          },
          reason: 'pièce jointe d’un rapport planifié',
        });
      }

      const resultat = await this.notifications.envoyer({
        type:
          porte === 'RH'
            ? NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI
            : NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI_EQUIPE,
        destinataires: [envoi.recipientUserId],
        resourceId: envoiId,
        variables: { rapport: libelleDe(code) },
        ...(generation.pieceJointe ? { pieceJointe: generation.pieceJointe.fichier } : {}),
      });
      if (resultat.sansPermission > 0) {
        await this.ecarter(envoiId, 'PERMISSION');
        return 'ECARTE';
      }

      await runWithoutAuthzScope(
        async () =>
          await this.prisma.db.reportDelivery.update({
            where: { id: envoiId },
            data: {
              status: 'ENVOYE',
              sentAt: new Date(),
              gate: porte,
              population: generation.population,
              attachment: generation.pieceJointe !== null,
              nextAttemptAt: null,
              lastError: null,
            },
          }),
      );
      return 'ENVOYE';
    } catch (erreur) {
      await this.echouer(envoiId, tentatives + 1, erreur, planification);
      return 'ECHEC';
    }
  }

  /**
   * La génération d'un destinataire : l'indicateur, et la composition en CSV
   * quand elle doit partir.
   *
   * **Le calcul a lieu même pour un lien seul**, et ce n'est pas du zèle :
   * c'est lui qui dit si le rapport se produit (`CA-7`) et quelle population
   * il regarde — un lien vers un rapport en panne serait une promesse vide.
   * Le chiffre, lui, n'est conservé nulle part : le lien recalcule.
   */
  private async generer(
    code: CodeIndicateur,
    selecteur: SelecteurTableauDeBord,
    droits: EffectiveRights,
    porte: PorteRapport,
    planification: { format: 'LIEN' | 'CSV'; tenant: { scheduledReportAttachments: boolean } },
  ): Promise<Generation> {
    const resultat = await this.indicateurs.calculer(code, selecteur, droits);
    const detient = (permission: Parameters<EffectiveRights['has']>[0]) => droits.has(permission);

    if (
      !pieceJointePour(
        planification.format,
        planification.tenant.scheduledReportAttachments,
        porte,
        detient,
      )
    ) {
      return { population: resultat.population, pieceJointe: null };
    }

    let prepare;
    try {
      prepare = await this.composition.preparerExport(code, selecteur, droits);
    } catch (erreur) {
      // Le seuil de ré-identification (`HRP-097`, `CA-6`) n'est pas une
      // panne : la composition ne sort pas, le lien part seul — et le
      // lecteur verra à l'écran le même masquage.
      if (
        erreur instanceof ApiException &&
        erreur.details?.some((detail) => detail.rule === 'seuil-reidentification')
      ) {
        return { population: resultat.population, pieceJointe: null };
      }
      throw erreur;
    }

    const morceaux: string[] = [
      CSV_BOM + ligneCsv(prepare.colonnes.map((colonne) => colonne.entete)),
    ];
    let taille = 0;
    let tropGros = false;
    const lignes = await this.composition.diffuser(code, prepare, async (lot) => {
      if (tropGros) return;
      const bloc = lot.map((ligne) => ligneCsvDe(ligne, prepare.colonnes)).join('');
      taille += Buffer.byteLength(bloc);
      if (taille > PIECE_JOINTE_MAX_OCTETS) {
        tropGros = true;
        return;
      }
      morceaux.push(bloc);
    });
    if (tropGros) return { population: resultat.population, pieceJointe: null };

    return {
      population: resultat.population,
      pieceJointe: {
        lignes,
        colonnes: prepare.colonnes.map((colonne) => colonne.cle),
        fichier: {
          nom: nomFichierExport(code),
          type: 'text/csv; charset=utf-8',
          contenu: Buffer.from(morceaux.join(''), 'utf8'),
        },
      },
    };
  }

  private async ecarter(envoiId: string, motif: MotifEcartEnvoi): Promise<void> {
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportDelivery.update({
          where: { id: envoiId },
          data: { status: 'ECARTE', exclusionReason: motif, nextAttemptAt: null },
        }),
    );
  }

  /**
   * `CA-7` — l'échec est noté, retenté **une** fois, et le créateur l'apprend
   * à chaque fois : la première pour savoir qu'on réessaie, la seconde pour
   * savoir qu'on a renoncé.
   */
  private async echouer(
    envoiId: string,
    tentatives: number,
    erreur: unknown,
    planification: { id: string; indicatorCode: string; createdByUserId: string },
  ): Promise<void> {
    const definitif = tentatives >= TENTATIVES_GENERATION_MAX;
    const motif = erreur instanceof Error ? erreur.message : String(erreur);

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportDelivery.update({
          where: { id: envoiId },
          data: {
            status: 'ECHEC',
            lastError: motif.slice(0, 500),
            // Le bail posé à la réclamation **est** la nouvelle tentative ;
            // après la dernière, plus rien n'est attendu.
            ...(definitif ? { nextAttemptAt: null } : {}),
          },
        }),
    );

    (definitif ? logger.error : logger.warn)('Génération d’un rapport planifié en échec', {
      envoiId,
      planificationId: planification.id,
      tentatives,
      error: motif,
    });

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ECHEC,
      destinataires: [planification.createdByUserId],
      resourceId: planification.id,
      variables: { rapport: libelleDe(planification.indicatorCode), definitif: definitif ? 1 : 0 },
    });
  }

  private async planification(
    id: string,
  ): Promise<{ indicatorCode: string; createdByUserId: string } | null> {
    return runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportSchedule.findUnique({
          where: { id },
          select: { indicatorCode: true, createdByUserId: true },
        }),
    );
  }
}

interface Generation {
  population: number;
  pieceJointe: {
    lignes: number;
    colonnes: readonly string[];
    fichier: PieceJointeCourriel;
  } | null;
}

function libelleDe(code: string): string {
  return INDICATEURS[code as CodeIndicateur]?.libelle ?? code;
}

function jourDe(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dateCivile(jour: string): Date {
  return new Date(`${jour}T00:00:00.000Z`);
}

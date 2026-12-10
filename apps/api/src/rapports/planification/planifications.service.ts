import { Injectable } from '@nestjs/common';
import {
  INDICATEURS,
  REFUS_PLANIFICATION,
  porteDuDestinataire,
  prochaineEcheance,
  type CodeIndicateur,
  type CompteDesigne,
  type DestinataireEligible,
  type EnvoiRapportOuvert,
  type MotifSuspensionPlanification,
  type PlanificationRapportVue,
  type PlanificationsRapport,
  type PolitiquePiecesJointes,
  type SaisiePlanificationRapport,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { requireTenantId } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Les planifications de rapports (`HRP-129`, `EXI-REP-04`).
 *
 * **Ce service ne calcule aucun rapport.** Il enregistre une question —
 * quel indicateur, à quel rythme, pour qui — et c'est la tâche qui la pose,
 * au nom de chaque destinataire, avec **son** périmètre (`CA-2`). Le
 * créateur ne prête jamais le sien : il n'apparaît dans aucun calcul.
 *
 * **L'éligibilité est vérifiée deux fois, et il le faut** : ici, pour
 * refuser d'enregistrer un destinataire qui ne lirait pas le rapport
 * (`CA-4`), et à chaque échéance, parce qu'un droit se perd entre-temps
 * (`CA-3`). La première protège de l'erreur de saisie, la seconde de
 * l'écoulement du temps — aucune ne remplace l'autre.
 *
 * Hors `SCOPED_MODELS` : une planification n'est portée par aucun employé
 * (`HRP-119`, même raison), c'est la permission qui en tient l'accès.
 */
@Injectable()
export class PlanificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly audit: AuditService,
  ) {}

  async lister(aujourdhui = jourCourant()): Promise<PlanificationsRapport> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportSchedule.findMany({
          orderBy: { createdAt: 'desc' },
          select: SELECTION,
        }),
    );

    const derniers = await this.derniersPassages(lignes.map((ligne) => ligne.id));
    return {
      planifications: lignes.map((ligne) => vue(ligne, derniers.get(ligne.id) ?? null, aujourdhui)),
      politique: await this.politique(),
    };
  }

  /**
   * Les comptes proposables pour un indicateur, avec leur porte.
   *
   * **Calculé par la fonction que la tâche exécute** (`porteDuDestinataire`) :
   * proposer un compte que l'échéance écarterait ferait de l'écran une
   * promesse que le serveur ne tient pas (`HRP-070`).
   */
  async destinatairesEligibles(code: CodeIndicateur): Promise<readonly DestinataireEligible[]> {
    const comptes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.user.findMany({
          where: { status: 'ACTIVE' },
          select: COMPTE,
          orderBy: { email: 'asc' },
        }),
    );
    const droits = await this.attributions.effectiveRightsForMany(comptes.map((c) => c.id));

    return comptes.flatMap((compte) => {
      const porte = porteDuDestinataire(code, (p) => droits.get(compte.id)?.has(p) ?? false);
      return porte ? [{ ...designer(compte), porte }] : [];
    });
  }

  async creer(
    saisie: SaisiePlanificationRapport,
    acteurId: string,
  ): Promise<PlanificationRapportVue> {
    await this.exigerSaisieValide(saisie);
    const tenantId = requireTenantId();
    const aujourdhui = jourCourant();

    const id = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          const cree = await tx.reportSchedule.create({
            data: {
              tenantId,
              ...colonnes(saisie),
              createdByUserId: acteurId,
              startsOn: dateCivile(aujourdhui),
              recipients: {
                create: saisie.destinataires.map((userId) => ({ tenantId, userId })),
              },
            },
            select: { id: true },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.CREER,
              resourceType: AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
              resourceId: cree.id,
              actorUserId: acteurId,
              after: aplatir(saisie),
            },
            tx,
          );
          return cree.id;
        }),
    );
    return this.lire(id);
  }

  /**
   * Remplace la planification **en entier** (`HRP-024`, `HRP-098`) : le jeu
   * de destinataires s'envoie complet, jamais par delta — c'est l'état en
   * base qui fait l'avant, pas ce que le client croit savoir.
   */
  async modifier(
    id: string,
    saisie: SaisiePlanificationRapport,
    acteurId: string,
  ): Promise<PlanificationRapportVue> {
    const avant = await this.exiger(id);
    await this.exigerSaisieValide(saisie);
    const tenantId = requireTenantId();

    const avantPlat = aplatir(saisieDe(avant));
    const apresPlat = aplatir(saisie);
    const change = Object.keys(apresPlat).some(
      (cle) => JSON.stringify(avantPlat[cle]) !== JSON.stringify(apresPlat[cle]),
    );
    // Rien de changé, rien de consigné (`HRP-039`).
    if (!change) return this.lire(id);

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.reportSchedule.update({ where: { id }, data: colonnes(saisie) });
          await tx.reportScheduleRecipient.deleteMany({ where: { scheduleId: id } });
          await tx.reportScheduleRecipient.createMany({
            data: saisie.destinataires.map((userId) => ({ tenantId, scheduleId: id, userId })),
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.MODIFIER,
              resourceType: AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
              resourceId: id,
              actorUserId: acteurId,
              before: avantPlat,
              after: apresPlat,
            },
            tx,
          );
        }),
    );
    return this.lire(id);
  }

  /**
   * Suspendre ou reprendre (`CA-6`, et la pause voulue).
   *
   * **Reprendre repart d'aujourd'hui** : `starts_on` est reposé, sans quoi
   * une planification reprise le 20 rattraperait l'envoi du 1er, qu'on avait
   * justement voulu ne pas recevoir. Une reprise efface aussi la suspension
   * automatique — c'est la réponse attendue au signalement des RH, qui ont
   * vérifié que le rapport doit continuer sous un autre créateur.
   *
   * **Reprendre une planification dont le créateur est parti, c'est s'en
   * charger** : elle passe à celui qui la reprend, faute de quoi la tâche la
   * suspendrait de nouveau au passage suivant.
   */
  async changerEtat(
    id: string,
    active: boolean,
    acteurId: string,
  ): Promise<PlanificationRapportVue> {
    const avant = await this.exiger(id);
    if (avant.active === active) return this.lire(id);

    const reprise = active && avant.createdBy.status === 'DISABLED';
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.reportSchedule.update({
            where: { id },
            data: {
              active,
              suspendedAt: null,
              suspensionReason: null,
              ...(active ? { startsOn: dateCivile(jourCourant()) } : {}),
              ...(reprise ? { createdByUserId: acteurId } : {}),
            },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.CHANGER_STATUT,
              resourceType: AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
              resourceId: id,
              actorUserId: acteurId,
              before: {
                active: avant.active,
                suspension: avant.suspensionReason,
                createurId: avant.createdByUserId,
              },
              after: {
                active,
                suspension: null,
                createurId: reprise ? acteurId : avant.createdByUserId,
              },
            },
            tx,
          );
        }),
    );
    return this.lire(id);
  }

  // -------------------------------------------------------------------------
  // CA-5 — la politique de l'entreprise
  // -------------------------------------------------------------------------

  async politique(): Promise<PolitiquePiecesJointes> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: { scheduledReportAttachments: true },
        }),
    );
    return { autorisees: entreprise?.scheduledReportAttachments ?? false };
  }

  async definirPolitique(
    entree: PolitiquePiecesJointes,
    acteurId: string,
  ): Promise<PolitiquePiecesJointes> {
    const avant = await this.politique();
    if (avant.autorisees === entree.autorisees) return avant;

    const tenantId = requireTenantId();
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.tenant.update({
            where: { id: tenantId },
            data: { scheduledReportAttachments: entree.autorisees },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.MODIFIER,
              resourceType: AUDIT_RESOURCES.ENTREPRISE,
              resourceId: tenantId,
              actorUserId: acteurId,
              before: { piecesJointesRapports: avant.autorisees },
              after: { piecesJointesRapports: entree.autorisees },
              reason: 'pièces jointes des rapports planifiés',
            },
            tx,
          );
        }),
    );
    return entree;
  }

  // -------------------------------------------------------------------------
  // CA-8 — le lien d'un courriel
  // -------------------------------------------------------------------------

  /**
   * Ce qu'ouvre le lien d'un courriel : un indicateur et une période.
   *
   * **La relation dans le `where`** (`HRP-081`) : l'envoi d'autrui n'est pas
   * lu, il répond 404. Et rien d'autre ne sort — ni chiffre, ni population :
   * le rapport se **recalcule à l'ouverture**, sous les droits du lecteur, si
   * bien qu'un droit perdu entre l'envoi et le clic ne rouvre rien (`CA-8`).
   */
  async ouvrirEnvoi(envoiId: string, userId: string): Promise<EnvoiRapportOuvert> {
    const envoi = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportDelivery.findFirst({
          where: { id: envoiId, recipientUserId: userId, status: 'ENVOYE' },
          select: {
            run: {
              select: {
                periodStart: true,
                periodEnd: true,
                schedule: { select: { indicatorCode: true, departmentId: true, siteId: true } },
              },
            },
          },
        }),
    );
    if (!envoi) throw ApiException.notFound('envoi');

    return {
      indicateur: envoi.run.schedule.indicatorCode as CodeIndicateur,
      debut: jourDe(envoi.run.periodStart),
      fin: jourDe(envoi.run.periodEnd),
      departementId: envoi.run.schedule.departmentId,
      siteId: envoi.run.schedule.siteId,
    };
  }

  // -------------------------------------------------------------------------

  private async lire(id: string): Promise<PlanificationRapportVue> {
    const ligne = await this.exiger(id);
    const derniers = await this.derniersPassages([id]);
    return vue(ligne, derniers.get(id) ?? null, jourCourant());
  }

  private async exiger(id: string): Promise<LignePlanification> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportSchedule.findUnique({ where: { id }, select: SELECTION }),
    );
    if (!ligne) throw ApiException.notFound('planification');
    return ligne;
  }

  /**
   * `CA-4` — chaque destinataire est un compte **actif** de l'entreprise qui
   * **lit** ce rapport ; le refus nomme les comptes en cause plutôt que
   * « destinataire invalide », qui ferait chercher le bon dans une liste.
   */
  private async exigerSaisieValide(saisie: SaisiePlanificationRapport): Promise<void> {
    const [comptes, departement, site] = await runWithoutAuthzScope(async () =>
      Promise.all([
        this.prisma.db.user.findMany({
          where: { id: { in: [...saisie.destinataires] }, status: 'ACTIVE' },
          select: { id: true },
        }),
        saisie.departementId
          ? this.prisma.db.department.findUnique({
              where: { id: saisie.departementId },
              select: { id: true },
            })
          : null,
        saisie.siteId
          ? this.prisma.db.site.findUnique({ where: { id: saisie.siteId }, select: { id: true } })
          : null,
      ]),
    );

    // Un filtre inconnu répond 404 (`HRP-096`) : l'ignorer aurait envoyé un
    // rapport d'entreprise sous un titre de département.
    if (saisie.departementId && !departement)
      throw ApiException.notFound('Département introuvable.');
    if (saisie.siteId && !site) throw ApiException.notFound('Site introuvable.');

    const actifs = new Set(comptes.map((compte) => compte.id));
    const droits = await this.attributions.effectiveRightsForMany([...actifs]);
    const refuses = saisie.destinataires.filter(
      (userId) =>
        !actifs.has(userId) ||
        porteDuDestinataire(saisie.indicateur, (p) => droits.get(userId)?.has(p) ?? false) === null,
    );

    if (refuses.length > 0) {
      throw ApiException.validation(
        refuses.map((userId) => ({
          field: `destinataires.${saisie.destinataires.indexOf(userId)}`,
          rule: REFUS_PLANIFICATION.DESTINATAIRE_NON_ELIGIBLE,
          params: { userId },
        })),
      );
    }
  }

  /** Le dernier passage de chaque planification, compté par statut. */
  private async derniersPassages(ids: readonly string[]): Promise<Map<string, Passage>> {
    if (ids.length === 0) return new Map();
    const passages = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.reportScheduleRun.findMany({
          where: { scheduleId: { in: [...ids] } },
          orderBy: { dueOn: 'desc' },
          distinct: ['scheduleId'],
          select: {
            scheduleId: true,
            dueOn: true,
            periodStart: true,
            periodEnd: true,
            deliveries: { select: { status: true } },
          },
        }),
    );
    return new Map(passages.map((passage) => [passage.scheduleId, passage]));
  }
}

// ---------------------------------------------------------------------------

const COMPTE = {
  id: true,
  email: true,
  employee: { select: { firstName: true, lastName: true } },
} as const;

const SELECTION = {
  id: true,
  indicatorCode: true,
  periodicity: true,
  runDay: true,
  departmentId: true,
  siteId: true,
  format: true,
  active: true,
  startsOn: true,
  suspendedAt: true,
  suspensionReason: true,
  createdByUserId: true,
  createdBy: { select: { ...COMPTE, status: true } },
  recipients: { select: { user: { select: COMPTE } }, orderBy: { userId: 'asc' } },
} as const;

interface CompteLu {
  id: string;
  email: string;
  employee: { firstName: string; lastName: string } | null;
}

interface LignePlanification {
  id: string;
  indicatorCode: string;
  periodicity: SaisiePlanificationRapport['periodicite'];
  runDay: number;
  departmentId: string | null;
  siteId: string | null;
  format: SaisiePlanificationRapport['format'];
  active: boolean;
  startsOn: Date;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  createdByUserId: string;
  createdBy: CompteLu & { status: string };
  recipients: readonly { user: CompteLu }[];
}

interface Passage {
  dueOn: Date;
  periodStart: Date;
  periodEnd: Date;
  deliveries: readonly { status: string }[];
}

/**
 * Un compte, **nommé par son dossier** quand il en a un ; par son adresse
 * sinon — un responsable purement administratif n'a pas de dossier
 * (`HRP-127`), et le désigner par un identifiant ne dirait rien.
 */
export function designer(compte: CompteLu): CompteDesigne {
  return {
    userId: compte.id,
    nom: compte.employee
      ? `${compte.employee.firstName} ${compte.employee.lastName}`
      : compte.email,
  };
}

function vue(
  ligne: LignePlanification,
  passage: Passage | null,
  aujourdhui: string,
): PlanificationRapportVue {
  const regle = { periodicite: ligne.periodicity, jourExecution: ligne.runDay };
  const depuis = jourDe(ligne.startsOn) > aujourdhui ? jourDe(ligne.startsOn) : aujourdhui;
  // Une échéance déjà servie n'est plus « prochaine » : on repart du lendemain.
  const prochaine = prochaineEcheance(regle, depuis);
  const servie = passage !== null && jourDe(passage.dueOn) >= prochaine;

  return {
    id: ligne.id,
    indicateur: ligne.indicatorCode as CodeIndicateur,
    libelle: INDICATEURS[ligne.indicatorCode as CodeIndicateur]?.libelle ?? ligne.indicatorCode,
    periodicite: ligne.periodicity,
    jourExecution: ligne.runDay,
    departementId: ligne.departmentId,
    siteId: ligne.siteId,
    format: ligne.format,
    destinataires: ligne.recipients.map((r) => designer(r.user)),
    createur: designer(ligne.createdBy),
    active: ligne.active,
    suspension:
      ligne.suspendedAt && ligne.suspensionReason
        ? {
            le: ligne.suspendedAt.toISOString(),
            motif: ligne.suspensionReason as MotifSuspensionPlanification,
          }
        : null,
    prochaineEcheance: ligne.active
      ? servie
        ? prochaineEcheance(regle, lendemain(jourDe(passage.dueOn)))
        : prochaine
      : null,
    dernierPassage: passage && {
      echeance: jourDe(passage.dueOn),
      periode: { debut: jourDe(passage.periodStart), fin: jourDe(passage.periodEnd) },
      envoyes: passage.deliveries.filter((d) => d.status === 'ENVOYE').length,
      ecartes: passage.deliveries.filter((d) => d.status === 'ECARTE').length,
      echecs: passage.deliveries.filter((d) => d.status === 'ECHEC').length,
    },
  };
}

function colonnes(saisie: SaisiePlanificationRapport) {
  return {
    indicatorCode: saisie.indicateur,
    periodicity: saisie.periodicite,
    runDay: saisie.jourExecution,
    departmentId: saisie.departementId,
    siteId: saisie.siteId,
    format: saisie.format,
  };
}

function saisieDe(ligne: LignePlanification): SaisiePlanificationRapport {
  return {
    indicateur: ligne.indicatorCode as CodeIndicateur,
    periodicite: ligne.periodicity,
    jourExecution: ligne.runDay,
    departementId: ligne.departmentId,
    siteId: ligne.siteId,
    format: ligne.format,
    destinataires: ligne.recipients.map((r) => r.user.id),
  };
}

/** Aplati pour le journal, destinataires **triés** : l'ordre n'est pas un changement. */
function aplatir(
  saisie: SaisiePlanificationRapport,
): Record<string, string | number | null | string[]> {
  return {
    indicateur: saisie.indicateur,
    periodicite: saisie.periodicite,
    jourExecution: saisie.jourExecution,
    departementId: saisie.departementId,
    siteId: saisie.siteId,
    format: saisie.format,
    destinataires: [...saisie.destinataires].sort(),
  };
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}

function jourDe(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dateCivile(jour: string): Date {
  return new Date(`${jour}T00:00:00.000Z`);
}

function lendemain(jour: string): string {
  const date = dateCivile(jour);
  date.setUTCDate(date.getUTCDate() + 1);
  return jourDe(date);
}

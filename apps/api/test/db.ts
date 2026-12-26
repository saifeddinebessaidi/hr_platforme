import { runWithoutTenant } from '../src/common/tenant/tenant-context';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Outillage des tests d'intégration.
 *
 * Il opère sur `hrp_test`, garanti distinct de `hrp_dev` par le garde-fou de
 * `test/jest-setup.ts` (HRP-002, CA-3).
 */

export const TENANT_A = '01930000-0000-7000-8000-0000000000aa';
export const TENANT_B = '01930000-0000-7000-8000-0000000000bb';

/** Vide les tables dans l'ordre des dépendances. */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  await runWithoutTenant('réinitialisation de la base de tests', async () => {
    await prisma.db.invitation.deleteMany({});
    await prisma.db.notification.deleteMany({});
    await prisma.db.emailMessage.deleteMany({});
    await prisma.db.passwordResetToken.deleteMany({});
    await prisma.db.mfaChallenge.deleteMany({});
    await prisma.db.mfaBackupCode.deleteMany({});
    await prisma.db.session.deleteMany({});
    // Les départements se référencent entre eux en `Restrict` : la hiérarchie
    // est d'abord mise à plat, sinon la suppression butte sur les parents.
    // Les dossiers employés citent sites, départements et grades en
    // `Restrict`, et se citent entre eux par `manager_id` : ils partent en
    // premier, et leur hiérarchie est d'abord mise à plat (HRP-036).
    await viderLHistorique(prisma);
    // Les documents citent le dossier **et** le fichier en `Restrict` : ils
    // partent avant les deux (HRP-045).
    await prisma.db.documentAccessLog.deleteMany({});
    await prisma.db.employeeDocument.deleteMany({});
    await prisma.db.employeeChangeRequest.deleteMany({});
    await prisma.db.employeeSalary.deleteMany({});
    // Les demandes du registre citent le dossier en `Restrict` (`HRP-099`) :
    // elles partent avant lui, comme les documents.
    await prisma.db.privacyRequest.deleteMany({});
    await prisma.db.retentionPolicy.deleteMany({});
    // Les checklists citent le dossier et leur responsable (HRP-055) : elles
    // partent avant les employés. Les tâches suivent leur checklist en
    // `Cascade`, mais `checklist_template_task` cite un employé en `SetNull`
    // et doit être vidée explicitement.
    await prisma.db.checklistTask.deleteMany({});
    await prisma.db.checklist.deleteMany({});
    await prisma.db.checklistTemplateTask.deleteMany({});
    await prisma.db.checklistTemplate.deleteMany({});
    // Les demandes citent le dossier en `Restrict` (HRP-060), et les
    // mouvements citent les demandes : les deux partent avant les employés,
    // dans cet ordre.
    await prisma.db.leaveBalanceMovement.deleteMany({});
    await prisma.db.leaveRequest.deleteMany({});
    // Les évaluations citent l'évalué **et** l'évaluateur en `Restrict`
    // (`HRP-078`) : elles partent avant les dossiers, et les campagnes avec
    // elles — une campagne vidée de ses évaluations ne retient plus rien.
    // Les notes complémentaires citent leur auteur en `Restrict` et suivent
    // l'évaluation en `Cascade` (`HRP-088`) — mais leur déclencheur d'ajout
    // seul refuse même la cascade : elles partent par leur propre porte,
    // avant les évaluations.
    // `HRP-126` — oubli réparé : l'objectif cite la compétence en `Restrict`
    // et l'entreprise aussi ; jalons et mises à jour partent en cascade
    // (l'ajout seul ne ferme que l'`UPDATE`). Il part **avant** les
    // évaluations : effacer une évaluation efface son entretien, dont la
    // clé `SET NULL` réécrirait `meeting_id` sur un objectif clos — ce que
    // `hrp_objectif_regles` refuse (`CA-8`).
    await prisma.db.objective.deleteMany({});
    await viderLesEvaluations(prisma);
    await prisma.db.evaluationCampaign.deleteMany({});
    /*
     * Les demandes de poste citent département, manager recruteur, circuit et
     * compétences en `Restrict` : elles partent **avant** tous les quatre.
     * Leurs exigences et leurs décisions suivent en cascade, et le
     * déclencheur d'ajout seul les laisse passer parce que la demande
     * parente a déjà disparu (`HRP-106`).
     */
    await prisma.db.jobRequest.deleteMany({});
    /*
     * `HRP-113`, `HRP-114` — ce qui pend sous la demande de poste. La
     * politique de mobilité est citée en `Restrict` par la demande : elle
     * part **après** elle, jamais avant. Les offres externes, elles, suivent
     * en cascade, et la ligne est là pour que l'ordre reste lisible.
     */
    await prisma.db.externalPosting.deleteMany({});
    await prisma.db.internalMobilityPolicy.deleteMany({});
    // `HRP-117` — les tranches du barème partent en cascade avec leur
    // politique ; le déclencheur d'immuabilité les laisse passer parce que
    // la politique parente a déjà disparu quand la cascade arrive.
    await prisma.db.bonusRecommendation.deleteMany({});
    await prisma.db.bonusBudgetException.deleteMany({});
    await prisma.db.bonusBudget.deleteMany({});
    await prisma.db.bonusPolicy.deleteMany({});
    // `HRP-127` — les délégations citent leurs comptes en `Restrict`.
    await prisma.db.delegation.deleteMany({});
    // `HRP-129` — passages, envois et destinataires partent en cascade ; la
    // planification cite son créateur, son département et son site.
    await prisma.db.reportSchedule.deleteMany({});
    // `HRP-134` — un jeton tient l'entreprise par une clé `RESTRICT`.
    await prisma.db.serviceToken.deleteMany({});
    // `HRP-133` — avant les comptes qu'elles citent.
    await prisma.db.ssoAttempt.deleteMany({});
    await prisma.db.ssoIdentity.deleteMany({});
    await prisma.db.ssoConfiguration.deleteMany({});
    // `HRP-132` — les exécutions citent leur demandeur en `Restrict` ; les
    // partages partent avec leur rapport (cascade), qui cite son auteur.
    await prisma.db.composedReportRun.deleteMany({});
    await prisma.db.composedReport.deleteMany({});
    // `HRP-130` — les propositions partent avec leur analyse (cascade).
    await prisma.db.skillExtraction.deleteMany({});
    /*
     * `HRP-109` — le catalogue de fiches de poste. Les versions citent leur
     * racine en `Restrict` : elles partent **avant** elle. Couper la lignée
     * par un `UPDATE` n'est pas une option — `hrp_modele_poste_fige` refuse
     * de toucher `parent_id` hors brouillon, et la première version publiée
     * aurait fait échouer l'effacement. `parent_id` désignant toujours la
     * racine, deux passes suffisent.
     */
    await prisma.db.jobTemplate.deleteMany({ where: { parentId: { not: null } } });
    await prisma.db.jobTemplate.deleteMany({});
    await prisma.db.department.updateMany({ where: {}, data: { managerEmployeeId: null } });
    await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
    await prisma.db.employee.deleteMany({});
    await prisma.db.jobRole.deleteMany({});
    await prisma.db.team.deleteMany({});
    await prisma.db.department.updateMany({ where: {}, data: { parentId: null } });
    await prisma.db.department.deleteMany({});
    await prisma.db.site.deleteMany({});
    await prisma.db.grade.deleteMany({});
    // Les compétences absorbées citent la conservée en `Restrict` (`HRP-105`),
    // et le dénouement se fait en remettant le lien à nul : à la différence
    // des versions d'un modèle d'évaluation, aucune immuabilité ne s'y oppose.
    await prisma.db.employeeSkill.deleteMany({});
    await prisma.db.skill.updateMany({ where: {}, data: { mergedIntoId: null, status: 'ACTIVE' } });
    await prisma.db.skill.deleteMany({});
    // Les règles citent leur type en `Restrict`, et les sites citaient leur
    // calendrier : les uns et les autres partent après (HRP-056).
    await prisma.db.leaveAccrualRule.deleteMany({});
    await prisma.db.leaveType.deleteMany({});
    await prisma.db.holiday.deleteMany({});
    await prisma.db.holidayCalendar.deleteMany({});
    // Les versions d'un modèle se citent entre elles en `Restrict` : elles
    // partent de la plus récente vers la première, sinon la suppression butte
    // sur une version qui en sert encore une autre (`HRP-075`). Mettre
    // `parent_id` à nul n'est pas une option : un `CHECK` lie ce champ au
    // rang de la version, et l'immuabilité refuserait l'`UPDATE`.
    await prisma.db.evaluationCriterion.deleteMany({});
    const modelesEvaluation = await prisma.db.evaluationTemplate.findMany({
      select: { id: true },
      orderBy: { version: 'desc' },
    });
    for (const modele of modelesEvaluation) {
      await prisma.db.evaluationTemplate.delete({ where: { id: modele.id } });
    }
    await prisma.db.customField.deleteMany({});
    await prisma.db.file.deleteMany({});
    // Les circuits citent leur auteur en `Restrict` et leurs étapes un rôle
    // par `approver_ref` : ils partent avant les deux (HRP-067).
    await prisma.db.workflowStep.deleteMany({});
    await prisma.db.workflow.deleteMany({});
    await prisma.db.roleAssignment.deleteMany({});
    await prisma.db.rolePermission.deleteMany({});
    await prisma.db.role.deleteMany({});
    // Avant les comptes : le journal référence son acteur en `onDelete:
    // Restrict`, précisément pour qu'aucune suppression de compte n'efface la
    // trace de ce qu'il a fait (HRP-026).
    await viderLeJournalDAudit(prisma);
    await prisma.db.user.deleteMany({});
    await prisma.db.tenant.deleteMany({});
  });
}

/**
 * Vide le journal d'audit (HRP-026).
 *
 * Exportée parce que toute suite qui recrée des comptes entre deux tests doit
 * passer par là : le journal référence son acteur en `onDelete: Restrict`,
 * précisément pour qu'aucune suppression de compte n'efface la trace de ce
 * qu'il a fait.
 *
 * La table est en ajout seul : son déclencheur refuse toute suppression qui
 * n'a pas posé `hrp.audit_purge` dans sa transaction, comme le fait la purge
 * de rétention (`HRP-099`). La suite de tests emprunte la même porte — il n'y
 * en a pas d'autre, et c'est bien le but.
 */
export async function viderLeJournalDAudit(prisma: PrismaService): Promise<void> {
  await prisma.db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
    // En SQL brut : l'extension Prisma refuse elle aussi `deleteMany` sur
    // cette table, et c'est le comportement voulu hors purge.
    await tx.$executeRawUnsafe('DELETE FROM "journal_audit"');
  });
}

/**
 * Vide l'historique professionnel (HRP-043).
 *
 * Même porte que le journal d'audit, et pour la même raison : la table est en
 * ajout seul, et son déclencheur refuse toute suppression qui n'a pas posé
 * `hrp.history_purge` dans sa transaction. La suite de tests emprunte le
 * chemin de la purge de rétention — il n'y en a pas d'autre, et c'est le but.
 *
 * Exportée parce que toute suite qui recrée des dossiers entre deux tests doit
 * passer par là : l'historique les référence en `onDelete: Restrict`.
 */
export async function viderLHistorique(prisma: PrismaService): Promise<void> {
  await prisma.db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL hrp.history_purge = 'on'");
    await tx.$executeRawUnsafe('DELETE FROM "employee_history"');
  });
}

/**
 * Vide les notes complémentaires (HRP-088).
 *
 * Même porte que le journal d'audit et l'historique professionnel, et pour
 * la même raison : la table est en ajout seul, et son déclencheur refuse
 * toute suppression — **cascade comprise** — qui n'a pas posé
 * `hrp.note_purge` dans sa transaction.
 */
export async function viderLesNotes(prisma: PrismaService): Promise<void> {
  await prisma.db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL hrp.note_purge = 'on'");
    // `HRP-135` — les sessions de calibration et leurs ajustements, en
    // ajout seul derrière la même porte.
    await tx.$executeRawUnsafe('DELETE FROM "session_calibration"');
    await tx.$executeRawUnsafe('DELETE FROM "evaluation_note"');
  });
}

/**
 * Vide les évaluations et leurs réponses (HRP-086, HRP-088).
 *
 * Les réponses d'une évaluation **arrêtée** ne s'effacent pas, cascade
 * comprise : le verrou de `RG-EVA-06` ne distingue pas la correction de la
 * suppression. Tant qu'un statut arrêté se rouvrait d'un cran (`HRP-087`),
 * une suite de tests pouvait revenir en arrière avant d'effacer ; une
 * évaluation **annulée**, elle, ne revient pas. On emprunte donc la porte de
 * purge, la même que le journal d'audit — il n'y en a pas d'autre.
 */
export async function viderLesEvaluations(prisma: PrismaService): Promise<void> {
  await prisma.db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL hrp.note_purge = 'on'");
    await tx.$executeRawUnsafe("SET LOCAL hrp.evaluation_purge = 'on'");
    await tx.$executeRawUnsafe('DELETE FROM "evaluation_note"');
    await tx.$executeRawUnsafe('DELETE FROM "evaluation_answer"');
    await tx.$executeRawUnsafe('DELETE FROM "evaluation"');
  });
}

/** Crée les deux entreprises témoins. */
export async function seedTenants(prisma: PrismaService): Promise<void> {
  await runWithoutTenant('amorçage des tests', async () => {
    await prisma.db.tenant.createMany({
      data: [
        {
          id: TENANT_A,
          name: 'Entreprise A',
          slug: 'entreprise-a',
          legalId: 'A-000',
          country: 'TN',
          defaultTimeZone: 'Africa/Tunis',
          currency: 'TND',
        },
        {
          id: TENANT_B,
          name: 'Entreprise B',
          slug: 'entreprise-b',
          legalId: 'B-000',
          country: 'TN',
          defaultTimeZone: 'Africa/Tunis',
          currency: 'TND',
        },
      ],
    });
  });
}

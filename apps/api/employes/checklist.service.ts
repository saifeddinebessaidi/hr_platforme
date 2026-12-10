import { Injectable } from '@nestjs/common';
import {
  MODELES_PAR_DEFAUT,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  ROLES,
  TACHE_DESACTIVATION_COMPTE,
  REFUS_CHECKLIST,
  calculerEcheance,
  peutCocher,
  resoudreResponsable,
  type ChecklistFiche,
  type ModeleChecklistFiche,
  type ModeleChecklistInput,
  type RoleResponsable,
  type TacheFiche,
  type TypeChecklist,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Checklists d'intégration et de départ (HRP-055, écran `EMP-LIF-001`).
 *
 * **L'instanciation est une copie.** Libellé, responsable et échéance sont
 * figés au moment où la date de référence est connue : un modèle corrigé en
 * mars ne doit pas réécrire ce qu'on a demandé à quelqu'un en janvier, ni
 * déplacer une échéance déjà passée.
 *
 * **L'idempotence vient de la base**, comme les rappels de `HRP-046` : la clé
 * unique `(entreprise, dossier, type)` fait qu'une fiche réenregistrée ne crée
 * pas une seconde checklist, sans lecture préalable que deux requêtes
 * simultanées contourneraient.
 *
 * **La relation autorise, pas la portée** (`HRP-045`) : lire une checklist
 * demande la permission, cocher une tâche demande d'en être le responsable —
 * ou d'être RH, parce qu'une checklist dont le responsable est parti doit
 * pouvoir se solder.
 */

/** Droits de l'appelant, lus une fois par le contrôleur. */
export interface DroitsChecklist {
  /** `employes.checklist.consulter`. */
  lire: boolean;
  /** `employes.checklist.configurer` — tient aussi lieu de droit RH. */
  configurer: boolean;
  /** `employes.checklist.cocher`. */
  cocher: boolean;
  userId: string | null;
}

interface LigneTache {
  id: string;
  label: string;
  roleOrigin: string | null;
  assigneeId: string | null;
  assignee: { firstName: string; lastName: string } | null;
  dueDate: Date;
  status: string;
  completedAt: Date | null;
  completedById: string | null;
  automatic: boolean;
  position: number;
}

interface LigneChecklist {
  id: string;
  employeeId: string;
  type: string;
  status: string;
  referenceDate: Date;
  completedAt: Date | null;
  tasks: LigneTache[];
}

const SELECTION_TACHE = {
  id: true,
  label: true,
  roleOrigin: true,
  assigneeId: true,
  assignee: { select: { firstName: true, lastName: true } },
  dueDate: true,
  status: true,
  completedAt: true,
  completedById: true,
  automatic: true,
  position: true,
} as const;

/** Date civile, sans heure : une échéance est un jour, pas un instant. */
function jour(date: Date): string {
  return date.toISOString().slice(0, 10);
}

@Injectable()
export class ChecklistService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // Modèle — CA-1
  // -------------------------------------------------------------------------

  /**
   * Le modèle d'un type, créé au premier accès depuis les valeurs par défaut.
   *
   * Créé **paresseusement** plutôt qu'à la création de l'entreprise : une
   * entreprise née avant ce ticket n'aurait aucun modèle, et il faudrait une
   * migration de données pour lui en donner un. Ici, le premier regard suffit.
   */
  async modele(type: TypeChecklist): Promise<ModeleChecklistFiche> {
    const taches = await this.tachesDuModele(type);

    return {
      type,
      taches: taches.map((tache, rang) => ({
        id: tache.id,
        libelle: tache.label,
        role: (tache.role as RoleResponsable | null) ?? null,
        responsableId: tache.assigneeId,
        decalageJours: tache.offsetDays,
        automatique: false,
        position: tache.position === 0 && rang > 0 ? rang : tache.position,
      })),
    };
  }

  /**
   * Réécrit un modèle **en entier**, jamais par delta.
   *
   * Même raison qu'`HRP-024` pour les rôles : un envoi partiel oblige à
   * deviner ce qui a été retiré, et deux écrans ouverts côte à côte se
   * marchent dessus sans que personne ne le voie.
   */
  async definirLeModele(
    type: TypeChecklist,
    input: ModeleChecklistInput,
  ): Promise<ModeleChecklistFiche> {
    const tenantId = requireTenantId();

    await this.prisma.db.$transaction(async (tx) => {
      const modele = await tx.checklistTemplate.upsert({
        where: { tenantId_type: { tenantId, type } },
        create: { tenantId, type },
        update: {},
        select: { id: true },
      });

      await tx.checklistTemplateTask.deleteMany({ where: { templateId: modele.id } });
      await tx.checklistTemplateTask.createMany({
        data: input.taches.map((tache, position) => ({
          tenantId,
          templateId: modele.id,
          label: tache.libelle,
          role: tache.role ?? null,
          assigneeId: tache.responsableId ?? null,
          offsetDays: tache.decalageJours,
          position,
        })),
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.MODELE_CHECKLIST,
          resourceId: modele.id,
          action: AUDIT_ACTIONS.MODIFIER,
          after: { type, taches: input.taches.length },
        },
        tx,
      );
    });

    return this.modele(type);
  }

  private async tachesDuModele(type: TypeChecklist): Promise<
    {
      id: string;
      label: string;
      role: string | null;
      assigneeId: string | null;
      offsetDays: number;
      position: number;
    }[]
  > {
    const tenantId = requireTenantId();
    const existant = await this.prisma.db.checklistTemplate.findFirst({
      where: { type },
      select: {
        id: true,
        tasks: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            label: true,
            role: true,
            assigneeId: true,
            offsetDays: true,
            position: true,
          },
        },
      },
    });

    if (existant) return existant.tasks;

    const cree = await this.prisma.db.checklistTemplate.create({
      data: {
        tenantId,
        type,
        tasks: {
          create: MODELES_PAR_DEFAUT[type].map((tache, position) => ({
            tenantId,
            label: tache.libelle,
            role: tache.role ?? null,
            assigneeId: tache.responsableId ?? null,
            offsetDays: tache.decalageJours,
            position,
          })),
        },
      },
      select: {
        tasks: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            label: true,
            role: true,
            assigneeId: true,
            offsetDays: true,
            position: true,
          },
        },
      },
    });

    return cree.tasks;
  }

  // -------------------------------------------------------------------------
  // Instanciation — CA-1, CA-2, CA-4
  // -------------------------------------------------------------------------

  /**
   * Instancie la checklist d'un dossier, si elle n'existe pas déjà.
   *
   * Rend `null` quand il y en avait déjà une : l'appelant n'a rien à
   * rattraper, et c'est le cas ordinaire d'une fiche réenregistrée.
   *
   * **Hors transaction de la fiche**, à dessein : une résolution de rôle qui
   * échoue ne doit pas faire perdre l'embauche qu'on vient de saisir. La
   * checklist se rattrape ; la fiche, non.
   */
  async instancier(
    employeId: string,
    type: TypeChecklist,
    dateReference: string,
  ): Promise<ChecklistFiche | null> {
    const tenantId = requireTenantId();
    const modele = await this.tachesDuModele(type);
    const contexte = await this.contexteDeResolution(employeId);

    const taches = modele.map((tache, position) => ({
      tenantId,
      label: tache.label,
      roleOrigin: tache.role,
      assigneeId: resoudreResponsable(
        { role: (tache.role as RoleResponsable | null) ?? null, responsableId: tache.assigneeId },
        contexte,
      ),
      dueDate: new Date(`${calculerEcheance(dateReference, tache.offsetDays)}T00:00:00.000Z`),
      position,
      automatic: false,
    }));

    // `CA-4` — la désactivation du compte figure sur toute checklist de
    // départ, sans être dans le modèle : ce n'est pas une préférence
    // d'entreprise, c'est ce que la plateforme fait le jour dit (`HRP-038`).
    if (type === 'DEPART') {
      taches.push({
        tenantId,
        label: TACHE_DESACTIVATION_COMPTE,
        roleOrigin: null,
        assigneeId: null,
        dueDate: new Date(`${dateReference}T00:00:00.000Z`),
        position: taches.length,
        automatic: true,
      });
    }

    try {
      const checklist = await this.prisma.db.$transaction(async (tx) => {
        const cree = await tx.checklist.create({
          data: {
            tenantId,
            employeeId: employeId,
            type,
            referenceDate: new Date(`${dateReference}T00:00:00.000Z`),
            tasks: { create: taches },
          },
          select: {
            id: true,
            employeeId: true,
            type: true,
            status: true,
            referenceDate: true,
            completedAt: true,
            tasks: { orderBy: { position: 'asc' }, select: SELECTION_TACHE },
          },
        });

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.CHECKLIST,
            resourceId: cree.id,
            action: AUDIT_ACTIONS.CREER,
            after: { type, employeId, dateReference, taches: taches.length },
          },
          tx,
        );

        return cree;
      });

      return this.fiche(checklist as LigneChecklist, {
        lire: true,
        configurer: false,
        cocher: false,
        userId: null,
      });
    } catch (erreur) {
      // L'unicité a joué : une checklist de ce type existe déjà pour ce
      // dossier. C'est le cas ordinaire d'une fiche réenregistrée, pas une
      // anomalie — et c'est la base qui l'a tranché, pas une lecture
      // préalable que deux requêtes simultanées auraient contournée.
      if (estUnDouble(erreur)) return null;
      throw erreur;
    }
  }

  /**
   * De quoi résoudre un rôle en personne (`CA-2`).
   *
   * Les titulaires sont lus **hors portée d'autorisation** : résoudre « le
   * responsable RH » ne doit pas dépendre du périmètre de celui qui
   * enregistre la fiche. L'isolation par entreprise, elle, n'est jamais
   * levée — la requête reste dans le tenant en portée.
   */
  private async contexteDeResolution(employeId: string): Promise<{
    managerId: string | null;
    titulaires: Partial<Record<string, readonly string[]>>;
  }> {
    return runWithoutAuthzScope(async () => {
      const employe = await this.prisma.db.employee.findFirst({
        where: { id: employeId },
        select: { managerId: true },
      });

      const attributions = await this.prisma.db.roleAssignment.findMany({
        where: { role: { code: { in: [...ROLES_RESOLUS] } } },
        select: { userId: true, role: { select: { code: true } } },
      });

      const comptes = attributions.map((attribution) => attribution.userId);
      const dossiers =
        comptes.length === 0
          ? []
          : await this.prisma.db.employee.findMany({
              where: { userId: { in: comptes } },
              // Ordre **stable** : deux instanciations du même modèle doivent
              // désigner la même personne, sinon « qui a reçu cette tâche »
              // dépendrait de l'ordre de lecture de la base.
              orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
              select: { id: true, userId: true },
            });

      const parCompte = new Map(dossiers.map((dossier) => [dossier.userId, dossier.id]));
      const titulaires: Record<string, string[]> = {};

      for (const dossier of dossiers) {
        for (const attribution of attributions) {
          if (attribution.userId !== dossier.userId) continue;
          const code = attribution.role.code;
          titulaires[code] ??= [];
          const id = parCompte.get(dossier.userId);
          if (id !== undefined && !titulaires[code].includes(id)) titulaires[code].push(id);
        }
      }

      return { managerId: employe?.managerId ?? null, titulaires };
    });
  }

  // -------------------------------------------------------------------------
  // Lecture — CA-5
  // -------------------------------------------------------------------------

  /**
   * Les checklists d'un dossier.
   *
   * Un dossier hors périmètre répond **404, jamais une liste vide** : une
   * liste vide laisse croire que le dossier existe et n'a pas de checklist,
   * là où il s'agit du dossier de quelqu'un d'autre (`HRP-045`). Le dossier
   * est donc exigé **avant** la lecture, et c'est l'isolation — puis la
   * portée — qui décide s'il est visible.
   */
  async lister(employeId: string, droits: DroitsChecklist): Promise<ChecklistFiche[]> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true },
    });
    if (!dossier) throw ApiException.notFound('employe');

    const lignes = await this.prisma.db.checklist.findMany({
      where: { employeeId: employeId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        employeeId: true,
        type: true,
        status: true,
        referenceDate: true,
        completedAt: true,
        tasks: { orderBy: { position: 'asc' }, select: SELECTION_TACHE },
      },
    });

    return Promise.all((lignes as LigneChecklist[]).map((ligne) => this.fiche(ligne, droits)));
  }

  /**
   * **Mes** tâches, tous dossiers confondus (`/moi/taches`).
   *
   * Hors portée d'autorisation, et c'est ce qui rend la route possible : une
   * tâche peut porter sur un dossier que son responsable n'a pas le droit de
   * lire — « préparer le poste de travail » n'ouvre pas le dossier du
   * personnel. Le filtre est la **relation** : `assigneeId = moi`, et rien
   * d'autre ne sort.
   */
  async mesTaches(userId: string | null): Promise<TacheFiche[]> {
    const moi = userId === null ? null : await this.employeDuCompte(userId);
    if (moi === null) return [];

    const lignes = await runWithoutAuthzScope(async () =>
      this.prisma.db.checklistTask.findMany({
        where: { assigneeId: moi, status: 'A_FAIRE' },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        select: SELECTION_TACHE,
      }),
    );

    return (lignes as LigneTache[]).map((ligne) =>
      tacheFiche(ligne, { employeId: moi, estRh: false }),
    );
  }

  // -------------------------------------------------------------------------
  // Cochage — CA-5, CA-6
  // -------------------------------------------------------------------------

  /**
   * Coche ou décoche une tâche.
   *
   * Un refus est un **403** et non un 404 : la tâche existe, elle est visible
   * de l'appelant, et « ce n'est pas la vôtre » n'est pas « cela n'existe
   * pas ». C'est la différence avec un dossier hors périmètre, que `HRP-045`
   * cache derrière un 404.
   */
  async cocher(tacheId: string, faite: boolean, droits: DroitsChecklist): Promise<TacheFiche> {
    const moi = droits.userId === null ? null : await this.employeDuCompte(droits.userId);
    const acteur = { employeId: moi, estRh: droits.configurer };

    // Lecture **hors portée** : une tâche peut porter sur un dossier que son
    // responsable n'a pas le droit de lire — « préparer le poste de travail »
    // n'ouvre pas le dossier du personnel. L'isolation par entreprise, elle,
    // s'applique : la requête passe par le client filtré.
    const tache = await this.prisma.db.checklistTask.findFirst({
      where: { id: tacheId },
      select: {
        ...SELECTION_TACHE,
        checklist: { select: { id: true, employeeId: true, type: true } },
      },
    });
    if (!tache) throw ApiException.notFound('tache_checklist');

    // **La relation autorise, pas la portée** (`HRP-045`), et ici il n'y a
    // pas d'autre choix : la portée appliquée à une requête est celle de la
    // permission que la route déclare, et `employes.checklist.cocher` est
    // accordée à tous en portée `propre`. S'en remettre à elle ferait
    // répondre 404 au responsable RH sur la tâche de quelqu'un d'autre — la
    // portée dirait « hors de votre périmètre » là où la relation dit
    // « c'est bien la vôtre à solder ». L'isolation par entreprise, elle,
    // s'applique à la lecture ci-dessus : une tâche d'une autre entreprise
    // n'est jamais trouvée.
    if (!peutCocher({ responsableId: tache.assigneeId, automatique: tache.automatic }, acteur)) {
      // Le code de refus voyage dans le message : la réponse doit nommer la
      // cause — « ce n'est pas la vôtre » et « personne ne coche celle-ci »
      // n'appellent pas le même geste de la part de l'écran.
      throw ApiException.forbidden(
        tache.automatic ? REFUS_CHECKLIST.TACHE_AUTOMATIQUE : REFUS_CHECKLIST.PAS_RESPONSABLE,
      );
    }

    const maintenant = new Date();

    // L'écriture sort de la portée : la décision d'autorisation vient d'être
    // prise ci-dessus, et le recalcul du statut de la checklist est une
    // **écriture de tenue de compte**, pas une action visant une ressource que
    // l'appelant désigne. Laissée sous portée, elle échouerait — la condition
    // de portée s'appliquerait à un `update` par identifiant.
    const { miseAJour, terminee } = await runWithoutAuthzScope(async () =>
      this.prisma.db.$transaction(async (tx) => {
        const apres = await tx.checklistTask.update({
          where: { id: tacheId },
          data: {
            status: faite ? 'FAITE' : 'A_FAIRE',
            completedAt: faite ? maintenant : null,
            completedById: faite ? moi : null,
          },
          select: SELECTION_TACHE,
        });

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.TACHE_CHECKLIST,
            resourceId: tacheId,
            action: AUDIT_ACTIONS.MODIFIER,
            before: { statut: tache.status },
            after: { statut: apres.status },
          },
          tx,
        );

        // `CA-6` — la dernière tâche cochée clôt la checklist. Compté **dans la
        // transaction** : deux cochages simultanés verraient sinon chacun une
        // tâche restante, et la checklist ne se fermerait jamais.
        const restantes = await tx.checklistTask.count({
          where: { checklistId: tache.checklist.id, status: 'A_FAIRE' },
        });

        const close = restantes === 0;
        await tx.checklist.update({
          where: { id: tache.checklist.id },
          data: {
            status: close ? 'TERMINEE' : 'EN_COURS',
            completedAt: close ? maintenant : null,
          },
        });

        return { miseAJour: apres as LigneTache, terminee: close && faite };
      }),
    );

    if (terminee) await this.avertirDeLaCloture(tache.checklist);

    return tacheFiche(miseAJour, acteur);
  }

  /**
   * Coche la tâche automatique de désactivation (`CA-4`, `HRP-038`).
   *
   * Appelée par la tâche des départs, **sans acteur** : le départ était déjà
   * décidé, personne ne l'applique le jour dit.
   */
  async cocherLaDesactivation(employeId: string, maintenant: Date): Promise<void> {
    const taches = await this.prisma.db.checklistTask.findMany({
      where: {
        automatic: true,
        status: 'A_FAIRE',
        checklist: { employeeId: employeId, type: 'DEPART' },
      },
      select: { id: true, checklistId: true },
    });

    for (const tache of taches) {
      await this.prisma.db.$transaction(async (tx) => {
        await tx.checklistTask.update({
          where: { id: tache.id },
          data: { status: 'FAITE', completedAt: maintenant },
        });

        const restantes = await tx.checklistTask.count({
          where: { checklistId: tache.checklistId, status: 'A_FAIRE' },
        });
        if (restantes === 0) {
          await tx.checklist.update({
            where: { id: tache.checklistId },
            data: { status: 'TERMINEE', completedAt: maintenant },
          });
        }

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.TACHE_CHECKLIST,
            resourceId: tache.id,
            action: AUDIT_ACTIONS.MODIFIER,
            after: { statut: 'FAITE', automatique: true },
          },
          tx,
        );
      });
    }
  }

  // -------------------------------------------------------------------------
  // Retards — CA-3
  // -------------------------------------------------------------------------

  /** Tâches échues et non faites d'une entreprise, avec leur responsable. */
  async tachesEnRetard(
    maintenant: Date,
  ): Promise<
    { id: string; label: string; assigneeId: string | null; dueDate: Date; employeeId: string }[]
  > {
    const lignes = await runWithoutAuthzScope(async () =>
      this.prisma.db.checklistTask.findMany({
        where: { status: 'A_FAIRE', automatic: false, dueDate: { lt: maintenant } },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          label: true,
          assigneeId: true,
          dueDate: true,
          checklist: { select: { employeeId: true } },
        },
      }),
    );

    return lignes.map((ligne) => ({
      id: ligne.id,
      label: ligne.label,
      assigneeId: ligne.assigneeId,
      dueDate: ligne.dueDate,
      employeeId: ligne.checklist.employeeId,
    }));
  }

  /** Avertit le responsable d'une tâche échue (`CA-3`). */
  async rappelerUneTache(tache: {
    id: string;
    label: string;
    assigneeId: string | null;
    dueDate: Date;
    employeeId: string;
  }): Promise<boolean> {
    if (tache.assigneeId === null) return false;

    const compte = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({
        where: { id: tache.assigneeId as string },
        select: { userId: true },
      }),
    );
    if (!compte?.userId) return false;

    const jours = Math.floor((Date.now() - tache.dueDate.getTime()) / (24 * 60 * 60 * 1000));

    const rapport = await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.EMPLOYES_CHECKLIST_TACHE_EN_RETARD,
      destinataires: [compte.userId],
      variables: { tache: tache.label, jours },
      resourceId: tache.id,
    });

    return rapport.delivrees > 0;
  }

  // -------------------------------------------------------------------------
  // Détails
  // -------------------------------------------------------------------------

  private async avertirDeLaCloture(checklist: {
    id: string;
    employeeId: string;
    type: string;
  }): Promise<void> {
    const destinataires = await runWithoutAuthzScope(async () =>
      this.prisma.db.roleAssignment.findMany({
        where: { role: { code: { in: [ROLES.HR_MANAGER, ROLES.HR_OFFICER] } } },
        select: { userId: true },
      }),
    );

    if (destinataires.length === 0) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.EMPLOYES_CHECKLIST_TERMINEE,
      destinataires: destinataires.map((ligne) => ligne.userId),
      resourceId: checklist.id,
    });
  }

  private async fiche(ligne: LigneChecklist, droits: DroitsChecklist): Promise<ChecklistFiche> {
    const moi = droits.userId === null ? null : await this.employeDuCompte(droits.userId);
    const acteur = { employeId: moi, estRh: droits.configurer };

    return {
      id: ligne.id,
      employeId: ligne.employeeId,
      type: ligne.type as TypeChecklist,
      statut: ligne.status as ChecklistFiche['statut'],
      dateReference: jour(ligne.referenceDate),
      termineeLe: ligne.completedAt?.toISOString() ?? null,
      taches: ligne.tasks.map((tache) => tacheFiche(tache, acteur)),
    };
  }

  private async employeDuCompte(userId: string): Promise<string | null> {
    const employe = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({ where: { userId }, select: { id: true } }),
    );

    return employe?.id ?? null;
  }
}

/** Rôles que l'instanciation sait résoudre, hors `MANAGER` qui vient du dossier. */
const ROLES_RESOLUS = [ROLES.HR_MANAGER, ROLES.HR_OFFICER, ROLES.TENANT_ADMIN] as const;

function tacheFiche(
  ligne: LigneTache,
  acteur: { employeId: string | null; estRh: boolean },
): TacheFiche {
  const echeance = jour(ligne.dueDate);

  return {
    id: ligne.id,
    libelle: ligne.label,
    responsableId: ligne.assigneeId,
    responsableNom: ligne.assignee
      ? `${ligne.assignee.firstName} ${ligne.assignee.lastName}`
      : null,
    roleOrigine: (ligne.roleOrigin as RoleResponsable | null) ?? null,
    echeance,
    statut: ligne.status as TacheFiche['statut'],
    faiteLe: ligne.completedAt?.toISOString() ?? null,
    faitePar: ligne.completedById,
    automatique: ligne.automatic,
    position: ligne.position,
    // Dérivé, jamais stocké : un drapeau « en retard » se périmerait au
    // premier passage de minuit sans que rien ne l'ait touché.
    enRetard: ligne.status === 'A_FAIRE' && echeance < new Date().toISOString().slice(0, 10),
    cochable: peutCocher({ responsableId: ligne.assigneeId, automatique: ligne.automatic }, acteur),
  };
}

/** Violation de la clé unique `(entreprise, dossier, type)`. */
function estUnDouble(erreur: unknown): boolean {
  return (erreur as { code?: string } | null)?.code === 'P2002';
}

export { PERMISSIONS as PERMISSIONS_CHECKLIST };

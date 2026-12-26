import { Injectable } from '@nestjs/common';
import {
  HORIZON_BIENTOT_JOURS,
  JOURS_HORIZON_ALERTE,
  PERMISSIONS,
  composerActionsDuJour,
  decalerDeJours,
  moduleRequisPour,
  regrouperParResponsable,
  severiteChangementDossier,
  severiteDEcheance,
  severiteDemandeConge,
  severiteEvaluateur,
  trierActions,
  type ActionPilotage,
  type ActionsDuJour,
  type Carte,
  type EffectiveRights,
  type Permission,
  type Responsable,
  type SectionActions,
  type SourceAction,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { createLogger } from '../common/logger/logger';
import { jourCourant } from '../conges/solde.service';
import { ChangementsDossierService } from '../employes/changements.service';
import { SuiviCampagneService } from '../performance/suivi.service';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('pilotage');

/** Ce que l'appelant détient, réduit à ce que les sections consultent. */
export interface DroitsPilotage {
  rights: EffectiveRights;
  /** Modules souscrits (`HRP-021`) ; vide pour un appel sans entreprise. */
  modulesActifs: readonly string[];
  /**
   * Le compte appelant. Une demande à quatre yeux qu'il a lui-même déposée
   * n'est pas une action **pour lui** : il ne peut pas la trancher.
   */
  userId?: string | null;
}

/**
 * La permission qui gouverne chaque section (`HRP-069`, même règle) : une
 * section que l'appelant ne lirait pas sur son propre écran est **absente**
 * de la réponse, pas vide — vide dirait « rien à faire » là où l'on ne sait
 * pas. Table **totale** : une source ajoutée sans sa garde ne compile pas.
 */
const GARDE_PAR_SOURCE: Readonly<Record<SourceAction, Permission | null>> = {
  CONGES: PERMISSIONS.CONGES_DEMANDE_VALIDER,
  EVALUATIONS: PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER,
  CHECKLISTS: PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER,
  DOCUMENTS: PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER,
  // Les demandes de modification structurelle d'un dossier : la permission
  // d'approbation désigne la population qui les tranche.
  MODIFICATIONS_DOSSIER: PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER,
};

/**
 * Le centre d'actions « à traiter aujourd'hui ».
 *
 * **Compose, ne décide rien** : chaque gravité vient d'une fonction pure du
 * domaine concerné (`@hrp/shared`, `pilotage/actions.ts`), le retard d'une
 * évaluation du suivi de campagne lui-même (`HRP-092`).
 *
 * **La portée est celle de la route** (`HRP-017`) : toutes les lectures
 * partent d'un modèle porté (`LeaveRequest`, `Checklist`, `Employee`), si
 * bien qu'un chargé RH rattaché à un département n'y voit que le sien sans
 * qu'une ligne d'ici le filtre. Seuls les **noms des valideurs** se lisent
 * hors portée — un valideur peut être rattaché ailleurs, et « en retard,
 * mais chez qui ? » est exactement ce qu'on vient chercher (`HRP-092`).
 */
@Injectable()
export class ActionsPilotageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly suivis: SuiviCampagneService,
    private readonly changements: ChangementsDossierService,
  ) {}

  async duJour(droits: DroitsPilotage, aujourdhui = jourCourant()): Promise<ActionsDuJour> {
    const lectures: Record<SourceAction, () => Promise<readonly ActionPilotage[]>> = {
      CONGES: () => this.conges(aujourdhui),
      EVALUATIONS: () =>
        this.evaluations(
          aujourdhui,
          droits.rights.has(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER),
        ),
      CHECKLISTS: () => this.checklists(aujourdhui),
      DOCUMENTS: () => this.documents(aujourdhui),
      MODIFICATIONS_DOSSIER: () => this.modificationsDossier(aujourdhui, droits.userId ?? null),
    };

    const lisibles = (Object.keys(GARDE_PAR_SOURCE) as SourceAction[]).filter((source) =>
      peutLire(GARDE_PAR_SOURCE[source], droits),
    );

    // En série et non en parallèle : la portée d'autorisation vit dans un
    // contexte asynchrone, et les lectures restent courtes (une par source).
    const sections: SectionActions[] = [];
    for (const source of lisibles) {
      sections.push({ source, actions: await this.section(source, lectures[source]) });
    }
    return composerActionsDuJour(aujourdhui, sections);
  }

  // -------------------------------------------------------------------------
  // Les sources
  // -------------------------------------------------------------------------

  /**
   * Les demandes de congé en attente, **par valideur** — « ce manager doit
   * valider ces demandes avant telle date ».
   */
  private async conges(aujourdhui: string): Promise<ActionPilotage[]> {
    const demandes = await this.prisma.db.leaveRequest.findMany({
      where: { status: 'PENDING' },
      select: {
        id: true,
        submittedAt: true,
        startDate: true,
        endDate: true,
        approverUserId: true,
        approverSource: true,
        employee: { select: { firstName: true, lastName: true } },
      },
    });

    const noms = await this.nomsDesComptes(
      demandes.flatMap((d) => (d.approverUserId !== null ? [d.approverUserId] : [])),
    );

    const lignes = demandes.map((demande) => {
      const debut = jour(demande.startDate);
      const { severite, echeance } = severiteDemandeConge(
        { soumiseLe: demande.submittedAt.toISOString(), debut },
        aujourdhui,
      );
      // Une demande confiée aux RH n'a pas de nom (`HRP-063`) ; un valideur
      // nommé sans dossier se lit par son adresse.
      const responsable: Responsable =
        demande.approverSource === 'HR' || demande.approverUserId === null
          ? { type: 'RH' }
          : {
              type: 'PERSONNE',
              id: demande.approverUserId,
              nom: noms.get(demande.approverUserId) ?? '',
            };
      return {
        responsable,
        element: {
          id: demande.id,
          libelle: `${demande.employee.firstName} ${demande.employee.lastName}`,
          sujet: null,
          periode: { debut, fin: jour(demande.endDate) },
          echeance,
          severite,
          lien: `/conges/${demande.id}`,
        },
      };
    });

    return regrouperParResponsable('CONGES', lignes, () => '/conges/equipe');
  }

  /**
   * Les évaluateurs des campagnes lancées, tels que le suivi les compte
   * (`HRP-092`) — avec sa relance quand l'appelant peut l'envoyer.
   */
  private async evaluations(aujourdhui: string, peutRelancer: boolean): Promise<ActionPilotage[]> {
    const campagnes = await this.prisma.db.evaluationCampaign.findMany({
      where: { status: 'LAUNCHED' },
      select: { id: true },
      orderBy: { closesOn: 'asc' },
    });

    const actions: ActionPilotage[] = [];
    for (const { id } of campagnes) {
      const suivi = await this.suivis.suivi(id, aujourdhui);
      for (const groupe of suivi.parEvaluateur) {
        const severite = severiteEvaluateur(groupe, suivi.synthese.joursRestants);
        if (severite === null) continue;

        // Sans évaluateur (`HRP-088`), c'est aux RH de reconfier la copie
        // sur le dossier — il n'y a personne à relancer.
        const responsable: Responsable =
          groupe.id === null
            ? { type: 'RH' }
            : { type: 'PERSONNE', id: groupe.id, nom: groupe.nom ?? '' };
        const relanceeAujourdhui = groupe.id !== null && suivi.relancesDuJour.includes(groupe.id);

        actions.push({
          cle: `EVALUATIONS:${id}:${groupe.id ?? 'SANS_EVALUATEUR'}`,
          source: 'EVALUATIONS',
          severite,
          responsable,
          nombre: groupe.aRendre,
          echeance: suivi.campagne.clotureLe,
          contexte: suivi.campagne.nom,
          lien: `/performance/campagnes/${id}/suivi`,
          elements: [],
          relance:
            peutRelancer && groupe.id !== null && !relanceeAujourdhui
              ? { campagneId: id, evaluateurId: groupe.id }
              : null,
          relanceeAujourdhui,
        });
      }
    }
    return trierActions(actions);
  }

  /**
   * Les tâches de checklist à faire, échues ou proches, **par responsable**.
   * Une tâche sans titulaire revient aux RH, qui l'attribuent (`HRP-055`).
   */
  private async checklists(aujourdhui: string): Promise<ActionPilotage[]> {
    const limite = decalerDeJours(aujourdhui, HORIZON_BIENTOT_JOURS);
    const listes = await this.prisma.db.checklist.findMany({
      where: { status: 'EN_COURS' },
      select: {
        employeeId: true,
        employee: { select: { firstName: true, lastName: true } },
        tasks: {
          // Une tâche automatique n'est cochée par personne (`HRP-055`, `CA-4`).
          where: { status: 'A_FAIRE', automatic: false, dueDate: { lte: versDate(limite) } },
          select: {
            id: true,
            label: true,
            dueDate: true,
            assigneeId: true,
            assignee: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    const lignes = listes.flatMap((liste) =>
      liste.tasks.flatMap((tache) => {
        const echeance = jour(tache.dueDate);
        const severite = severiteDEcheance(echeance, aujourdhui);
        if (severite === null) return [];
        const responsable: Responsable =
          tache.assigneeId !== null && tache.assignee !== null
            ? {
                type: 'PERSONNE',
                id: tache.assigneeId,
                nom: `${tache.assignee.firstName} ${tache.assignee.lastName}`,
              }
            : { type: 'PERSONNE_A_DESIGNER' };
        return [
          {
            responsable,
            element: {
              id: tache.id,
              libelle: tache.label,
              sujet: `${liste.employee.firstName} ${liste.employee.lastName}`,
              periode: null,
              echeance,
              severite,
              lien: `/employes/${liste.employeeId}?onglet=checklists`,
            },
          },
        ];
      }),
    );

    return regrouperParResponsable('CHECKLISTS', lignes, () => null);
  }

  /**
   * Les documents expirés ou qui expirent dans l'horizon du tableau de bord
   * (`HRP-096`, `documents_expirant`) — **comptés depuis le dossier**, qui
   * est porté, `EmployeeDocument` ne l'étant pas (`HRP-045`).
   */
  private async documents(aujourdhui: string): Promise<ActionPilotage[]> {
    const horizon = versDate(decalerDeJours(aujourdhui, JOURS_HORIZON_ALERTE));
    const dossiers = await this.prisma.db.employee.findMany({
      // Un parti n'a plus de pièce à renouveler.
      where: { status: { not: 'LEFT' }, documents: { some: { expiresOn: { lte: horizon } } } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        documents: {
          where: { expiresOn: { lte: horizon } },
          select: { id: true, title: true, expiresOn: true },
        },
      },
    });

    const lignes = dossiers.flatMap((dossier) =>
      dossier.documents.flatMap((document) => {
        if (document.expiresOn === null) return [];
        const echeance = jour(document.expiresOn);
        const severite = severiteDEcheance(echeance, aujourdhui, JOURS_HORIZON_ALERTE);
        if (severite === null) return [];
        return [
          {
            responsable: { type: 'RH' } as const,
            element: {
              id: document.id,
              libelle: document.title,
              sujet: `${dossier.firstName} ${dossier.lastName}`,
              periode: null,
              echeance,
              severite,
              lien: `/employes/${dossier.id}?onglet=documents`,
            },
          },
        ];
      }),
    );

    return regrouperParResponsable('DOCUMENTS', lignes, () => null);
  }

  /**
   * Les demandes de modification de dossier en attente — lues par la file du
   * service qui les tranche (`ChangementsDossierService.enAttente`), sous la
   * portée de la route. Les approbateurs sont une **population** (`HRP-063`) :
   * le responsable est « les RH », jamais une personne tirée au hasard.
   */
  private async modificationsDossier(
    aujourdhui: string,
    appelant: string | null,
  ): Promise<ActionPilotage[]> {
    // Les siennes sont écartées : « à trancher » ne vaut que pour un autre.
    const demandes = (await this.changements.enAttente()).filter(
      (demande) => demande.demandeurId !== appelant,
    );
    if (demandes.length === 0) return [];
    const dossiers = await this.prisma.db.employee.findMany({
      where: { id: { in: [...new Set(demandes.map((d) => d.employeId))] } },
      select: { id: true, firstName: true, lastName: true },
    });
    const noms = new Map(dossiers.map((d) => [d.id, `${d.firstName} ${d.lastName}`]));

    const lignes = demandes.map((demande) => {
      const { severite, echeance } = severiteChangementDossier(
        demande.creeLe.toISOString(),
        aujourdhui,
      );
      return {
        responsable: { type: 'RH' } as const,
        element: {
          id: demande.id,
          libelle: noms.get(demande.employeId) ?? '',
          sujet: null,
          periode: null,
          echeance,
          severite,
          lien: `/employes/${demande.employeId}`,
        },
      };
    });
    return regrouperParResponsable('MODIFICATIONS_DOSSIER', lignes, () => '/employes/changements');
  }

  // -------------------------------------------------------------------------
  // Internes
  // -------------------------------------------------------------------------

  /** Une section close sur son état (`HRP-069`) : l'échec est une valeur. */
  private async section(
    source: SourceAction,
    lecture: () => Promise<readonly ActionPilotage[]>,
  ): Promise<Carte<readonly ActionPilotage[]>> {
    try {
      return { etat: 'ok', valeur: await lecture() };
    } catch (erreur) {
      logger.error('Section du centre d’actions en échec', {
        section: source,
        error: (erreur as Error).message,
      });
      return { etat: 'erreur' };
    }
  }

  /**
   * Le nom d'un valideur, **hors portée** : il peut être rattaché ailleurs que
   * le périmètre de l'appelant. `await` à l'intérieur — une promesse Prisma
   * rendue sans attente repasserait par la portée (piège de `HRP-092`).
   */
  private async nomsDesComptes(userIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    return runWithoutAuthzScope(async () => {
      const dossiers = await this.prisma.db.employee.findMany({
        where: { userId: { in: ids } },
        select: { userId: true, firstName: true, lastName: true },
      });
      const noms = new Map<string, string>();
      for (const dossier of dossiers) {
        if (dossier.userId) noms.set(dossier.userId, `${dossier.firstName} ${dossier.lastName}`);
      }
      const sansDossier = ids.filter((id) => !noms.has(id));
      if (sansDossier.length > 0) {
        const comptes = await this.prisma.db.user.findMany({
          where: { id: { in: sansDossier } },
          select: { id: true, email: true },
        });
        for (const compte of comptes) noms.set(compte.id, compte.email);
      }
      return noms;
    });
  }
}

/** La permission est détenue **et** son module souscrit (`HRP-021`). */
function peutLire(permission: Permission | null, droits: DroitsPilotage): boolean {
  if (permission === null || !droits.rights.has(permission)) return false;
  const module = moduleRequisPour(permission);
  return module === null || droits.modulesActifs.includes(module);
}

function jour(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function versDate(jourCivil: string): Date {
  return new Date(`${jourCivil}T00:00:00.000Z`);
}

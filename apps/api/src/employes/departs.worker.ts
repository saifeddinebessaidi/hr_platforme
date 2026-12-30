import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { STATUT_TERMINAL, type CollaborateurSansManager } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { DesactivationService } from '../users/desactivation.service';
import { ChecklistService } from './checklist.service';
import { EmployesService } from './employes.service';
import { EvenementsDossierService } from './evenements';

const logger = createLogger('employes');

/** Départs traités par passage. Borne la durée d'un cycle. */
export const TAILLE_DE_LOT = 200;

/** Intervalle entre deux passages. */
export const INTERVALLE_MS = 60 * 60 * 1000;

/**
 * Désactivation des comptes à la date de départ (HRP-038, `RG-EMP-03`,
 * `TST-028`).
 *
 * **Elle s'exécute à la date de départ, pas à la saisie.** Un départ se note
 * presque toujours à l'avance : couper l'accès au moment où les RH
 * enregistrent la démission priverait la personne de ses outils pendant tout
 * son préavis (`CA-3`).
 *
 * Elle est écrite pour **rattraper**, pas seulement pour passer : la sélection
 * est `date de départ échue et pas encore parti`, pas `date de départ égale à
 * aujourd'hui`. Trois jours d'arrêt se rattrapent donc en une passe (`CA-4`),
 * et deux exécutions le même jour ne font rien la seconde fois — un dossier
 * déjà `LEFT` n'est plus sélectionné (`CA-2`, idempotence).
 *
 * Elle tourne **dans le processus de l'API**, comme la file de courriels
 * (`HRP-029`) et pour la même raison : un second processus à lancer serait
 * une étape orale de plus, et un passage par heure ne la justifie pas. La
 * bascule (`HRP-138`) décidera d'un ordonnanceur séparé.
 *
 * Ce qu'elle ne fait **pas** : réaffecter les collaborateurs du manager qui
 * part. La hiérarchie est une décision humaine (`CA-5`) ; la tâche signale, et
 * c'est tout.
 */

/** Ce qu'un passage a traité, et ce qu'il laisse à décider. */
export interface RapportDeDeparts {
  traites: number;
  /** Dossiers passés à `parti` lors de ce passage. */
  employes: readonly string[];
  /** Comptes effectivement coupés. Moins nombreux : tous n'en ont pas. */
  comptesCoupes: number;
  /** Collaborateurs laissés sans manager, à réaffecter **à la main** (`CA-5`). */
  sansManager: readonly CollaborateurSansManager[];
}

/** Un départ échu, tel que la sélection le rend. */
interface DepartEchu {
  id: string;
  tenantId: string;
  userId: string | null;
}

@Injectable()
export class DepartsWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  /** Garde-fou : un passage lent ne doit pas en déclencher un second en parallèle. */
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly desactivations: DesactivationService,
    private readonly employes: EmployesService,
    private readonly checklists: ChecklistService,
    private readonly evenements: EvenementsDossierService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `traiterLesDepartsEchus` directement : une minuterie
    // y rendrait les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('DepartsWorker', () => this.tick()),
      INTERVALLE_MS,
    );
    // `unref` : la tâche ne doit pas retenir le processus à l'arrêt.
    this.minuterie.unref();
    logger.info('Tâche des départs démarrée', { intervalleMs: INTERVALLE_MS });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.traiterLesDepartsEchus();
    } catch (erreur) {
      // Une anomalie du cycle ne doit pas arrêter la minuterie : le passage
      // suivant reprendra les départs restés en attente — c'est exactement le
      // rattrapage que `CA-4` demande.
      logger.error('Échec d’un passage de la tâche des départs', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /**
   * Traite tous les départs échus, toutes entreprises confondues.
   *
   * La **sélection** est transverse — exemption d'isolation déclarée, comme la
   * file de courriels — mais le **traitement** de chaque dossier se fait dans
   * la portée de son entreprise : c'est elle qui donne son `tenant_id` au
   * journal d'audit, et une entrée d'audit posée hors portée serait une entrée
   * de plateforme dans le journal d'un client (`HRP-022`).
   */
  async traiterLesDepartsEchus(
    maintenant: Date = new Date(),
    taille: number = TAILLE_DE_LOT,
  ): Promise<RapportDeDeparts> {
    const echus = await this.selectionner(maintenant, taille);

    const employes: string[] = [];
    const sansManager: CollaborateurSansManager[] = [];
    let comptesCoupes = 0;

    // Regroupés par entreprise : une seule résolution du rapport d'anomalies
    // par entreprise, au lieu d'une par départ.
    for (const [tenantId, departs] of regrouperParEntreprise(echus)) {
      for (const depart of departs) {
        const coupe = await runWithTenant(tenantId, () => this.traiterUnDepart(depart, maintenant));
        employes.push(depart.id);
        if (coupe) comptesCoupes += 1;
      }

      // Lu **après** les départs du lot : un collaborateur dont le manager
      // vient de partir doit y figurer, et il n'y figurerait pas s'il avait
      // été lu avant.
      const orphelins = await runWithTenant(tenantId, () =>
        this.employes.collaborateursSansManager(),
      );
      sansManager.push(...orphelins);
    }

    if (employes.length > 0) {
      logger.info('Départs traités', {
        traites: employes.length,
        comptesCoupes,
        sansManager: sansManager.length,
      });
    }

    return { traites: employes.length, employes, comptesCoupes, sansManager };
  }

  /**
   * Un départ : statut, puis accès.
   *
   * **Le statut d'abord, les portes ensuite**, comme `HRP-025` l'impose :
   * couper avant que le statut change laisserait une fenêtre où le compte se
   * reconnecte et rouvre une session. Et `DesactivationService.couper` est le
   * **seul** chemin — sessions, invitation en attente et jetons de
   * réinitialisation se ferment ensemble, là où un second chemin écrit ici en
   * oublierait la moitié.
   *
   * @returns `true` si un compte a été coupé. Tous les dossiers n'en ont pas.
   */
  private async traiterUnDepart(depart: DepartEchu, maintenant: Date): Promise<boolean> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: depart.id },
        data: { status: STATUT_TERMINAL, departureProcessedAt: maintenant },
      });

      if (depart.userId !== null) {
        await tx.user.update({ where: { id: depart.userId }, data: { status: 'DISABLED' } });
      }

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EMPLOYE,
          resourceId: depart.id,
          action: AUDIT_ACTIONS.CHANGER_STATUT,
          // **Aucun acteur** : le départ n'est décidé par personne au moment
          // où il s'applique, il était déjà saisi. Mettre ici le dernier
          // utilisateur passé serait lui attribuer un geste qu'il n'a pas
          // fait ; la tâche se reconnaît à `reason`.
          actorUserId: null,
          actorRoles: [],
          after: { statut: STATUT_TERMINAL, compteDesactive: depart.userId !== null },
          reason: 'tâche quotidienne des départs',
        },
        tx,
      );

      // `HRP-088`, `CA-7` — le second chemin par lequel un dossier passe à
      // `parti` passe par le **même** diffuseur que le premier
      // (`changerStatut`). Deux appels recopiés auraient fini par ne pas
      // annuler les mêmes évaluations — c'est le défaut que `HRP-025` décrit
      // sur la coupure d'accès.
      await this.evenements.departDans(tx, { employeId: depart.id });
    });

    // `HRP-055`, CA-4 — la tâche « désactivation du compte » de la checklist
    // de départ est cochée **par la plateforme**, au moment où elle a lieu.
    // Elle n'est pas cochable à la main : la cocher affirmerait un fait que
    // la plateforme n'a pas encore produit.
    await this.checklists.cocherLaDesactivation(depart.id, maintenant);

    if (depart.userId === null) return false;

    // Hors transaction : la coupure ferme des sessions que le service de
    // session gère hors portée tenant, et elle consigne son propre constat.
    const effets = await this.desactivations.couper(depart.userId, maintenant);

    await this.audit.consignerDetache({
      resourceType: AUDIT_RESOURCES.COMPTE,
      resourceId: depart.userId,
      action: AUDIT_ACTIONS.ACCES_REFUSE,
      actorUserId: null,
      actorRoles: [],
      after: {
        sessionsFermees: effets.sessions,
        invitationsAnnulees: effets.invitations,
        jetonsInvalides: effets.jetonsDeReinitialisation,
        employeId: depart.id,
      },
      reason: 'départ échu',
    });

    return true;
  }

  /**
   * Départs échus : date atteinte et dossier pas encore clos.
   *
   * `<=` et non `=` : c'est ce qui fait le rattrapage (`CA-4`). Et
   * `status != LEFT` est ce qui fait l'idempotence (`CA-2`) — un dossier déjà
   * traité sort de la sélection, sans qu'aucun drapeau n'ait à être tenu.
   */
  private async selectionner(maintenant: Date, taille: number): Promise<DepartEchu[]> {
    const finDeJournee = new Date(
      Date.UTC(
        maintenant.getUTCFullYear(),
        maintenant.getUTCMonth(),
        maintenant.getUTCDate(),
        0,
        0,
        0,
        0,
      ),
    );

    // Exemption déclarée : la tâche est transverse par nature, elle couvre
    // toutes les entreprises (`HRP-011`, CA-4).
    return runWithoutTenant('traitement des départs échus', () =>
      this.prisma.db.employee.findMany({
        where: { status: { not: STATUT_TERMINAL }, departureDate: { lte: finDeJournee } },
        orderBy: [{ departureDate: 'asc' }],
        take: taille,
        select: { id: true, tenantId: true, userId: true },
      }),
    );
  }
}

/** Les départs d'un lot, rangés par entreprise. */
function regrouperParEntreprise(departs: readonly DepartEchu[]): Map<string, DepartEchu[]> {
  const parEntreprise = new Map<string, DepartEchu[]>();
  for (const depart of departs) {
    const lot = parEntreprise.get(depart.tenantId);
    if (lot) lot.push(depart);
    else parEntreprise.set(depart.tenantId, [depart]);
  }
  return parEntreprise;
}

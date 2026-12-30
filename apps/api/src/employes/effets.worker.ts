import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { TypeChangement } from '@hrp/shared';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { EvenementsDossierService, type SuiteDeDossier } from './evenements';
import { verifierBoucleManager, verrouillerLaHierarchie, type ClientSql } from './manager-boucle';
import { jourDe } from './historique.service';

const logger = createLogger('employes');

/** Effets traités par passage. Borne la durée d'un cycle. */
export const TAILLE_DE_LOT_EFFETS = 200;

/** Intervalle entre deux passages. */
export const INTERVALLE_EFFETS_MS = 60 * 60 * 1000;

/**
 * Application des changements à **date d'effet atteinte** (HRP-043, CA-2).
 *
 * Une promotion se décide en mars pour avril. L'historique l'enregistre le
 * jour de la décision — c'est ce qui permet de la relire — mais la fiche ne
 * doit pas la porter avant son terme : un organigramme qui annonce un poste
 * que la personne n'occupe pas encore fait assigner des tâches à quelqu'un qui
 * n'est pas en place.
 *
 * Écrite pour **rattraper**, comme la tâche des départs (`HRP-038`) : la
 * sélection est « date d'effet échue et pas encore appliquée », jamais « date
 * d'effet égale à aujourd'hui ». Trois jours d'arrêt se rattrapent en une
 * passe, et deux exécutions le même jour ne font rien la seconde fois — une
 * entrée appliquée sort de la sélection.
 *
 * Une entrée **corrigée** n'est jamais appliquée : c'est précisément ce que
 * `CA-5` permet d'annuler avant l'échéance.
 */

/** Ce qu'un passage a fait. */
export interface RapportDEffets {
  examinees: number;
  appliquees: number;
  /** Entrées écartées parce qu'elles ne sont plus applicables. */
  abandonnees: number;
}

/** Une entrée échue, telle que la sélection la rend. */
interface EffetEchu {
  id: string;
  tenantId: string;
  employeeId: string;
  changeType: string;
  valueAfter: string | null;
  valueAfterRef: string | null;
}

type ClientAffectation = Pick<PrismaService['db'], 'employee' | 'jobRole'>;

/** Colonne de la fiche portée par chaque type de changement. */
const COLONNE: Partial<Record<TypeChangement, string>> = {
  POSTE: 'jobTitle',
  DEPARTEMENT: 'departmentId',
  EQUIPE: 'teamId',
  SITE: 'siteId',
  GRADE: 'gradeId',
  MANAGER: 'managerId',
};

@Injectable()
export class EffetsWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie?: ReturnType<typeof setInterval>;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly evenements: EvenementsDossierService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `appliquerLesEffetsEchus` directement : une minuterie
    // y rendrait les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('EffetsWorker', () => this.tick()),
      INTERVALLE_EFFETS_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche des effets différés démarrée', { intervalleMs: INTERVALLE_EFFETS_MS });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.appliquerLesEffetsEchus();
    } catch (erreur) {
      // Une anomalie ne doit pas arrêter la minuterie : le passage suivant
      // reprendra les entrées restées en attente.
      logger.error('Échec d’un passage de la tâche des effets différés', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /**
   * Porte sur les fiches les changements dont la date d'effet est atteinte.
   *
   * La sélection est faite **hors portée tenant** — une tâche n'appartient à
   * aucune entreprise — puis chaque entrée est traitée **sous la portée de la
   * sienne**, pour que les écritures et l'isolation restent celles de son
   * entreprise (`HRP-011`).
   */
  async appliquerLesEffetsEchus(
    maintenant = new Date(),
    taille = TAILLE_DE_LOT_EFFETS,
  ): Promise<RapportDEffets> {
    const finDeJournee = new Date(`${jourDe(maintenant)}T23:59:59.999Z`);

    const echues = await runWithoutTenant('tâche des effets différés (HRP-043)', () =>
      this.prisma.db.employeeHistory.findMany({
        where: {
          appliedAt: null,
          correctedAt: null,
          effectiveDate: { lte: finDeJournee },
        },
        orderBy: [{ effectiveDate: 'asc' }, { id: 'asc' }],
        take: taille,
        select: {
          id: true,
          tenantId: true,
          employeeId: true,
          changeType: true,
          valueAfter: true,
          valueAfterRef: true,
        },
      }),
    );

    let appliquees = 0;
    let abandonnees = 0;

    for (const effet of echues as EffetEchu[]) {
      const porte = await runWithTenant(effet.tenantId, () =>
        this.appliquerUnEffet(effet, maintenant),
      );
      if (porte) appliquees += 1;
      else abandonnees += 1;
    }

    if (echues.length > 0) {
      logger.info('Effets différés appliqués', {
        examinees: echues.length,
        appliquees,
        abandonnees,
      });
    }

    return { examinees: echues.length, appliquees, abandonnees };
  }

  /**
   * Applique une entrée, ou l'abandonne en la marquant corrigée.
   *
   * Le **refus de boucle est rejoué ici** et non seulement à la saisie : entre
   * la décision et l'échéance, la hiérarchie a pu changer, et un rattachement
   * inoffensif en mars peut refermer une boucle en avril. L'entrée est alors
   * barrée avec son motif plutôt qu'appliquée — `CA-5` donne exactement cette
   * forme à une entrée qui ne doit plus compter.
   */
  private async appliquerUnEffet(effet: EffetEchu, maintenant: Date): Promise<boolean> {
    const colonne = COLONNE[effet.changeType as TypeChangement];
    if (!colonne) {
      await this.abandonner(effet.id, 'type de changement non applicable', maintenant);
      return false;
    }

    const valeur = effet.changeType === 'POSTE' ? effet.valueAfter : effet.valueAfterRef;

    let suites: readonly SuiteDeDossier[] = [];

    const porte = await this.prisma.db.$transaction(async (tx) => {
      if (effet.changeType === 'MANAGER' && valeur !== null) {
        await verrouillerLaHierarchie(tx as unknown as ClientSql, effet.tenantId);
        const verdict = await verifierBoucleManager(
          tx as unknown as ClientSql,
          effet.tenantId,
          effet.employeeId,
          valeur,
        );
        if (verdict.chemin !== null || verdict.tronquee) {
          await tx.employeeHistory.update({
            where: { id: effet.id },
            data: {
              correctedAt: maintenant,
              correctionReason:
                'rattachement abandonné : il refermerait la hiérarchie sur elle-même',
            },
          });
          logger.warn('Effet différé abandonné — boucle de managers', { entree: effet.id });
          return false;
        }
      }

      // Lu **avant** l'écriture : c'est l'ancien rattachement, et il entre
      // dans la trace de la réaffectation (`HRP-088`).
      const avant =
        effet.changeType === 'MANAGER'
          ? await tx.employee.findFirst({
              where: { id: effet.employeeId },
              select: { managerId: true },
            })
          : null;

      await tx.employee.update({
        where: { id: effet.employeeId },
        data: {
          [colonne]: valeur,
          ...(await this.affectationQuiSuit(tx as unknown as ClientAffectation, effet)),
        } as never,
      });
      await tx.employeeHistory.update({
        where: { id: effet.id },
        data: { appliedAt: maintenant },
      });

      // `HRP-088`, `RG-EVA-07` — **le lien manager a deux auteurs** : la
      // modification immédiate (`HRP-039`) et cet effet différé, qui le
      // porte au jour dit (`HRP-043`). Les deux appellent le même diffuseur ;
      // sans cela, une promotion décidée en mars aurait réaffecté les
      // évaluations et la même promotion datée d'avril ne l'aurait pas
      // fait — la différence la plus difficile à trouver qui soit.
      if (effet.changeType === 'MANAGER' && (avant?.managerId ?? null) !== valeur) {
        suites = await this.evenements.managerChangeDans(tx, {
          employeId: effet.employeeId,
          ancienManagerId: avant?.managerId ?? null,
          nouveauManagerId: valeur,
        });
      }

      return true;
    });

    // Hors transaction, comme partout ailleurs (`HRP-060`) : une panne de la
    // messagerie ne doit pas annuler un effet qu'on vient d'appliquer.
    await this.evenements.notifier(suites);
    return porte;
  }

  /**
   * Équipe et rôle, mis d'accord avec l'effet qu'on applique.
   *
   * Chaque entrée se suffit : département, équipe et poste datés du même jour
   * s'appliquent dans n'importe quel ordre et finissent au même endroit.
   */
  private async affectationQuiSuit(
    tx: ClientAffectation,
    effet: EffetEchu,
  ): Promise<{ teamId?: string | null; jobRoleId?: string | null }> {
    const ref = effet.valueAfterRef;

    if (effet.changeType === 'POSTE') {
      if (ref === null) return { jobRoleId: null };
      const role = await tx.jobRole.findFirst({ where: { id: ref }, select: { teamId: true } });
      return role ? { teamId: role.teamId, jobRoleId: ref } : { jobRoleId: null };
    }
    if (effet.changeType !== 'DEPARTEMENT' && effet.changeType !== 'EQUIPE') return {};

    const dossier = await tx.employee.findFirst({
      where: { id: effet.employeeId },
      select: { teamId: true, team: { select: { departmentId: true } } },
    });
    const conserve =
      effet.changeType === 'EQUIPE'
        ? dossier?.teamId === ref
        : dossier?.team == null || dossier.team.departmentId === ref;
    if (conserve) return {};
    return effet.changeType === 'EQUIPE' ? { jobRoleId: null } : { teamId: null, jobRoleId: null };
  }

  private async abandonner(id: string, motif: string, maintenant: Date): Promise<void> {
    await this.prisma.db.employeeHistory.update({
      where: { id },
      data: { correctedAt: maintenant, correctionReason: motif },
    });
  }
}

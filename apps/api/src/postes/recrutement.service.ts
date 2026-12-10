import {
  REFUS_POURVOI,
  SUITE_PAR_MODE,
  type CompetenceProposee,
  type ExigenceCompetence,
  type ModePourvoi,
  type PreRemplissageEmploye,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import type { ActeurAutorise } from '../authz/scope.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import type {
  AbonneDossier,
  ClientTransactionDossier,
  EmbaucheDEmploye,
} from '../employes/evenements';
import { PrismaService } from '../prisma/prisma.service';
import { PostesService } from './postes.service';
import type { ClientTransactionPoste } from './transaction';

/**
 * Recrutement : clôture « pourvu » et rattachement du dossier (HRP-115,
 * `EXI-POS-07`, `RG-POS-04`).
 *
 * Cinq décisions portent ce service.
 *
 * **Pourvoir reste le geste `pourvoir` de `HRP-106`**, enrichi d'un mode :
 * un second chemin de clôture aurait fini par ne plus verrouiller dans le
 * même ordre ni auditer pareil (`HRP-062`, `HRP-086`, `HRP-114`, même
 * engagement). Le pas et le rattachement tombent dans **une transaction**.
 *
 * **Le mode est déclaré, jamais inféré** : l'inférer de la présence d'un
 * identifiant aurait fait d'un champ oublié une embauche, c'est-à-dire un
 * second dossier pour celui qu'on vient de promouvoir (`HRP-036`, une
 * réembauche est un nouveau dossier, jamais une résurrection).
 *
 * **Le service ne crée ni ne mute aucun dossier** (`CA-1`, `CA-2`) : il rend
 * un **pré-remplissage**, et c'est `EMP-PRO-002` qui écrit, par la porte que
 * tout le monde emprunte (`HRP-039`). Un second chemin de création aurait
 * fini par ne pas tenir l'historique professionnel ni instancier la
 * checklist (`HRP-047`, `HRP-070`, même arbitrage) — et `CA-4` tient parce
 * que `HRP-055` s'accroche déjà à cette porte-là.
 *
 * **Les candidatures internes sont rangées, jamais effacées** : la clôture
 * marque celle du recruté `RETENUE` et les autres `NON_RETENUE`. Les
 * laisser « soumises » indéfiniment aurait fait de `/moi/candidatures` un
 * écran qui ment (`HRP-112`). Ce sont des **salariés de la maison** :
 * `RG-POS-04` parle des candidats **externes**, dont il n'existe ici ni
 * table, ni champ, ni statut (`CA-7`).
 *
 * **Le délai de recrutement n'a pas une ligne ici** : `HRP-109` l'a défini
 * une fois, de la soumission à la clôture, pour les seuls postes pourvus
 * (`CA-3`). Deux ancrages auraient fait deux chiffres sous un même nom
 * (`RG-REP-01`, `HRP-108`).
 */
@Injectable()
export class RecrutementService implements AbonneDossier {
  readonly domaine = 'postes';

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly postes: PostesService,
  ) {}

  /**
   * Déclarer le poste pourvu (`CA-2`, `CA-3`, `CA-6`).
   *
   * Rend le pré-remplissage : l'écran sait alors s'il doit proposer une
   * mutation ou une création, **sans rejouer la règle** (`HRP-069`,
   * `HRP-070`).
   */
  async pourvoir(
    demandeId: string,
    entree: { mode: ModePourvoi; employeId?: string | undefined; commentaire?: string | undefined },
    acteur: ActeurAutorise,
  ): Promise<PreRemplissageEmploye> {
    const employeId = await this.recruteDeclare(entree);

    await this.prisma.db.$transaction(async (tx) => {
      await this.postes.avancerDans(tx, demandeId, 'pourvoir', entree.commentaire ?? null, acteur);

      if (employeId !== null) {
        await tx.jobRequest.update({
          where: { id: demandeId },
          data: { employeeHiredId: employeId },
        });
        await this.consignerLeRattachement(tx, demandeId, employeId, acteur.userId, 'INTERNE');
      }

      await this.rangerLesCandidatures(tx, demandeId, employeId);
    });

    return this.preRemplissage(demandeId, acteur);
  }

  /**
   * Clore une demande sans l'avoir pourvue (`HRP-106`, `CA-3` ici).
   *
   * Même geste qu'avant, **plus le rangement des candidatures** : un
   * recrutement abandonné laissait les candidats « en examen » pour
   * toujours, c'est-à-dire un écran `/moi/candidatures` qui ment
   * (`HRP-112`). Personne n'est retenu, elles passent donc toutes en
   * `NON_RETENUE`.
   */
  async clore(demandeId: string, motif: string | null, acteur: ActeurAutorise): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await this.postes.avancerDans(tx, demandeId, 'clore', motif, acteur);
      await this.rangerLesCandidatures(tx, demandeId, null);
    });
  }

  /**
   * `CA-1`, `CA-5` — le formulaire `EMP-PRO-002`, pré-rempli.
   *
   * Lisible dès que le poste est pourvu, et **seulement** alors : proposer
   * d'embaucher sur un poste encore ouvert aurait court-circuité la
   * décision que `RG-POS-03` confie aux RH.
   */
  async preRemplissage(demandeId: string, acteur: ActeurAutorise): Promise<PreRemplissageEmploye> {
    await this.postes.pourPublication(demandeId, acteur);

    const demande = await this.prisma.db.jobRequest.findFirstOrThrow({
      where: { id: demandeId },
      select: {
        id: true,
        title: true,
        status: true,
        departmentId: true,
        hiringManagerId: true,
        hiringManager: { select: { siteId: true } },
        sourceTemplate: { select: { gradeId: true } },
        employeeHiredId: true,
        employeeHired: { select: { id: true, firstName: true, lastName: true } },
        skills: {
          select: {
            skillId: true,
            requirement: true,
            minLevel: true,
            skill: { select: { label: true } },
          },
        },
      },
    });

    if (demande.status !== 'POURVUE') {
      throw ApiException.conflict(REFUS_POURVOI.POSTE_NON_POURVU, [
        {
          field: 'statut',
          rule: REFUS_POURVOI.POSTE_NON_POURVU,
          params: { statut: demande.status },
        },
      ]);
    }

    const competences: CompetenceProposee[] = demande.skills.map((exigence) => ({
      competenceId: exigence.skillId,
      libelle: exigence.skill.label,
      exigence: exigence.requirement as ExigenceCompetence,
      niveauMin: exigence.minLevel,
    }));

    return {
      demandeId: demande.id,
      intitule: demande.title,
      // L'intitulé de la demande **est** le poste du dossier : c'est la même
      // chose nommée deux fois, et en faire deux champs aurait laissé une
      // fiche employé dire autre chose que le poste qui l'a recrutée.
      poste: demande.title,
      departementId: demande.departmentId,
      managerId: demande.hiringManagerId,
      gradeId: demande.sourceTemplate?.gradeId ?? null,
      siteId: demande.hiringManager.siteId,
      competences,
      employeRecrute:
        demande.employeeHired === null
          ? null
          : {
              id: demande.employeeHired.id,
              nom: `${demande.employeeHired.firstName} ${demande.employeeHired.lastName}`,
            },
      suite: demande.employeeHiredId === null ? SUITE_PAR_MODE.EXTERNE : SUITE_PAR_MODE.INTERNE,
    };
  }

  // ---------------------------------------------------------------------------
  // Abonné aux mouvements de dossier (`HRP-088`)
  // ---------------------------------------------------------------------------

  /** `CA-3` — le dossier créé depuis une demande lui est rattaché. */
  async embaucheDans(
    tx: ClientTransactionDossier,
    evenement: EmbaucheDEmploye,
  ): Promise<readonly never[]> {
    /*
     * Hors portée : la création d'un dossier n'est pas une lecture de poste,
     * et la portée de l'appelant est celle de `employes.fiche.modifier`
     * (`HRP-081`, même raison). L'entreprise, elle, n'est jamais levée.
     */
    const demande = await runWithoutAuthzScope(
      async () =>
        await tx.jobRequest.findFirst({
          where: { id: evenement.demandePosteId, tenantId: requireTenantId() },
          select: { id: true, status: true, employeeHiredId: true },
        }),
    );
    if (demande === null) throw ApiException.notFound('demande_poste');

    if (demande.status !== 'POURVUE') {
      throw ApiException.conflict(REFUS_POURVOI.POSTE_NON_POURVU, [
        {
          field: 'demandePosteId',
          rule: REFUS_POURVOI.POSTE_NON_POURVU,
          params: { statut: demande.status },
        },
      ]);
    }
    if (demande.employeeHiredId !== null) {
      throw ApiException.conflict(REFUS_POURVOI.DEJA_RATTACHE, [
        { field: 'demandePosteId', rule: REFUS_POURVOI.DEJA_RATTACHE },
      ]);
    }

    await tx.jobRequest.update({
      where: { id: demande.id },
      data: { employeeHiredId: evenement.employeId },
    });
    await this.consignerLeRattachement(tx, demande.id, evenement.employeId, null, 'EXTERNE');

    return [];
  }

  /** La performance suit les mutations ; les postes, non (`HRP-088`). */
  async managerChangeDans(): Promise<readonly never[]> {
    return [];
  }

  async departDans(): Promise<readonly never[]> {
    return [];
  }

  /** Rien ne part : le rattachement n'intéresse personne hors du dossier. */
  async notifier(): Promise<void> {
    return;
  }

  // ---------------------------------------------------------------------------
  // Interne
  // ---------------------------------------------------------------------------

  /**
   * Le dossier recruté, quand le mode en désigne un.
   *
   * **Refusé et non ignoré** en mode externe (`HRP-068`, même arbitrage) :
   * accepté en silence, l'identifiant aurait fait croire à un rattachement
   * que personne n'écrit.
   */
  private async recruteDeclare(entree: {
    mode: ModePourvoi;
    employeId?: string | undefined;
  }): Promise<string | null> {
    if (entree.mode === 'EXTERNE') {
      if (entree.employeId !== undefined) {
        throw ApiException.validation([
          { field: 'employeId', rule: REFUS_POURVOI.EMPLOYE_INATTENDU },
        ]);
      }
      return null;
    }

    const employeId = entree.employeId;
    if (employeId === undefined) {
      throw ApiException.validation([{ field: 'employeId', rule: REFUS_POURVOI.EMPLOYE_REQUIS }]);
    }

    /*
     * Hors portée, comme l'annuaire (`HRP-041`, `HRP-110`) : un candidat
     * interne peut être rattaché ailleurs, et le périmètre du recruteur
     * aurait répondu 404 sur la personne qu'il vient de retenir. Ce qui rend
     * la levée acceptable est qu'il n'en sort **rien** — on vérifie une
     * existence et un statut, on ne lit aucun champ du dossier.
     */
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findFirst({
          where: { id: employeId, tenantId: requireTenantId() },
          select: { id: true, status: true },
        }),
    );
    if (dossier === null) throw ApiException.notFound('employe');

    // Un dossier parti ne prend pas un poste : ce serait recruter quelqu'un
    // qui n'est plus là, et le pré-remplissage proposerait de le muter.
    if (dossier.status === 'LEFT') {
      throw ApiException.conflict(REFUS_POURVOI.EMPLOYE_INDISPONIBLE, [
        {
          field: 'employeId',
          rule: REFUS_POURVOI.EMPLOYE_INDISPONIBLE,
          params: { statut: dossier.status },
        },
      ]);
    }

    return dossier.id;
  }

  /**
   * Ranger les candidatures internes du poste.
   *
   * `updateMany` conditionné au statut de départ (`HRP-062`, `HRP-082`) :
   * une candidature déjà retirée par son auteur ne se rouvre pas.
   */
  private async rangerLesCandidatures(
    tx: ClientTransactionPoste,
    demandeId: string,
    recruteId: string | null,
  ): Promise<void> {
    if (recruteId !== null) {
      await tx.internalApplication.updateMany({
        where: {
          jobRequestId: demandeId,
          employeeId: recruteId,
          status: { in: ['SOUMISE', 'EN_EXAMEN'] },
        },
        data: { status: 'RETENUE' },
      });
    }

    await tx.internalApplication.updateMany({
      where: {
        jobRequestId: demandeId,
        status: { in: ['SOUMISE', 'EN_EXAMEN'] },
        ...(recruteId === null ? {} : { employeeId: { not: recruteId } }),
      },
      data: { status: 'NON_RETENUE' },
    });
  }

  /**
   * L'entrée d'audit du rattachement.
   *
   * **Un verbe propre** (`recruter`) et non `modifier` : « qui a été recruté
   * sur ce poste, et quand ? » est la question d'un suivi de recrutement, et
   * la chercher parmi les modifications de demande reviendrait à ne pas
   * l'avoir consignée (`HRP-080`, `HRP-091`, `HRP-114`).
   */
  private async consignerLeRattachement(
    tx: ClientTransactionPoste,
    demandeId: string,
    employeId: string,
    acteurUserId: string | null,
    mode: ModePourvoi,
  ): Promise<void> {
    await this.audit.consigner(
      {
        action: AUDIT_ACTIONS.RECRUTER,
        resourceType: AUDIT_RESOURCES.DEMANDE_POSTE,
        resourceId: demandeId,
        actorUserId: acteurUserId,
        before: null,
        after: { employeId, mode },
      },
      tx,
    );
  }
}

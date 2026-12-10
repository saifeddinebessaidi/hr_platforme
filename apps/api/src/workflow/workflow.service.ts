import { Injectable } from '@nestjs/common';
import {
  PERMISSIONS,
  PERMISSION_POPULATION_PAR_DOMAINE,
  REFUS_WORKFLOW,
  SCOPES,
  creerWorkflowSchema,
  prochaineEtape,
  type ConditionEtape,
  type CreerWorkflowInput,
  type DomaineWorkflow,
  type EtapeWorkflow,
  type EtapeWorkflowFiche,
  type FaitsDemande,
  type Permission,
  type SourceValideur,
  type TypeValideurEtape,
  type WorkflowFiche,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { toDetails } from '../common/pipes/zod-validation.pipe';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { COMPTES_UTILISABLES, PopulationService, compteUtilisable } from './population.service';

/** Qui valide une étape, une fois résolue en comptes réels. */
export interface ResolutionEtape {
  source: SourceValideur;
  /** `null` pour une population : les RH, ou un rôle à plusieurs titulaires. */
  userId: string | null;
  /** Comptes à prévenir. Un seul pour une personne, toute la population sinon. */
  aPrevenir: readonly string[];
}

/**
 * Circuits de validation configurables (HRP-067, écran `CFG-WFL-001`).
 *
 * Cinq décisions portent ce service.
 *
 * **Enregistrer, c'est ajouter une version** (`CA-5`). Il n'existe donc aucune
 * méthode `modifier`, et un déclencheur refuse l'`UPDATE` en base : une
 * demande garde l'identifiant de la version qu'elle a commencée, encore
 * faut-il que cette version dise toujours la même chose. Même décision que
 * les règles d'acquisition (`HRP-056`).
 *
 * **La règle absolue prime sur la configuration** (`CA-6`, `RG-CON-04`). Elle
 * n'est pas une étape du circuit mais un **filtre posé sur chaque
 * résolution** : quel que soit ce que l'administrateur a dessiné, personne ne
 * valide sa propre demande. Quand l'étape résolue tombe sur le demandeur, on
 * **reporte au niveau supérieur** plutôt que de refuser — refuser bloquerait
 * une demande que l'employé ne peut pas débloquer.
 *
 * **L'absence de circuit est un circuit** : la cascade de `HRP-063`, et c'est
 * le défaut (`CA-1`). Aucune entreprise n'a à configurer quoi que ce soit
 * pour que les congés fonctionnent, et un circuit à une seule étape
 * « manager direct » se comporte à l'identique.
 *
 * **Les références sont vérifiées à l'écriture, pas en base.** `approver_ref`
 * vise deux tables — un rôle ou un compte —, et une clé étrangère ne saurait
 * pas l'exprimer. Le service les vérifie **par le client filtré**, ce qui
 * vérifie du même geste qu'elles appartiennent à l'entreprise (`HRP-056`,
 * même arbitrage que `target_id`).
 *
 * **Le circuit ne décide jamais du droit.** Une étape désigne qui *doit*
 * valider ; c'est la permission `conges.demande.valider` et sa portée qui
 * disent qui *peut*. Un circuit qui accorderait un droit serait un second
 * chemin d'autorisation, à côté de `HRP-017`.
 */
@Injectable()
export class WorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly populations: PopulationService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /** Toutes les versions d'un domaine, la plus récente en tête. */
  async lister(domaine: DomaineWorkflow): Promise<WorkflowFiche[]> {
    const lignes = await this.prisma.db.workflow.findMany({
      where: { domain: domaine },
      orderBy: { version: 'desc' },
      include: { steps: { orderBy: { position: 'asc' } } },
    });

    const enVigueur = lignes[0]?.id ?? null;
    return Promise.all(lignes.map((ligne) => this.ficheDe(ligne, ligne.id === enVigueur)));
  }

  /**
   * La version qui s'applique aux **nouvelles** demandes, ou `null`.
   *
   * « La plus haute version du domaine » et non « celle marquée active » : un
   * drapeau aurait permis deux versions actives, ou zéro, et il aurait fallu
   * un écran pour le corriger.
   */
  async enVigueur(
    domaine: DomaineWorkflow,
  ): Promise<{ id: string; etapes: EtapeWorkflow[] } | null> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.workflow.findFirst({
          where: { tenantId: requireTenantId(), domain: domaine },
          orderBy: { version: 'desc' },
          include: { steps: { orderBy: { position: 'asc' } } },
        }),
    );
    if (!ligne) return null;

    return { id: ligne.id, etapes: ligne.steps.map(etapeDe) };
  }

  /** Les étapes d'une version donnée, pour une demande déjà en cours. */
  async etapesDe(workflowId: string): Promise<EtapeWorkflow[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.workflowStep.findMany({
          where: { workflowId },
          orderBy: { position: 'asc' },
        }),
    );
    return lignes.map(etapeDe);
  }

  // -------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------

  /**
   * Enregistre une **nouvelle version** (`CA-5`, `CA-7`).
   *
   * Le numéro est calculé dans la transaction qui écrit, et la clé unique
   * `(entreprise, domaine, version)` tranche : deux enregistrements
   * simultanés ne produisent pas deux circuits portant le même numéro. Lire
   * le maximum puis écrire sans cette clé aurait laissé passer la
   * concurrence.
   */
  async enregistrer(saisie: unknown, acteurId: string | null): Promise<WorkflowFiche> {
    const input = this.valider(saisie);
    await this.verifierLesReferences(input);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const derniere = await tx.workflow.findFirst({
        where: { tenantId: requireTenantId(), domain: input.domaine },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const version = (derniere?.version ?? 0) + 1;

      const workflow = await tx.workflow.create({
        data: {
          tenantId: requireTenantId(),
          domain: input.domaine,
          version,
          createdByUserId: acteurId,
          steps: {
            create: input.etapes.map((etape, index) => ({
              tenantId: requireTenantId(),
              position: index + 1,
              approverType: etape.typeValideur,
              approverRef: etape.valideurRef ?? null,
              condition: (etape.condition ?? null) as never,
              slaDays: etape.echeanceJours ?? null,
            })),
          },
        },
        include: { steps: { orderBy: { position: 'asc' } } },
      });

      /*
       * L'audit porte la **version** (spécification) : « qui a changé le
       * circuit, et lequel ? » se pose le jour où une demande suit un chemin
       * que personne n'attendait, et la réponse doit nommer une version.
       */
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.WORKFLOW,
          resourceId: workflow.id,
          actorUserId: acteurId,
          before: null,
          after: {
            domaine: input.domaine,
            version,
            etapes: input.etapes.length,
          },
        },
        tx,
      );

      return workflow;
    });

    return this.ficheDe(cree, true);
  }

  // -------------------------------------------------------------------------
  // CA-1, CA-6 — la résolution d'une étape
  // -------------------------------------------------------------------------

  /**
   * Qui valide cette étape, pour ce dossier.
   *
   * **Le report au niveau supérieur est la règle, pas l'exception** (`CA-6`).
   * Chaque candidat traverse le même tamis — « est-ce le demandeur ? » — et,
   * s'il ne passe pas, on monte : le manager cède au N+2, le N+2 aux RH, un
   * rôle ou une personne aux RH. Refuser aurait bloqué une demande que
   * l'employé ne peut pas débloquer ; désigner quand même aurait fait
   * exactement ce que `RG-CON-04` interdit.
   *
   * **Hors portée d'autorisation**, comme la cascade de `HRP-063` : le
   * serveur désigne, et la désignation ne doit pas dépendre de ce que le
   * demandeur a le droit de lire.
   */
  async resoudreEtape(
    etape: EtapeWorkflow,
    employeId: string,
    domaine: DomaineWorkflow,
    ecartes: readonly string[] = [],
    /*
     * `HRP-122` — la population de recours, quand le domaine en a plusieurs.
     *
     * Les primes passent deux portes qui ne s'ouvrent pas avec le même droit
     * (`EXI-PRI-04`) : une approbation Finance reportée sur « ceux qui
     * valident les primes » serait revenue aux RH. Le défaut reste celui du
     * domaine, si bien que congés et postes ne changent pas d'une ligne.
     */
    permissionRecours: Permission = PERMISSION_POPULATION_PAR_DOMAINE[domaine],
  ): Promise<ResolutionEtape> {
    return runWithoutAuthzScope(async () => {
      const dossier = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: {
          userId: true,
          manager: {
            select: {
              userId: true,
              user: { select: { status: true } },
              manager: { select: { userId: true, user: { select: { status: true } } } },
            },
          },
        },
      });

      /*
       * Les comptes que le tamis écarte.
       *
       * Le dossier concerné en fait toujours partie — c'est `RG-CON-04`, la
       * règle absolue. `HRP-106` y ajoute le **déposant**, qui n'est pas
       * toujours le sujet : une demande de poste peut être déposée par un
       * chargé RH pour un manager recruteur, et `CA-5` écarte les deux. Une
       * liste plutôt qu'un identifiant, donc, et le filtre reste posé sur
       * **chaque** candidat plutôt que sur une branche.
       */
      const soi = dossier?.userId ?? null;
      const exclus = new Set<string>([...ecartes, ...(soi === null ? [] : [soi])]);
      const utilisable = (
        candidat: { userId: string | null; user: { status: string } | null } | null | undefined,
      ): string | null => {
        if (!candidat?.userId) return null;
        if (!compteUtilisable(candidat.user?.status)) return null;
        // La règle absolue, posée sur **chaque** candidat (`RG-CON-04`).
        return exclus.has(candidat.userId) ? null : candidat.userId;
      };

      const candidat = await this.candidatPourLeType(etape, dossier, utilisable, exclus);
      if (candidat) return candidat;

      /*
       * Le niveau supérieur, quand rien n'a pu être désigné : les RH, qui
       * sont une **population** et non une personne (`HRP-063`). Le
       * demandeur en sort lui aussi — un responsable RH ne valide pas son
       * propre congé, même seul de son espèce.
       */
      const recours = (await this.populations.detenteursEntreprise(permissionRecours)).filter(
        (userId) => !exclus.has(userId),
      );
      return { source: 'RH', userId: null, aPrevenir: recours };
    });
  }

  /** Le candidat propre au type de l'étape, ou `null` s'il faut monter. */
  private async candidatPourLeType(
    etape: EtapeWorkflow,
    dossier: {
      manager: {
        userId: string | null;
        user: { status: string } | null;
        manager: { userId: string | null; user: { status: string } | null } | null;
      } | null;
    } | null,
    utilisable: (
      candidat: { userId: string | null; user: { status: string } | null } | null | undefined,
    ) => string | null,
    exclus: ReadonlySet<string>,
  ): Promise<ResolutionEtape | null> {
    const nomme = (userId: string | null, source: SourceValideur): ResolutionEtape | null =>
      userId === null ? null : { source, userId, aPrevenir: [userId] };

    switch (etape.typeValideur) {
      case 'MANAGER':
        // Le manager direct cède au N+2 avant de céder aux RH : c'est le
        // « niveau supérieur » que `CA-6` demande, pris au mot.
        return (
          nomme(utilisable(dossier?.manager), 'MANAGER') ??
          nomme(utilisable(dossier?.manager?.manager), 'MANAGER')
        );

      case 'MANAGER_N2':
        return nomme(utilisable(dossier?.manager?.manager), 'MANAGER');

      case 'PERSONNE':
        return nomme(await this.comptePersonne(etape.valideurRef, exclus), 'ETAPE');

      case 'ROLE': {
        const titulaires = await this.titulairesDuRole(etape.valideurRef, exclus);
        // Un rôle est une **population** : personne n'en est nommément
        // chargé, et en désigner un au hasard dédouanerait les autres
        // (`HRP-055`, `HRP-063`, même arbitrage).
        return titulaires.length === 0
          ? null
          : { source: 'ETAPE', userId: null, aPrevenir: titulaires };
      }

      case 'RH':
        return null;
    }
  }

  /** Le compte nommé par l'étape, s'il est utilisable et n'est pas le demandeur. */
  private async comptePersonne(
    ref: string | null,
    exclus: ReadonlySet<string>,
  ): Promise<string | null> {
    if (!ref || exclus.has(ref)) return null;

    const compte = await this.prisma.db.user.findFirst({
      where: { id: ref, tenantId: requireTenantId(), status: { in: [...COMPTES_UTILISABLES] } },
      select: { id: true },
    });
    return compte?.id ?? null;
  }

  /**
   * Les comptes qui détiennent le rôle désigné.
   *
   * Par **attribution**, à toute portée : une étape qui nomme « Approbateur
   * Finance » vise ceux qui le sont, quel que soit le périmètre de leur
   * attribution. Restreindre à la portée entreprise aurait écarté un
   * approbateur attribué sur un site — ce qui est un cas ordinaire.
   */
  private async titulairesDuRole(
    ref: string | null,
    exclus: ReadonlySet<string>,
  ): Promise<string[]> {
    if (!ref) return [];

    const lignes = await this.prisma.db.roleAssignment.findMany({
      where: {
        tenantId: requireTenantId(),
        roleId: ref,
        user: { status: { in: [...COMPTES_UTILISABLES] } },
      },
      select: { userId: true },
    });
    return [...new Set(lignes.map((ligne) => ligne.userId))].filter(
      (userId) => !exclus.has(userId),
    );
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Les références désignent-elles des lignes de **cette** entreprise ?
   *
   * Par le client filtré : une ligne d'une autre entreprise n'existe pas
   * (`HRP-011`), et la vérifier ainsi évite d'écrire un `tenant_id` à la
   * main — ce que la convention interdit.
   */
  private async verifierLesReferences(input: CreerWorkflowInput): Promise<void> {
    for (const [index, etape] of input.etapes.entries()) {
      const ref = etape.valideurRef;
      if (!ref) continue;

      const existe =
        etape.typeValideur === 'ROLE'
          ? await this.prisma.db.role.findFirst({ where: { id: ref }, select: { id: true } })
          : await this.prisma.db.user.findFirst({ where: { id: ref }, select: { id: true } });

      if (!existe) {
        throw ApiException.validation([
          {
            field: `etapes.${String(index)}.valideurRef`,
            rule: REFUS_WORKFLOW.REFERENCE_INCONNUE,
          },
        ]);
      }
    }
  }

  private async ficheDe(
    ligne: {
      id: string;
      domain: string;
      version: number;
      createdAt: Date;
      steps: readonly {
        id: string;
        position: number;
        approverType: string;
        approverRef: string | null;
        condition: unknown;
        slaDays: number | null;
      }[];
    },
    enVigueur: boolean,
  ): Promise<WorkflowFiche> {
    const etapes: EtapeWorkflowFiche[] = [];
    for (const etape of ligne.steps) {
      etapes.push({
        ...etapeDe(etape),
        id: etape.id,
        valideurLibelle: await this.libelleDe(
          etape.approverType as TypeValideurEtape,
          etape.approverRef,
        ),
      });
    }

    return {
      id: ligne.id,
      domaine: ligne.domain as DomaineWorkflow,
      version: ligne.version,
      enVigueur,
      creeLe: ligne.createdAt.toISOString(),
      etapes,
    };
  }

  /**
   * Le nom à afficher derrière une référence.
   *
   * Rendu par le serveur plutôt que résolu par l'écran : celui-ci devrait
   * sinon charger la liste des rôles **et** celle des comptes pour afficher
   * trois lignes, et un libellé manquant se lirait comme une panne.
   */
  private async libelleDe(type: TypeValideurEtape, ref: string | null): Promise<string | null> {
    if (!ref) return null;

    if (type === 'ROLE') {
      const role = await this.prisma.db.role.findFirst({
        where: { id: ref },
        select: { label: true },
      });
      return role?.label ?? null;
    }

    return runWithoutAuthzScope(async () => {
      const dossier = await this.prisma.db.employee.findFirst({
        where: { userId: ref },
        select: { firstName: true, lastName: true },
      });
      if (dossier) return `${dossier.firstName} ${dossier.lastName}`;

      const compte = await this.prisma.db.user.findFirst({
        where: { id: ref },
        select: { email: true },
      });
      return compte?.email ?? null;
    });
  }

  private valider(saisie: unknown): CreerWorkflowInput {
    const resultat = creerWorkflowSchema.safeParse(saisie);
    if (!resultat.success) throw ApiException.validation(toDetails(resultat.error));
    return resultat.data;
  }
}

/**
 * La première étape applicable d'un circuit, pour ces faits.
 *
 * Enveloppe de la fonction pure, exportée pour que la création d'une demande
 * et la décision posent **la même** question — deux appels directs auraient
 * fini par passer des faits différents.
 */
export function premiereEtape(
  etapes: readonly EtapeWorkflow[],
  faits: FaitsDemande,
): EtapeWorkflow | null {
  return prochaineEtape(etapes, faits, null);
}

/** La portée entreprise, rappelée ici pour les lecteurs du module. */
export const PORTEE_ENTREPRISE = SCOPES.ENTREPRISE;

/** La permission qui ouvre l'écran en lecture. */
export const WORKFLOW_CONSULTER = PERMISSIONS.ADMINISTRATION_WORKFLOW_CONSULTER;

function etapeDe(ligne: {
  position: number;
  approverType: string;
  approverRef: string | null;
  condition: unknown;
  slaDays: number | null;
}): EtapeWorkflow {
  return {
    position: ligne.position,
    typeValideur: ligne.approverType as TypeValideurEtape,
    valideurRef: ligne.approverRef,
    condition: (ligne.condition ?? null) as ConditionEtape | null,
    echeanceJours: ligne.slaDays,
  };
}

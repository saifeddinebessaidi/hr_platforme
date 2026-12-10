import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  REFUS_RELANCE,
  suiviParDepartement,
  suiviParEvaluateur,
  synthetiser,
  type CampagneSuivie,
  type GroupeSuivi,
  type LigneSuivi,
  type RelanceEnvoyee,
  type RelancerCampagneInput,
  type SuiviCampagne,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { STATUT_CAMPAGNE, STATUT_EVALUATION } from './statuts';

/**
 * Suivi d'une campagne et relance manuelle (HRP-092, `PERF-OVR-001`,
 * `EXI-PER-08`).
 *
 * Six décisions portent ce service.
 *
 * **L'agrégat est ancré sur le dossier évalué, jamais sur l'évaluation.**
 * C'est ce qui fait tenir `CA-5` sans qu'une seule ligne la vérifie :
 * `Employee` est dans `SCOPED_MODELS` (`HRP-036`) et `Evaluation` en est
 * délibérément absent (`HRP-081`, `HRP-089`) — la portée se pose donc toute
 * seule, par l'extension Prisma, et **aucun contrôleur ne filtre**
 * (`HRP-017`). Un `groupBy` sur `Evaluation` aurait été plus direct et
 * n'aurait rien filtré du tout ; le corriger à la main aurait demandé un
 * `IN` de mille identifiants, exactement ce que `HRP-036` refuse.
 *
 * **Le périmètre porte sur la population évaluée, pas sur les évaluateurs.**
 * Le manager d'un employé de mon périmètre peut être rattaché ailleurs : il
 * apparaît alors dans le tableau, parce que la ligne doit pouvoir être
 * attribuée à quelqu'un. Le masquer aurait rendu une colonne de retards
 * illisible — « en retard, mais chez qui ? ».
 *
 * **Les chiffres sont calculés en fonction pure** (`suivi.ts`), et non par
 * un `AVG` SQL : une moyenne est l'endroit où le flottant s'invite
 * (`HRP-057`, `HRP-083`), et le délai moyen vit en centièmes de jour
 * entiers. Écart assumé avec la spécification du ticket, qui disait
 * « agrégations côté base ».
 *
 * **Le périmètre de la relance est celui de l'écran.** L'évaluateur visé est
 * cherché **dans les groupes du suivi**, jamais par une lecture de son
 * dossier sous la portée : la seconde aurait répondu 404 devant une ligne
 * affichée, celle d'un manager rattaché ailleurs.
 *
 * **L'idempotence vient de la base** (`CA-4`, `HRP-046`, `HRP-066`) : la clé
 * unique `(entreprise, campagne, évaluateur, jour)`, et on **réserve
 * d'abord, on envoie ensuite** — l'ordre inverse laisserait deux clics
 * simultanés passer entre les mailles.
 *
 * **La notification part hors transaction** (`HRP-060`) : une panne du
 * service de courrier ne doit pas défaire la réservation, sans quoi la
 * relance repartirait à chaque tentative.
 */
@Injectable()
export class SuiviCampagneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  /** `CA-1`, `CA-2`, `CA-5`, `CA-6` — les trois zones, en un appel. */
  async suivi(campagneId: string, aujourdhui = jourCourant()): Promise<SuiviCampagne> {
    const campagne = await this.exiger(campagneId);
    const lignes = await this.lignes(campagneId);

    return {
      campagne,
      // `CA-4` — l'écran grise le bouton plutôt que de le laisser cliquer
      // vers un refus. Il voyage **avec** le suivi : un second appel aurait
      // permis d'afficher le tableau sans savoir qui a déjà été relancé.
      relancesDuJour: await this.relancesDuJour(campagneId, aujourdhui),
      synthese: synthetiser(lignes, campagne, aujourdhui),
      parEvaluateur: suiviParEvaluateur(lignes, campagne.lanceeLe, campagne.clotureLe, aujourdhui),
      parDepartement: suiviParDepartement(
        lignes,
        campagne.lanceeLe,
        campagne.clotureLe,
        aujourdhui,
      ),
    };
  }

  /** `CA-3`, `CA-4` — relancer un évaluateur, une fois par jour. */
  async relancer(
    campagneId: string,
    saisie: RelancerCampagneInput,
    aujourdhui = jourCourant(),
  ): Promise<RelanceEnvoyee> {
    const suivi = await this.suivi(campagneId, aujourdhui);

    // `CA-6`, à l'envers : une campagne close n'attend plus rien de
    // personne, et un brouillon n'a encore rien distribué.
    if (suivi.campagne.statut !== 'LANCEE') {
      throw ApiException.conflict(`campaign ${campagneId} is not running`, [
        { field: 'campagneId', rule: REFUS_RELANCE.CAMPAGNE_FERMEE },
      ]);
    }

    const groupe = suivi.parEvaluateur.find((ligne) => ligne.id === saisie.evaluateurId);
    // Hors du tableau, l'évaluateur n'existe pas pour cet appelant : **404**,
    // jamais 403 — un 403 confirmerait qu'il évalue quelqu'un (`HRP-011`,
    // `HRP-081`, même partage).
    if (!groupe) throw ApiException.notFound('campaign evaluator');

    if (groupe.aRendre === 0) {
      throw ApiException.conflict(`evaluator ${saisie.evaluateurId} has nothing left to submit`, [
        { field: 'evaluateurId', rule: REFUS_RELANCE.SANS_OBJET },
      ]);
    }

    const destinataire = await this.compteDe(saisie.evaluateurId);
    if (destinataire === null) {
      throw ApiException.conflict(`evaluator ${saisie.evaluateurId} has no account`, [
        { field: 'evaluateurId', rule: REFUS_RELANCE.SANS_DESTINATAIRE },
      ]);
    }

    // L'acteur vient du contexte et non d'un paramètre : c'est la même
    // source que celle du journal, et deux origines auraient fini par
    // nommer deux personnes différentes pour un seul geste.
    await this.reserver(
      suivi.campagne,
      groupe,
      contexteAuditCourant().actorUserId ?? null,
      aujourdhui,
    );

    // Hors transaction (`HRP-060`) : une panne du courrier ne doit pas
    // défaire la réservation, faute de quoi la relance repartirait demain
    // comme si rien n'avait été envoyé.
    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_RELANCE,
      destinataires: [destinataire],
      resourceId: campagneId,
      variables: { campagne: suivi.campagne.nom, nombre: String(groupe.aRendre) },
    });

    return {
      evaluateurId: saisie.evaluateurId,
      nom: groupe.nom ?? '',
      aRendre: groupe.aRendre,
      enRetard: groupe.enRetard,
      envoyeeLe: aujourdhui,
    };
  }

  /** Les relances déjà envoyées aujourd'hui, pour griser le bouton (`CA-4`). */
  private async relancesDuJour(campaignId: string, aujourdhui: string): Promise<string[]> {
    const lignes = await this.prisma.db.evaluationReminder.findMany({
      where: { campaignId, remindedOn: versDate(aujourdhui) },
      select: { evaluatorId: true },
    });
    return lignes.map((ligne) => ligne.evaluatorId);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * La réservation, **puis** l'audit, dans la même transaction (`HRP-026`).
   *
   * Le doublon est tranché **en base** et non par une lecture préalable :
   * deux clics simultanés liraient tous deux « pas encore relancé ».
   */
  private async reserver(
    campagne: CampagneSuivie,
    groupe: GroupeSuivi,
    acteurUserId: string | null,
    aujourdhui: string,
  ): Promise<void> {
    const deja = await this.prisma.db.evaluationReminder.findFirst({
      where: {
        campaignId: campagne.id,
        evaluatorId: groupe.id ?? '',
        remindedOn: versDate(aujourdhui),
      },
      select: { id: true },
    });
    if (deja) throw this.dejaRelance(aujourdhui);

    try {
      await this.prisma.db.$transaction(async (tx) => {
        await tx.evaluationReminder.create({
          data: {
            tenantId: requireTenantId(),
            campaignId: campagne.id,
            evaluatorId: groupe.id ?? '',
            remindedOn: versDate(aujourdhui),
            sentByUserId: acteurUserId,
            pending: groupe.aRendre,
            overdue: groupe.enRetard,
          },
        });

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.CAMPAGNE_EVALUATION,
            resourceId: campagne.id,
            action: AUDIT_ACTIONS.RELANCER,
            // `before` nul : rien n'a été remplacé (`HRP-080`, `HRP-083`).
            before: null,
            after: {
              evaluateurId: groupe.id,
              nom: groupe.nom,
              aRendre: groupe.aRendre,
              enRetard: groupe.enRetard,
              jour: aujourdhui,
            } as unknown as Valeurs,
          },
          tx as never,
        );
      });
    } catch (erreur) {
      // La course perdue se lit sur la clé unique, pas sur une relecture.
      if (estDoublon(erreur)) throw this.dejaRelance(aujourdhui);
      throw erreur;
    }
  }

  private dejaRelance(aujourdhui: string): ApiException {
    return ApiException.conflict(`evaluator already reminded on ${aujourdhui}`, [
      { field: 'evaluateurId', rule: REFUS_RELANCE.DEJA_RELANCE },
    ]);
  }

  /**
   * La campagne, **hors portée** : elle vise l'entreprise entière, et la
   * lire sous le périmètre d'un responsable de site aurait fait disparaître
   * l'écran plutôt que de le restreindre (`HRP-078`, même arbitrage). Seul
   * son contenu est porté.
   */
  private async exiger(id: string): Promise<CampagneSuivie> {
    const ligne = await this.prisma.db.evaluationCampaign.findFirst({
      where: { id },
      select: { id: true, name: true, status: true, launchedAt: true, closesOn: true },
    });
    if (!ligne) throw ApiException.notFound('evaluation campaign');

    return {
      id: ligne.id,
      nom: ligne.name,
      statut: STATUT_CAMPAGNE[ligne.status] ?? 'BROUILLON',
      lanceeLe: ligne.launchedAt ? jour(ligne.launchedAt) : null,
      clotureLe: jour(ligne.closesOn),
    };
  }

  /**
   * Les évaluations de la campagne, **par les dossiers qu'elles portent**.
   *
   * Le `findMany` est posé sur `Employee` précisément pour que la portée s'y
   * applique (`CA-5`) ; les évaluations suivent en relation. La projection
   * est volontairement pauvre — ni note, ni score, ni commentaire : le suivi
   * compte et date (`HRP-072`, même technique).
   */
  private async lignes(campaignId: string): Promise<LigneSuivi[]> {
    const dossiers = await this.prisma.db.employee.findMany({
      where: { evaluationsSubies: { some: { campaignId } } },
      select: {
        departmentId: true,
        department: { select: { name: true } },
        evaluationsSubies: {
          where: { campaignId },
          select: {
            status: true,
            submittedAt: true,
            evaluatorId: true,
            evaluator: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    return dossiers.flatMap((dossier) =>
      dossier.evaluationsSubies.map((evaluation) => ({
        statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE',
        evaluateurId: evaluation.evaluatorId,
        evaluateurNom: evaluation.evaluator
          ? `${evaluation.evaluator.firstName} ${evaluation.evaluator.lastName}`
          : null,
        departementId: dossier.departmentId,
        departement: dossier.department?.name ?? null,
        soumiseLe: evaluation.submittedAt ? jour(evaluation.submittedAt) : null,
      })),
    );
  }

  /**
   * Le compte de l'évaluateur. Lu **hors portée** : il peut être rattaché
   * ailleurs que le périmètre de l'appelant, et c'est précisément le cas que
   * la relance doit couvrir.
   */
  private async compteDe(employeId: string): Promise<string | null> {
    // `await` **à l'intérieur** : une promesse Prisma ne s'exécute qu'à sa
    // résolution, et la rendre sans l'attendre repasserait par la portée
    // qu'on croyait avoir quittée.
    const ligne = await runWithoutAuthzScope(async () => {
      const trouve = await this.prisma.db.employee.findFirst({
        where: { id: employeId },
        select: { userId: true },
      });
      return trouve;
    });
    return ligne?.userId ?? null;
  }
}

// ---------------------------------------------------------------------------
// Outillage
// ---------------------------------------------------------------------------

function estDoublon(erreur: unknown): boolean {
  return (erreur as { code?: string } | undefined)?.code === 'P2002';
}

function versDate(jourCivil: string): Date {
  return new Date(`${jourCivil}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}

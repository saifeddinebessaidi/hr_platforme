import {
  POLITIQUE_MOBILITE_PAR_DEFAUT,
  REFUS_POLITIQUE_MOBILITE,
  type EnregistrerPolitiqueMobiliteInput,
  type PolitiqueMobiliteFiche,
  type PolitiqueMobiliteInterne,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import type { EmployeeStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Politique « interne d'abord » (HRP-113, `EXI-POS-08`, `RG-POS-02`).
 *
 * Cinq décisions portent ce service.
 *
 * **Enregistrer, c'est versionner** (`HRP-056`, `HRP-067`, même règle) : il
 * n'existe ni `modifier` ni `supprimer`, la base refuse l'`UPDATE`, et la
 * version en vigueur est **la plus haute** — pas « celle marquée active »,
 * un drapeau ayant permis d'en avoir deux, ou zéro.
 *
 * **`CA-5` n'a presque pas de code à lui** : un poste pointe la version qui
 * courait à son ouverture (`mobilityPolicyId`, posé par `PostesService`), et
 * cette ligne ne bouge plus. Changer la politique en septembre ne réécrit
 * donc pas les règles d'un recrutement lancé en mars — et un candidat qui a
 * postulé hier ne devient pas inéligible demain.
 *
 * **L'absence de politique est une politique** (`HRP-067`, `HRP-110`,
 * `HRP-112`) : sans ligne, le défaut du produit s'applique et **n'exclut
 * personne** ; `parDefaut` dit laquelle des deux situations on regarde.
 *
 * **L'activation du critère de performance se confirme, au serveur** (`CA-4`,
 * `HRP-087`, `HRP-098`, `HRP-099`) : une case cochée dans un formulaire
 * disparaît au premier appel direct à l'API. Et **seulement à
 * l'activation** : refermer le critère ne met personne en danger, et une
 * confirmation demandée des deux côtés est une case qu'on coche sans lire.
 *
 * **Deux entrées d'audit quand le critère s'active**, comme la spécification
 * le demande : la modification de politique, et l'activation elle-même sous
 * un verbe propre — « qui a décidé de lier la mobilité à la note, et
 * quand ? » ne doit pas se chercher parmi les réglages de fenêtre
 * (`HRP-080`, `HRP-091`, même arbitrage sur la distinction d'un verbe).
 */
@Injectable()
export class MobiliteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** La politique en vigueur : la version la plus haute, ou le défaut. */
  async enVigueur(): Promise<PolitiqueMobiliteFiche> {
    const ligne = await this.prisma.db.internalMobilityPolicy.findFirst({
      orderBy: { version: 'desc' },
    });
    if (ligne === null) {
      return {
        politique: POLITIQUE_MOBILITE_PAR_DEFAUT,
        parDefaut: true,
        version: null,
        majLe: null,
      };
    }

    return {
      politique: politiqueDe(ligne),
      parDefaut: false,
      version: ligne.version,
      majLe: ligne.createdAt.toISOString(),
    };
  }

  /**
   * La politique **d'un poste** : celle qui courait à son ouverture (`CA-5`).
   *
   * Un poste encore fermé n'en a pas figé : c'est celle d'aujourd'hui qui
   * s'appliquera, et la montrer d'avance est honnête — c'est elle qu'on
   * figera.
   */
  async pourUnPoste(politiqueId: string | null): Promise<PolitiqueMobiliteInterne> {
    if (politiqueId === null) return (await this.enVigueur()).politique;

    const ligne = await this.prisma.db.internalMobilityPolicy.findFirst({
      where: { id: politiqueId },
    });
    // Une version citée ne s'efface pas (`Restrict`) : si elle manque, c'est
    // une autre entreprise, et le défaut vaut mieux qu'une exception ici.
    return ligne === null ? POLITIQUE_MOBILITE_PAR_DEFAUT : politiqueDe(ligne);
  }

  /**
   * Les politiques de plusieurs postes, en **une** lecture.
   *
   * La liste des postes ouverts en cite autant qu'elle a d'ouvertures
   * distinctes, et une lecture par ligne aurait été le N+1 écrit en boucle
   * (`HRP-110`, même refus). Les postes encore fermés — `politiqueId` nul —
   * relèvent de la version en vigueur, lue une fois.
   */
  async politiquesDesPostes(
    politiqueIds: readonly (string | null)[],
  ): Promise<(politiqueId: string | null) => PolitiqueMobiliteInterne> {
    const enVigueur = (await this.enVigueur()).politique;
    const ids = [...new Set(politiqueIds.filter((id): id is string => id !== null))];
    if (ids.length === 0) return () => enVigueur;

    const lignes = await this.prisma.db.internalMobilityPolicy.findMany({
      where: { id: { in: ids } },
    });
    const parId = new Map(lignes.map((ligne) => [ligne.id, politiqueDe(ligne)]));

    return (politiqueId) =>
      politiqueId === null ? enVigueur : (parId.get(politiqueId) ?? POLITIQUE_MOBILITE_PAR_DEFAUT);
  }

  /** L'identifiant de la version en vigueur, pour la figer à l'ouverture. */
  async versionEnVigueurId(): Promise<string | null> {
    const ligne = await this.prisma.db.internalMobilityPolicy.findFirst({
      orderBy: { version: 'desc' },
      select: { id: true },
    });
    return ligne?.id ?? null;
  }

  /** Vote une nouvelle version (`CA-4`, `CA-5`). */
  async enregistrer(
    corps: EnregistrerPolitiqueMobiliteInput,
    acteurUserId: string | null,
  ): Promise<PolitiqueMobiliteFiche> {
    const avant = await this.enVigueur();
    const demandee = corps.politique;

    const activation = demandee.scoreMinimalActif && !avant.politique.scoreMinimalActif;
    if (activation && corps.confirmationScoreMinimal !== true) {
      /*
       * **422 et non 409** (`HRP-099`, même geste) : il manque une pièce à la
       * requête, et c'est le formulaire qu'il faut compléter — un 409 aurait
       * fait chercher ce qui, dans l'état de l'entreprise, s'y oppose.
       */
      throw ApiException.validation([
        {
          field: 'confirmationScoreMinimal',
          rule: REFUS_POLITIQUE_MOBILITE.CONFIRMATION_SCORE_REQUISE,
        },
      ]);
    }

    const tenantId = requireTenantId();

    await this.prisma.db.$transaction(async (tx) => {
      /*
       * Le rang se calcule **dans la transaction qui écrit**, et l'index
       * unique `(entreprise, version)` tranche la concurrence (`HRP-067`,
       * `HRP-109`) : deux enregistrements simultanés ne peuvent pas produire
       * deux versions 3.
       */
      const derniere = await tx.internalMobilityPolicy.findFirst({
        orderBy: { version: 'desc' },
        select: { version: true },
      });

      await tx.internalMobilityPolicy.create({
        data: {
          tenantId,
          version: (derniere?.version ?? 0) + 1,
          internalWindowDays: demandee.fenetreInterneJours,
          parallelPostingAllowed: demandee.parallelismeAutorise,
          minCompanyMonths: demandee.ancienneteMinEntrepriseMois,
          minRoleMonths: demandee.ancienneteMinPosteMois,
          eligibleStatuses: demandee.statutsEligibles as EmployeeStatus[],
          minScoreEnabled: demandee.scoreMinimalActif,
          minScoreTenths: demandee.scoreMinimalDixiemes,
          managerNoticeDays: demandee.delaiInformationManagerJours,
          createdByUserId: acteurUserId,
        },
      });

      // Dans la transaction (`HRP-026`) : une écriture annulée ne doit pas
      // laisser la trace d'une politique qui n'a jamais couru.
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.MODIFIER,
          resourceType: AUDIT_RESOURCES.POLITIQUE_MOBILITE,
          resourceId: tenantId,
          actorUserId: acteurUserId,
          before: { ...pourAudit(avant.politique), parDefaut: avant.parDefaut },
          after: pourAudit(demandee),
        },
        tx,
      );

      if (activation) {
        await this.audit.consigner(
          {
            action: AUDIT_ACTIONS.ACTIVER,
            resourceType: AUDIT_RESOURCES.POLITIQUE_MOBILITE,
            resourceId: tenantId,
            actorUserId: acteurUserId,
            before: null,
            after: {
              critere: 'SCORE_MINIMAL',
              seuilDixiemes: demandee.scoreMinimalDixiemes,
            },
          },
          tx,
        );
      }
    });

    return this.enVigueur();
  }
}

/**
 * La politique telle qu'elle entre au journal : les statuts y passent en
 * tableau **mutable**, le contrat d'audit n'acceptant pas de `readonly`.
 */
function pourAudit(politique: PolitiqueMobiliteInterne): Valeurs {
  return { ...politique, statutsEligibles: [...politique.statutsEligibles] };
}

/** Une ligne de base vers le contrat partagé. Une seule traduction. */
function politiqueDe(ligne: {
  internalWindowDays: number | null;
  parallelPostingAllowed: boolean;
  minCompanyMonths: number;
  minRoleMonths: number;
  eligibleStatuses: readonly string[];
  minScoreEnabled: boolean;
  minScoreTenths: number | null;
  managerNoticeDays: number;
}): PolitiqueMobiliteInterne {
  return {
    fenetreInterneJours: ligne.internalWindowDays,
    parallelismeAutorise: ligne.parallelPostingAllowed,
    ancienneteMinEntrepriseMois: ligne.minCompanyMonths,
    ancienneteMinPosteMois: ligne.minRoleMonths,
    statutsEligibles: ligne.eligibleStatuses as PolitiqueMobiliteInterne['statutsEligibles'],
    scoreMinimalActif: ligne.minScoreEnabled,
    scoreMinimalDixiemes: ligne.minScoreTenths,
    delaiInformationManagerJours: ligne.managerNoticeDays,
  };
}

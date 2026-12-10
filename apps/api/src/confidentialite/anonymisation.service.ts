import { Injectable } from '@nestjs/common';
import {
  CHAMPS_ANONYMISES,
  REFUS_DEJA_ANONYMISE,
  REFUS_DOSSIER_NON_PARTI,
  anonymiserCompte,
  anonymiserDossier,
  confirmationValide,
  refusAnonymisation,
  type ApercuAnonymisation,
  type RefusAnonymisation,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import type { ClientTransactionDossier } from '../employes/evenements';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Anonymisation d'un dossier parti (`HRP-099`, `CA-3`, `CA-4`, `CA-7`).
 *
 * Cinq décisions portent ce service.
 *
 * **Un seul chemin d'écriture**, `anonymiserDans`, emprunté par le geste des
 * RH comme par la tâche de rétention (`HRP-062`, `HRP-086`, même engagement).
 * Deux méthodes auraient fini par ne pas remplacer les mêmes champs ni
 * auditer pareil — et c'est la seconde, celle qu'on lit moins, qui aurait
 * oublié le compte applicatif.
 *
 * **Le refus vient de la fonction pure**, posée trois fois en tout : schéma,
 * service, et `CHECK` en base (`HRP-035`, `HRP-063`, même discipline).
 * `CA-7` n'est donc pas une précaution de contrôleur.
 *
 * **Les libellés de l'historique professionnel sont réécrits.**
 * `employee_history` recopie un **nom** quand le manager change (`HRP-043`) :
 * anonymiser le dossier sans y toucher aurait laissé la personne nommée sur
 * le parcours de tous ceux qu'elle a managés, c'est-à-dire aurait annoncé une
 * anonymisation sans la faire. La table reste en ajout seul ; seule la porte
 * `hrp.history_purge`, que `HRP-043` avait nommément réservée à ce ticket,
 * ouvre les deux colonnes de libellé, et rien d'autre de la ligne.
 *
 * **Le rapprochement se fait par référence, puis par texte.** La colonne
 * `value_after_ref` porte l'identifiant du manager qui *arrive* ; le nom de
 * celui qui *part* n'est écrit que dans `value_before`, qui n'a pas de
 * référence. Le second passage compare donc le texte, dans la seule
 * entreprise concernée et sur les seuls changements de manager. Écart assumé
 * et borné : deux homonymes exacts dans la même entreprise verraient le
 * libellé de l'autre neutralisé aussi — conservateur dans le bon sens, il
 * cache au lieu de révéler.
 *
 * **Rien n'est supprimé.** Congés, évaluations, historique et journal restent,
 * avec leurs clés : c'est tout `CA-3`, et c'est ce qui distingue
 * l'anonymisation de la purge.
 */

/** Le changement de manager : le seul type d'historique qui porte un nom. */
const CHANGEMENT_MANAGER = 'MANAGER';

interface DossierLu {
  id: string;
  employeeNumber: string;
  firstName: string;
  lastName: string;
  status: string;
  anonymizedAt: Date | null;
  userId: string | null;
}

@Injectable()
export class AnonymisationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Aperçu — CA-4
  // -------------------------------------------------------------------------

  /**
   * Ce que l'écran annonce **avant** de demander la confirmation.
   *
   * Rendu par le serveur et non recomposé au navigateur (`HRP-069`,
   * `HRP-089`) : l'inventaire de ce qui sera remplacé et de ce qui subsiste
   * est exactement ce qu'on relit pour décider, et une liste écrite dans le
   * composant aurait cessé de correspondre au premier champ ajouté.
   *
   * L'aperçu **n'écrit rien** et ne refuse rien : il porte le refus quand il
   * y en a un, pour que l'écran l'explique au lieu de griser un bouton muet
   * (`HRP-064`, `CA-3`).
   */
  async apercu(employeId: string): Promise<ApercuAnonymisation> {
    const dossier = await this.exiger(employeId);

    const [demandesConge, evaluations, entreesHistorique, entreesAudit] = await Promise.all([
      this.prisma.db.leaveRequest.count({ where: { employeeId: employeId } }),
      this.prisma.db.evaluation.count({ where: { employeeId: employeId } }),
      this.prisma.db.employeeHistory.count({ where: { employeeId: employeId } }),
      this.prisma.db.journalAudit.count({
        where: { resourceType: AUDIT_RESOURCES.EMPLOYE, resourceId: employeId },
      }),
    ]);

    return {
      employeId: dossier.id,
      matricule: dossier.employeeNumber,
      refus: refusAnonymisation(dossier),
      champsRemplaces: CHAMPS_ANONYMISES,
      conserve: { demandesConge, evaluations, entreesHistorique, entreesAudit },
      irreversible: true,
    };
  }

  // -------------------------------------------------------------------------
  // Le geste — CA-3, CA-4, CA-7
  // -------------------------------------------------------------------------

  /**
   * Anonymise un dossier à la demande des RH.
   *
   * La confirmation est **exigée ici** et pas seulement à l'écran : une case
   * cochée dans un formulaire disparaît au premier appel direct à l'API
   * (`HRP-087`, `HRP-098`, même arbitrage). Elle recopie le matricule —
   * nommer ce qu'on détruit, et non cocher une case.
   */
  async anonymiser(employeId: string, confirmation: string): Promise<ApercuAnonymisation> {
    const dossier = await this.exiger(employeId);

    const refus = refusAnonymisation(dossier);
    if (refus !== null) throw refusEnException(refus);

    if (!confirmationValide(dossier, confirmation)) {
      throw ApiException.validation([
        { field: 'confirmation', rule: 'anonymisation-confirmation-invalide' },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      await this.anonymiserDans(tx, dossier, 'demande des RH');
    });

    return this.apercu(employeId);
  }

  /**
   * L'écriture, dans la transaction de l'appelant.
   *
   * Publique à dessein : la tâche de rétention (`CA-1`) passe par là, et non
   * par un second chemin qui aurait fini par ne plus toucher le compte
   * applicatif ni les libellés d'historique.
   *
   * L'ordre n'est pas indifférent — le dossier d'abord, le compte ensuite,
   * les libellés en dernier : les deux premiers lisent le nom d'avant, que la
   * troisième écriture consomme.
   */
  async anonymiserDans(
    tx: ClientTransactionDossier,
    dossier: DossierLu,
    motif: string,
  ): Promise<void> {
    const remplacement = anonymiserDossier(dossier.id);
    const nomAvant = `${dossier.firstName} ${dossier.lastName}`;
    const maintenant = new Date();

    await tx.employee.update({
      where: { id: dossier.id },
      data: { ...remplacement, anonymizedAt: maintenant },
    });

    if (dossier.userId !== null) {
      // Le compte suit le dossier : laisser l'adresse de connexion en clair
      // aurait rendu la personne identifiable d'un `SELECT` sur `app_user`,
      // et l'anonymisation n'aurait été qu'un rideau devant une table.
      await tx.user.update({
        where: { id: dossier.userId },
        data: anonymiserCompte(dossier.id),
      });
    }

    const libelles = await this.reecrireLesLibelles(
      tx,
      dossier.id,
      nomAvant,
      remplacement.lastName,
    );

    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.EMPLOYE,
        resourceId: dossier.id,
        action: AUDIT_ACTIONS.ANONYMISER,
        // Le `before` ne porte **aucun nom** : le journal d'audit survit à
        // l'anonymisation, et y recopier ce qu'on vient d'effacer aurait fait
        // du registre le dernier endroit où lire la personne (`HRP-026`).
        before: null,
        after: {
          champsRemplaces: [...CHAMPS_ANONYMISES],
          matricule: remplacement.employeeNumber,
          compteAnonymise: dossier.userId !== null,
          libellesHistoriqueReecrits: libelles,
        },
        reason: motif,
      },
      tx,
    );
  }

  /**
   * Remplace le nom recopié sur le parcours de ceux qu'elle a managés.
   *
   * Deux passages, et il en faut deux : `value_after_ref` désigne le manager
   * qui *arrive*, si bien que le nom de celui qui *part* n'existe que dans
   * `value_before`, sans référence. Les deux sont bornés à l'entreprise en
   * portée et aux seuls changements de manager.
   *
   * @returns le nombre de libellés réécrits, pour le journal.
   */
  private async reecrireLesLibelles(
    tx: ClientTransactionDossier,
    employeId: string,
    nomAvant: string,
    nomApres: string,
  ): Promise<number> {
    // La porte que `HRP-043` avait nommément réservée à ce ticket. Elle
    // retombe d'elle-même à la fin de la transaction (`SET LOCAL`).
    await tx.$executeRawUnsafe("SET LOCAL hrp.history_purge = 'on'");

    const parReference = await tx.employeeHistory.updateMany({
      where: { changeType: CHANGEMENT_MANAGER, valueAfterRef: employeId },
      data: { valueAfter: nomApres },
    });

    const parTexte = await tx.employeeHistory.updateMany({
      where: { changeType: CHANGEMENT_MANAGER, valueBefore: nomAvant },
      data: { valueBefore: nomApres },
    });

    return parReference.count + parTexte.count;
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Le dossier, **sous la portée** de la permission déclarée par la route.
   *
   * Un dossier hors périmètre répond donc **404** et non 403 (`HRP-017`) : il
   * n'est pas lu puis refusé, il n'est pas lu.
   */
  async exiger(employeId: string): Promise<DossierLu> {
    const dossier = await this.prisma.db.employee.findUnique({
      where: { id: employeId },
      select: {
        id: true,
        employeeNumber: true,
        firstName: true,
        lastName: true,
        status: true,
        anonymizedAt: true,
        userId: true,
      },
    });

    if (dossier === null) throw ApiException.notFound('employe');
    return dossier;
  }

  /** Le dossier, **hors portée** : la tâche de rétention est transverse. */
  async lireHorsPortee(employeId: string): Promise<DossierLu> {
    return runWithoutAuthzScope(async () => this.exiger(employeId));
  }
}

/**
 * Le refus, traduit en réponse.
 *
 * **409 et non 422** : la saisie n'est pas en cause, c'est la situation qui
 * s'y oppose (`HRP-061`, `HRP-075`, même partage) — un 422 ferait relire le
 * formulaire là où il faut regarder le statut du dossier.
 */
function refusEnException(refus: RefusAnonymisation): ApiException {
  const message =
    refus === REFUS_DOSSIER_NON_PARTI
      ? 'Only a departed employee record can be anonymised'
      : 'This employee record has already been anonymised';

  return ApiException.conflict(message, [{ field: 'employeId', rule: refus }]);
}

export { REFUS_DEJA_ANONYMISE, REFUS_DOSSIER_NON_PARTI };
export type { DossierLu };

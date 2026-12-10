import { Injectable } from '@nestjs/common';
import {
  REFUS_TRAITEMENT_MANQUANT,
  delaiEnJours,
  demandeClose,
  demandeEnRetard,
  traitementExige,
  type CreationDemande,
  type DemandeAcces,
  type MajDemande,
  type StatutDemandeAcces,
  type TypeDemandeAcces,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Le registre des demandes des personnes (`HRP-099`, `CA-6`).
 *
 * Quatre décisions portent ce service.
 *
 * **Le registre est tenu, pas déduit.** Une demande reçue et jamais traitée
 * est précisément ce qu'un contrôle vient chercher, et elle n'existerait dans
 * aucun journal puisqu'aucun geste ne l'aurait produite (`HRP-043`, même
 * partage entre un registre métier et le journal technique).
 *
 * **Le délai est dérivé à la lecture** et n'a pas de colonne (`HRP-038`,
 * `HRP-091`) : deux dates suffisent, et un compteur stocké se périmerait dès
 * la première reprise. Il est **calculé au serveur** — l'horloge d'un poste
 * mal réglé ne décide de rien (`HRP-046`).
 *
 * **L'obligation de traitement vit dans la fonction pure**, pas dans le
 * schéma : elle dépend du statut d'arrivée, que le schéma ne met pas en
 * relation avec le texte (`HRP-064`, même arbitrage). Elle est posée une
 * troisième fois en base, parce que l'écran n'est pas le seul chemin
 * d'écriture.
 *
 * **La portée s'applique par l'extension Prisma, et aucun service ne filtre.**
 * `PrivacyRequest` porte un `employee_id` : c'est donc une ressource portée
 * par un employé, et elle entre dans `SCOPED_MODELS` avec sa ligne et son
 * couple 403 / 404 (`HRP-017`). Un responsable de site voit les demandes de
 * son site parce que la condition est posée en amont de la requête, et une
 * demande hors périmètre répond **404** — elle n'est pas lue puis refusée,
 * elle n'est pas lue. Un `where` écrit ici aurait été la seconde définition
 * du périmètre, celle qui finit par ne plus dire la même chose.
 */
@Injectable()
export class DemandesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Le registre, du plus ancien au plus récent **ouvert d'abord**.
   *
   * L'ordre n'est pas décoratif : « que reste-t-il à traiter, et depuis
   * combien de temps ? » est la question quotidienne, et un tri par date de
   * réception seule aurait enfoui les retards sous les demandes closes.
   */
  async lister(maintenant: Date = new Date()): Promise<readonly DemandeAcces[]> {
    const lignes = await this.prisma.db.privacyRequest.findMany({
      orderBy: [{ receivedOn: 'asc' }],
      select: LIGNE,
    });

    return lignes
      .map((ligne) => fiche(ligne, maintenant))
      .sort((a, b) => Number(a.repondueLe !== null) - Number(b.repondueLe !== null));
  }

  /** Une demande, sous la portée. Hors périmètre : **404**. */
  async lire(id: string, maintenant: Date = new Date()): Promise<DemandeAcces> {
    const ligne = await this.prisma.db.privacyRequest.findUnique({
      where: { id },
      select: LIGNE,
    });

    if (ligne === null) throw ApiException.notFound('demande_acces');
    return fiche(ligne, maintenant);
  }

  /**
   * Enregistre une demande reçue.
   *
   * Le dossier est relu **sous la portée** avant l'écriture : sans cela, une
   * demande aurait pu être posée sur un dossier qu'on n'a pas le droit de
   * lire, et l'export l'aurait ensuite ouvert.
   */
  async creer(entree: CreationDemande): Promise<DemandeAcces> {
    const dossier = await this.prisma.db.employee.findUnique({
      where: { id: entree.employeId },
      select: { id: true },
    });
    if (dossier === null) throw ApiException.notFound('employe');

    const creee = await this.prisma.db.$transaction(async (tx) => {
      const ligne = await tx.privacyRequest.create({
        data: {
          tenantId: requireTenantId(),
          employeeId: entree.employeId,
          type: entree.type as TypeDemandeAcces,
          requester: entree.demandeur,
          receivedOn: new Date(`${entree.recueLe}T00:00:00.000Z`),
        },
        select: LIGNE,
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.DEMANDE_ACCES,
          resourceId: ligne.id,
          action: AUDIT_ACTIONS.DEMANDE_ACCES,
          // `before` nul : la demande naît, rien n'a été remplacé — c'est
          // aussi ce qui distingue la réception du traitement sans qu'un
          // second verbe soit nécessaire (`HRP-091`).
          before: null,
          after: { type: ligne.type, employeId: ligne.employeeId, recueLe: entree.recueLe },
        },
        tx,
      );

      return ligne;
    });

    return fiche(creee, new Date());
  }

  /**
   * Fait avancer une demande.
   *
   * **La date de réponse est posée par le statut, jamais reçue** : laisser le
   * client la fournir aurait permis d'antidater une réponse, c'est-à-dire de
   * réécrire le délai qu'un contrôle vient précisément lire.
   */
  async modifier(id: string, maj: MajDemande): Promise<DemandeAcces> {
    const avant = await this.lire(id);

    if (traitementExige(maj.statut) && (maj.traitement ?? '').trim().length < 10) {
      throw ApiException.validation([{ field: 'traitement', rule: REFUS_TRAITEMENT_MANQUANT }]);
    }

    const clos = demandeClose(maj.statut);
    const maintenant = new Date();

    const modifiee = await this.prisma.db.$transaction(async (tx) => {
      const ligne = await tx.privacyRequest.update({
        where: { id },
        select: LIGNE,
        data: {
          status: maj.statut as StatutDemandeAcces,
          // Rouvrir une demande retire la date de réponse : le `CHECK` de la
          // base l'exige, et c'est juste — une demande à nouveau ouverte n'a
          // pas de date de réponse.
          answeredOn: clos ? maintenant : null,
          handling: clos ? (maj.traitement ?? null) : null,
        },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.DEMANDE_ACCES,
          resourceId: id,
          action: AUDIT_ACTIONS.DEMANDE_ACCES,
          before: { statut: avant.statut },
          after: { statut: maj.statut, traitement: clos ? (maj.traitement ?? null) : null },
        },
        tx,
      );

      return ligne;
    });

    return fiche(modifiee, maintenant);
  }

  /** Le dossier visé par une demande, pour l'export (`CA-2`). */
  async dossierDe(id: string): Promise<string> {
    return (await this.lire(id)).employeId;
  }
}

const LIGNE = {
  id: true,
  employeeId: true,
  type: true,
  status: true,
  requester: true,
  receivedOn: true,
  answeredOn: true,
  handling: true,
  employee: { select: { firstName: true, lastName: true, anonymizedAt: true } },
} as const;

interface LigneDemande {
  id: string;
  employeeId: string;
  type: string;
  status: string;
  requester: string;
  receivedOn: Date;
  answeredOn: Date | null;
  handling: string | null;
  employee: { firstName: string; lastName: string; anonymizedAt: Date | null };
}

/**
 * La ligne, projetée — délai et retard **dérivés**.
 *
 * Le nom du dossier est `null` dès qu'il a été anonymisé : le registre
 * survit à l'anonymisation (`CA-3`), et y laisser le nom aurait fait de lui
 * le dernier endroit où lire la personne.
 */
function fiche(ligne: LigneDemande, maintenant: Date): DemandeAcces {
  const delaiJours = delaiEnJours(ligne.receivedOn, ligne.answeredOn, maintenant);
  const statut = ligne.status as StatutDemandeAcces;

  return {
    id: ligne.id,
    employeId: ligne.employeeId,
    employeNom:
      ligne.employee.anonymizedAt !== null
        ? null
        : `${ligne.employee.firstName} ${ligne.employee.lastName}`,
    type: ligne.type as TypeDemandeAcces,
    statut,
    demandeur: ligne.requester,
    recueLe: ligne.receivedOn.toISOString().slice(0, 10),
    repondueLe: ligne.answeredOn === null ? null : ligne.answeredOn.toISOString().slice(0, 10),
    traitement: ligne.handling,
    delaiJours,
    enRetard: demandeEnRetard(statut, delaiJours),
  };
}

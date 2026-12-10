import { Injectable } from '@nestjs/common';
import {
  PARTAGE_MANAGER_PAR_DEFAUT,
  joursAvantExpiration,
  exigeUnHistorique,
  peutVoirLeDocument,
  type CategorieDocument,
  type ConsultationDocument,
  type DeposerDocumentInput,
  type DocumentFiche,
  type RelationAuDossier,
  type SensibiliteDocument,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { FichiersService } from '../fichiers/fichiers.service';
import { RelationDossierService } from '../employes/relation-dossier.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Documents du dossier employé (HRP-045).
 *
 * Deux choses le distinguent d'un partage de fichiers, et elles sont toutes
 * deux ici : **qui voit quoi** suit une règle écrite — `peutVoirLeDocument`,
 * pure et éprouvée sans base — et **qui a ouvert quoi** se conserve.
 *
 * Les lectures de ce service sortent de la portée d'autorisation, et c'est
 * délibéré : la permission qui ouvre ces endpoints est
 * `moi.document.consulter`, accordée à tous en portée `propre`. Sous cette
 * portée, un responsable RH ne verrait que son propre dossier. **C'est la
 * relation qui autorise ici**, pas la portée — et elle est calculée, puis
 * appliquée, explicitement.
 */

interface LigneDocument {
  id: string;
  employeeId: string;
  fileId: string;
  title: string;
  category: string;
  sensitivity: string;
  visibleToEmployee: boolean;
  sharedWithManager: boolean;
  expiresOn: Date | null;
  uploadedByUserId: string | null;
  createdAt: Date;
  file?: { originalName: string; sizeBytes: number } | null;
}

function fiche(ligne: LigneDocument): DocumentFiche {
  const expiration = ligne.expiresOn ? ligne.expiresOn.toISOString().slice(0, 10) : null;

  return {
    id: ligne.id,
    employeId: ligne.employeeId,
    titre: ligne.title,
    categorie: ligne.category as CategorieDocument,
    sensibilite: ligne.sensitivity as SensibiliteDocument,
    visibleParEmploye: ligne.visibleToEmployee,
    partageAvecLeManager: ligne.sharedWithManager,
    dateExpiration: expiration,
    joursAvantExpiration:
      expiration === null
        ? null
        : joursAvantExpiration(expiration, new Date().toISOString().slice(0, 10)),
    nomFichier: ligne.file?.originalName ?? '',
    taille: ligne.file?.sizeBytes ?? 0,
    deposeLe: ligne.createdAt.toISOString(),
    deposantUserId: ligne.uploadedByUserId,
  };
}

/** Droits de lecture de l'appelant, tels que le contrôleur les lui a lus. */
export interface DroitsDocuments {
  /** `employes.document.consulter` — tout le dossier. */
  tous: boolean;
  /** `employes.document.equipe_consulter` — l'équipe directe, partagés seulement. */
  equipe: boolean;
  userId: string | null;
}

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly fichiers: FichiersService,
    private readonly relations: RelationDossierService,
  ) {}

  // -------------------------------------------------------------------------
  // Relation — ce qui autorise réellement
  // -------------------------------------------------------------------------

  /**
   * Lien entre l'appelant et un dossier (`CA-1`, `CA-2`, `CA-5`).
   *
   * L'ordre des cas est celui du plus large au plus étroit, et il compte : un
   * responsable RH qui est aussi manager doit lire en RH, pas en manager —
   * sinon ses propres droits se restreindraient selon la personne consultée.
   *
   * `aucune` n'est pas une erreur ici : l'appelant la reçoit sous forme de
   * 404, et la tentative est consignée par `refuser`.
   */
  async relation(employeId: string, droits: DroitsDocuments): Promise<RelationAuDossier> {
    // Déléguée depuis `HRP-105` : la question « à quel titre j'ouvre ce
    // dossier » n'a rien de documentaire, et les compétences la posaient à
    // l'identique. Une seconde copie aurait fini par ne pas désigner le même
    // manager.
    return this.relations.pour(employeId, droits);
  }

  // -------------------------------------------------------------------------
  // Lecture — CA-1, CA-2
  // -------------------------------------------------------------------------

  /**
   * Les documents d'un dossier **que cet appelant a le droit de voir**.
   *
   * Un dossier hors de son périmètre répond **404**, et non une liste vide :
   * les deux ne disent rien du contenu, mais la liste vide laisse croire que
   * le dossier existe et qu'il est vide — alors qu'il appartient peut-être à
   * une autre entreprise. Même règle que partout (`HRP-011`).
   */
  async lister(employeId: string, droits: DroitsDocuments): Promise<DocumentFiche[]> {
    const existe = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({ where: { id: employeId }, select: { id: true } }),
    );
    const relation = existe ? await this.relation(employeId, droits) : 'aucune';
    if (relation === 'aucune') throw ApiException.notFound('employe');

    const lignes = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeDocument.findMany({
        where: { employeeId: employeId },
        orderBy: [{ createdAt: 'desc' }],
        include: { file: { select: { originalName: true, sizeBytes: true } } },
      }),
    );

    return (lignes as LigneDocument[])
      .filter((ligne) =>
        peutVoirLeDocument(
          {
            sensibilite: ligne.sensitivity as SensibiliteDocument,
            visibleParEmploye: ligne.visibleToEmployee,
            partageAvecLeManager: ligne.sharedWithManager,
          },
          relation,
        ),
      )
      .map(fiche);
  }

  /**
   * Les documents du dossier de l'appelant (`CA-1`).
   *
   * Une liste **vide** et non 404 quand le compte n'a pas de dossier : « je
   * n'ai aucun document » est une réponse juste pour un administrateur
   * purement technique, là où un 404 se lirait comme une panne.
   */
  async lesMiens(droits: DroitsDocuments): Promise<DocumentFiche[]> {
    const moi = droits.userId === null ? null : await this.employeDuCompte(droits.userId);
    if (moi === null) return [];
    return this.lister(moi, droits);
  }

  /**
   * Un document, ou **404** (`CA-5`).
   *
   * Invisible et inexistant donnent la même réponse : dire 403 apprendrait
   * qu'un document existe sur le dossier d'un collègue, ce qui est déjà une
   * information. La tentative est consignée.
   */
  async lire(id: string, droits: DroitsDocuments): Promise<DocumentFiche> {
    const ligne = await this.ligne(id);
    const relation = ligne === null ? 'aucune' : await this.relation(ligne.employeeId, droits);

    if (
      ligne === null ||
      !peutVoirLeDocument(
        {
          sensibilite: ligne.sensitivity as SensibiliteDocument,
          visibleParEmploye: ligne.visibleToEmployee,
          partageAvecLeManager: ligne.sharedWithManager,
        },
        relation,
      )
    ) {
      await this.consignerLeRefus(id);
      throw ApiException.notFound('document');
    }

    return fiche(ligne);
  }

  // -------------------------------------------------------------------------
  // Dépôt — CA-6
  // -------------------------------------------------------------------------

  async deposer(input: DeposerDocumentInput): Promise<DocumentFiche> {
    // Le dossier doit exister. Hors portée : le déposant est un RH, dont la
    // portée sur `moi.document.consulter` ne vaut que pour lui-même.
    const employe = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findFirst({
        where: { id: input.employeId },
        select: { id: true },
      }),
    );
    if (!employe) throw ApiException.notFound('employe');

    const contenu = Buffer.from(input.contenuBase64, 'base64');
    const fichier = await this.fichiers.deposer({
      domaine: 'employe_document',
      nomOrigine: input.nomFichier,
      contenu,
    });

    const partage = input.partageAvecLeManager ?? PARTAGE_MANAGER_PAR_DEFAUT[input.categorie];

    const ligne = await this.prisma.db.employeeDocument.create({
      data: {
        tenantId: requireTenantId(),
        employeeId: input.employeId,
        fileId: fichier.id,
        title: input.titre ?? input.nomFichier,
        category: input.categorie as never,
        sensitivity: input.sensibilite as never,
        visibleToEmployee: input.visibleParEmploye ?? true,
        // Un confidentiel RH n'est jamais partagé, même si on le demande : la
        // sensibilité l'emporte sur le partage, et la base le répète.
        sharedWithManager: input.sensibilite === 'CONFIDENTIEL_RH' ? false : partage,
        expiresOn: input.dateExpiration ? new Date(`${input.dateExpiration}T00:00:00.000Z`) : null,
        uploadedByUserId: contexteAuditCourant().actorUserId ?? null,
      },
      include: { file: { select: { originalName: true, sizeBytes: true } } },
    });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.DOCUMENT_EMPLOYE,
      resourceId: ligne.id,
      action: AUDIT_ACTIONS.CREER,
      after: {
        employeId: input.employeId,
        categorie: input.categorie,
        sensibilite: input.sensibilite,
      },
    });

    return fiche(ligne as LigneDocument);
  }

  // -------------------------------------------------------------------------
  // Historique de consultation — CA-3, CA-4
  // -------------------------------------------------------------------------

  /**
   * Consigne une ouverture (`CA-3`).
   *
   * **Seulement pour les documents sensibles** : tracer toutes les ouvertures
   * noierait celles qui comptent dans le bruit d'une attestation téléchargée
   * deux fois par semaine. L'adresse IP est conservée telle que la requête la
   * porte — elle dit d'où l'accès est venu, pas qui l'a fait, et c'est le
   * compte qui répond à la seconde question.
   */
  async consignerUneConsultation(document: DocumentFiche, adresseIp: string | null): Promise<void> {
    if (!exigeUnHistorique(document.sensibilite)) return;

    await this.prisma.db.documentAccessLog.create({
      data: {
        tenantId: requireTenantId(),
        documentId: document.id,
        actorUserId: contexteAuditCourant().actorUserId ?? null,
        ipAddress: adresseIp,
      },
    });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.DOCUMENT_EMPLOYE,
      resourceId: document.id,
      action: AUDIT_ACTIONS.CONSULTER,
      after: { categorie: document.categorie, sensibilite: document.sensibilite },
    });
  }

  /** L'historique complet d'un document (`CA-4`). */
  async consultations(documentId: string): Promise<ConsultationDocument[]> {
    const lignes = await this.prisma.db.documentAccessLog.findMany({
      where: { documentId },
      orderBy: [{ accessedAt: 'desc' }],
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      documentId: ligne.documentId,
      acteurUserId: ligne.actorUserId,
      adresseIp: ligne.ipAddress,
      consulteLe: ligne.accessedAt.toISOString(),
    }));
  }

  // -------------------------------------------------------------------------
  // Suppression
  // -------------------------------------------------------------------------

  async supprimer(id: string): Promise<void> {
    const ligne = await this.ligne(id);
    if (!ligne) throw ApiException.notFound('document');

    // La fiche d'abord : la clé étrangère est en `Restrict`, et le fichier ne
    // peut pas partir tant qu'une ligne le désigne.
    await this.prisma.db.employeeDocument.delete({ where: { id } });
    await this.fichiers.supprimer(ligne.fileId);

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.DOCUMENT_EMPLOYE,
      resourceId: id,
      action: AUDIT_ACTIONS.SUPPRIMER,
      before: { titre: ligne.title, categorie: ligne.category },
    });
  }

  /** Identifiant du fichier porté par un document — pour émettre son lien. */
  async fichierDe(id: string): Promise<string> {
    const ligne = await this.ligne(id);
    if (!ligne) throw ApiException.notFound('document');
    return ligne.fileId;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async ligne(id: string): Promise<LigneDocument | null> {
    const ligne = await runWithoutAuthzScope(async () =>
      this.prisma.db.employeeDocument.findFirst({
        where: { id },
        include: { file: { select: { originalName: true, sizeBytes: true } } },
      }),
    );
    return (ligne as LigneDocument | null) ?? null;
  }

  /** Dossier employé rattaché à un compte. `null` si le compte n'en a pas. */
  private async employeDuCompte(userId: string): Promise<string | null> {
    return this.relations.employeDuCompte(userId);
  }

  /** `CA-5` — une tentative refusée laisse une trace nominative. */
  private async consignerLeRefus(documentId: string): Promise<void> {
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.DOCUMENT_EMPLOYE,
      resourceId: documentId,
      action: AUDIT_ACTIONS.ACCES_REFUSE,
      reason: 'document hors du périmètre de lecture de l’appelant',
    });
  }
}

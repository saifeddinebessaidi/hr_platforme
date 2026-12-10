import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  REFUS_FICHIER,
  TAILLE_FICHIER_MAX,
  cleDeStockage,
  detecterLeType,
  extensionDe,
  type DomaineFichier,
  type FichierFiche,
  type TypeFichier,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { getEnv, REPO_ROOT } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { StockageLocal, type StockageObjet } from './stockage';

/**
 * Dépôt, lecture et suppression de fichiers (HRP-044).
 *
 * Le service ne connaît **aucun domaine métier** : les documents employés
 * (`HRP-045`), les justificatifs de congé (`HRP-061`) et les imports
 * (`HRP-047`) y déposent de la même façon. Ce qu'il garantit est le socle —
 * chiffrement, cloisonnement, vérification du type — et rien d'autre : la
 * question « cette personne a-t-elle le droit de voir ce document ? »
 * appartient au domaine qui l'a déposé.
 */

/** Ce que l'appelant présente au dépôt. */
export interface Depot {
  domaine: DomaineFichier;
  nomOrigine: string;
  contenu: Buffer;
  /** Plafond propre à l'entreprise. Par défaut, celui de la plateforme. */
  tailleMax?: number;
}

interface LigneFichier {
  id: string;
  storageKey: string;
  originalName: string;
  fileType: string;
  sizeBytes: number;
  checksum: string;
  domain: string;
  createdAt: Date;
}

function fiche(ligne: LigneFichier): FichierFiche {
  return {
    id: ligne.id,
    nomOrigine: ligne.originalName,
    type: ligne.fileType as TypeFichier,
    taille: ligne.sizeBytes,
    domaine: ligne.domain as DomaineFichier,
    empreinte: ligne.checksum,
    deposeLe: ligne.createdAt.toISOString(),
  };
}

@Injectable()
export class FichiersService {
  private readonly stockage: StockageObjet;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    const env = getEnv();
    this.stockage = new StockageLocal(
      join(REPO_ROOT, env.STOCKAGE_DIR),
      Buffer.from(env.STOCKAGE_CLE, 'hex'),
    );
  }

  // -------------------------------------------------------------------------
  // Dépôt — CA-1, CA-5, CA-6
  // -------------------------------------------------------------------------

  /**
   * Dépose un fichier : vérifie, chiffre, range, enregistre.
   *
   * L'ordre compte. Le contenu est **vérifié avant d'être écrit** — un fichier
   * refusé ne doit laisser aucune trace sur le disque — et la ligne est
   * enregistrée **après** l'écriture, pour qu'aucune ligne ne désigne un
   * contenu absent. L'inverse laisserait des références mortes que rien ne
   * signale.
   */
  async deposer(depot: Depot): Promise<FichierFiche> {
    const contenu = depot.contenu;
    const tailleMax = depot.tailleMax ?? TAILLE_FICHIER_MAX;

    if (contenu.length === 0) {
      throw ApiException.validation([{ field: 'fichier', rule: REFUS_FICHIER.VIDE }]);
    }
    if (contenu.length > tailleMax) {
      throw ApiException.validation([
        {
          field: 'fichier',
          rule: REFUS_FICHIER.TROP_VOLUMINEUX,
          params: { max: tailleMax, recu: contenu.length },
        },
      ]);
    }

    // `CA-6` — le type vient des octets. L'extension n'entre dans la décision
    // que pour le CSV, qui n'a pas de signature : du texte annoncé `.pdf`
    // reste refusé.
    const type = detecterLeType(contenu, extensionDe(depot.nomOrigine));
    if (type === null) {
      throw ApiException.validation([{ field: 'fichier', rule: REFUS_FICHIER.TYPE_NON_AUTORISE }]);
    }

    const tenantId = requireTenantId();
    const cle = cleDeStockage({
      tenantId,
      domaine: depot.domaine,
      annee: new Date().getUTCFullYear(),
      identifiant: randomUUID(),
    });

    await this.stockage.ecrire(cle, contenu);

    const ligne = await this.prisma.db.file.create({
      data: {
        tenantId,
        storageKey: cle,
        originalName: depot.nomOrigine.slice(0, 255),
        fileType: type as never,
        sizeBytes: contenu.length,
        // Empreinte du **clair** : c'est elle qui dit « ces deux dépôts sont
        // le même document », et deux chiffrements du même contenu diffèrent.
        checksum: createHash('sha256').update(contenu).digest('hex'),
        domain: depot.domaine as never,
        uploadedByUserId: contexteAuditCourant().actorUserId ?? null,
      },
    });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.FICHIER,
      resourceId: ligne.id,
      action: AUDIT_ACTIONS.CREER,
      after: { nom: ligne.originalName, type, taille: contenu.length, domaine: depot.domaine },
    });

    return fiche(ligne as LigneFichier);
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /** Métadonnées d'un fichier, ou 404 — hors entreprise, il n'existe pas. */
  async lire(id: string): Promise<FichierFiche> {
    return fiche(await this.exiger(id));
  }

  /** Domaine d'un fichier, pour que l'appelant sache quelle permission exiger. */
  async domaineDe(id: string): Promise<DomaineFichier> {
    return (await this.exiger(id)).domain as DomaineFichier;
  }

  /**
   * Contenu **en clair** d'un fichier.
   *
   * Aucune vérification d'autorisation ici, et c'est délibéré : elle a eu lieu
   * à la **génération du lien**, et c'est la règle du ticket. La refaire
   * autrement ici finirait par la faire autrement tout court.
   */
  async contenu(id: string): Promise<{ fiche: FichierFiche; octets: Buffer }> {
    const ligne = await this.exiger(id);
    return { fiche: fiche(ligne), octets: await this.stockage.lire(ligne.storageKey) };
  }

  // -------------------------------------------------------------------------
  // Suppression
  // -------------------------------------------------------------------------

  /**
   * Supprime le contenu **et** la ligne.
   *
   * Le contenu d'abord : une ligne orpheline se voit et se rattrape, un
   * contenu orphelin ne se retrouve plus — il resterait chiffré sur le disque
   * sans que rien ne le désigne.
   */
  async supprimer(id: string): Promise<void> {
    const ligne = await this.exiger(id);

    await this.stockage.supprimer(ligne.storageKey);
    await this.prisma.db.file.delete({ where: { id } });

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.FICHIER,
      resourceId: id,
      action: AUDIT_ACTIONS.SUPPRIMER,
      before: { nom: ligne.originalName, domaine: ligne.domain },
    });
  }

  /** Consigne l'émission d'un lien (`DoD`). */
  async consignerLeLien(id: string, expiration: number): Promise<void> {
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.FICHIER,
      resourceId: id,
      action: AUDIT_ACTIONS.CONSULTER,
      after: { expireLe: new Date(expiration * 1000).toISOString() },
      reason: 'lien de téléchargement émis',
    });
  }

  private async exiger(id: string): Promise<LigneFichier> {
    const ligne = await this.prisma.db.file.findFirst({ where: { id } });
    // Introuvable **ou d'une autre entreprise** : 404 dans les deux cas,
    // l'extension d'isolation ayant déjà filtré (`HRP-011`).
    if (!ligne) throw ApiException.notFound('fichier');
    return ligne as LigneFichier;
  }
}

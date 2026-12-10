import { Injectable } from '@nestjs/common';
import {
  exigeLaPermissionSalaire,
  historiqueAffiche,
  type EntreeHistorique,
  type EntreeHistoriqueAffichee,
  type TypeChangement,
} from '@hrp/shared';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Historique professionnel (HRP-043).
 *
 * **Métier**, là où le journal d'audit est technique. L'audit répond à « qui a
 * touché à quoi, quand » ; celui-ci à « quel a été le parcours de cette
 * personne ». Les deux s'écrivent dans la même transaction et ne se remplacent
 * pas : fondre l'un dans l'autre donnerait un journal illisible à qui instruit
 * une promotion, et un historique inutilisable à qui instruit un litige.
 *
 * Il se construit **tout seul** depuis le service de modification : une double
 * saisie se périme au premier oubli, et c'est toujours l'entrée manquante qui
 * compte le jour de la mobilité.
 */

/** Le client de transaction, vu par ce service. */
export type ClientHistorique = Pick<PrismaService['db'], 'employeeHistory'>;

/** Un changement à consigner, tel que l'appelant le décrit. */
export interface ChangementAConsigner {
  employeId: string;
  type: TypeChangement;
  /** Libellé avant le changement. `null` : il n'y en avait pas. */
  avant: string | null;
  apres: string | null;
  /** Valeur applicable, quand elle diffère du libellé (identifiant). */
  refApres?: string | null;
  dateEffet: string;
  motif?: string | null;
  /** `false` pour un effet différé : la fiche ne le porte pas encore (`CA-2`). */
  applique: boolean;
}

/** Ce qu'une passe de la tâche quotidienne a fait. */
export interface RapportEffets {
  examinees: number;
  appliquees: number;
}

/** Ligne de la table, réduite à ce que ce fichier en lit. */
interface LigneHistorique {
  id: string;
  employeeId: string;
  changeType: string;
  valueBefore: string | null;
  valueAfter: string | null;
  effectiveDate: Date;
  reason: string | null;
  actorUserId: string | null;
  appliedAt: Date | null;
  correctedAt: Date | null;
  correctionReason: string | null;
}

/** `Date` → date civile. Le contrat transporte `2026-03-01`. */
export function jourDe(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function entree(ligne: LigneHistorique): EntreeHistorique {
  return {
    id: ligne.id,
    employeId: ligne.employeeId,
    type: ligne.changeType as TypeChangement,
    avant: ligne.valueBefore,
    apres: ligne.valueAfter,
    dateEffet: jourDe(ligne.effectiveDate),
    motif: ligne.reason,
    acteurUserId: ligne.actorUserId,
    applique: ligne.appliedAt !== null,
    corrigee: ligne.correctedAt !== null,
    motifCorrection: ligne.correctionReason,
  };
}

@Injectable()
export class HistoriqueService {
  constructor(private readonly prisma: PrismaService) {}

  // -------------------------------------------------------------------------
  // Écriture — CA-1
  // -------------------------------------------------------------------------

  /**
   * Consigne des changements, **dans la transaction de l'opération**.
   *
   * L'acteur n'est pas un paramètre : il vient du contexte de la requête, comme
   * pour l'audit (`HRP-026`). Le redemander serait une occasion de l'écrire
   * faux, et une entrée d'historique fausse est pire qu'absente.
   */
  async consigner(
    tx: ClientHistorique,
    changements: readonly ChangementAConsigner[],
  ): Promise<void> {
    if (changements.length === 0) return;

    const { actorUserId } = contexteAuditCourant();
    const tenantId = requireTenantId();
    const maintenant = new Date();

    await tx.employeeHistory.createMany({
      data: changements.map((changement) => ({
        tenantId,
        employeeId: changement.employeId,
        changeType: changement.type as never,
        valueBefore: changement.avant,
        valueAfter: changement.apres,
        valueAfterRef: changement.refApres ?? null,
        effectiveDate: new Date(`${changement.dateEffet}T00:00:00.000Z`),
        reason: changement.motif ?? null,
        actorUserId: actorUserId ?? null,
        appliedAt: changement.applique ? maintenant : null,
      })),
    });
  }

  // -------------------------------------------------------------------------
  // Lecture — CA-3 et CA-4
  // -------------------------------------------------------------------------

  /**
   * Le parcours d'un dossier, du plus récent au plus ancien, avec la durée
   * passée dans chaque position (`CA-3`).
   *
   * Les entrées de **salaire sont retirées** sans la permission (`CA-4`) —
   * retirées, pas masquées : « salaire modifié le 3 mars » dit déjà qu'il y a
   * eu une augmentation.
   */
  async lister(employeId: string, peutLireSalaire: boolean): Promise<EntreeHistoriqueAffichee[]> {
    const lignes = await this.prisma.db.employeeHistory.findMany({
      where: { employeeId: employeId },
      orderBy: [{ effectiveDate: 'desc' }, { id: 'desc' }],
    });

    const entrees = lignes
      .map((ligne) => entree(ligne as LigneHistorique))
      .filter((ligne) => peutLireSalaire || !exigeLaPermissionSalaire(ligne.type));

    return historiqueAffiche(entrees, jourDe(new Date()));
  }

  // -------------------------------------------------------------------------
  // Correction — CA-5
  // -------------------------------------------------------------------------

  /**
   * Marque une entrée **corrigée**, sans l'effacer (`CA-5`).
   *
   * Une erreur de saisie qui disparaîtrait laisserait un trou que personne ne
   * saurait expliquer — et c'est précisément le genre de trou qu'on cherche à
   * comprendre le jour d'un litige. L'entrée reste, barrée, avec son motif ;
   * elle cesse seulement de compter dans les durées.
   *
   * Le déclencheur de la base refuse une seconde correction, et refuse toute
   * suppression : la règle ne dépend pas de ce service.
   */
  async corriger(id: string, motif: string): Promise<EntreeHistorique> {
    const ligne = await this.prisma.db.employeeHistory.findFirst({ where: { id } });
    // Introuvable **ou d'une autre entreprise** : 404 dans les deux cas,
    // l'extension d'isolation ayant déjà filtré (`HRP-011`).
    if (!ligne) throw ApiException.notFound('historique');

    if (ligne.correctedAt !== null) {
      throw ApiException.conflict(`history entry ${id} is already corrected`);
    }

    const corrigee = await this.prisma.db.employeeHistory.update({
      where: { id },
      data: { correctedAt: new Date(), correctionReason: motif },
    });

    return entree(corrigee as LigneHistorique);
  }
}

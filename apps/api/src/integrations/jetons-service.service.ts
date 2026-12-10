import { Injectable } from '@nestjs/common';
import {
  DUREE_JETON_MAX_JOURS,
  JETONS_SERVICE_ACTIFS_MAX,
  PREFIXE_JETON_SERVICE,
  REFUS_PAIE,
  decalerDeJours,
  etatJetonService,
  type CreerJetonServiceInput,
  type JetonServiceCree,
  type JetonServiceVue,
  type PerimetreJetonService,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  empreinteJeton,
  genererJeton,
  jetonBienForme,
  type AppelantService,
  type RefusJetonService,
} from './jeton-service';

/** La dernière utilisation n'est réécrite qu'une fois par minute : c'est une indication, pas un compteur. */
const RAFRAICHISSEMENT_USAGE_MS = 60_000;

const SELECTION_VUE = {
  id: true,
  name: true,
  hint: true,
  scopes: true,
  expiresAt: true,
  lastUsedAt: true,
  createdAt: true,
  revokedAt: true,
  createdBy: { select: { email: true } },
  revokedBy: { select: { email: true } },
} as const;

interface LigneJeton {
  id: string;
  name: string;
  hint: string;
  scopes: string[];
  expiresAt: Date;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
  createdBy: { email: string } | null;
  revokedBy: { email: string } | null;
}

/**
 * Jetons de service d'une entreprise (`HRP-134`, `CA-2`, `CA-4`).
 *
 * **Émettre, lister, révoquer** — et rien d'autre : un jeton ne se modifie
 * pas (un déclencheur le refuse en base), ne se prolonge pas et ne se
 * réactive pas. Changer quoi que ce soit, c'est en émettre un autre, dont la
 * valeur est neuve ; une porte qu'on rouvre avec l'ancienne clé est une porte
 * qu'un ancien prestataire peut encore pousser.
 */
@Injectable()
export class JetonsServiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async lister(maintenant: Date = new Date()): Promise<JetonServiceVue[]> {
    const lignes = await this.prisma.db.serviceToken.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: SELECTION_VUE,
    });
    return lignes.map((ligne) => vueDe(ligne, maintenant));
  }

  /**
   * `CA-2` — périmètre restreint, expiration obligatoire, valeur montrée
   * **une seule fois** : elle est dans cette réponse et nulle part ailleurs,
   * ni en base (empreinte seule), ni au journal (l'indice seul).
   */
  async emettre(
    entree: CreerJetonServiceInput,
    acteurId: string,
    maintenant: Date = new Date(),
  ): Promise<JetonServiceCree> {
    const aujourdHui = maintenant.toISOString().slice(0, 10);
    const min = decalerDeJours(aujourdHui, 1);
    const max = decalerDeJours(aujourdHui, DUREE_JETON_MAX_JOURS);
    if (entree.expireLe < min || entree.expireLe > max) {
      throw ApiException.validation([
        {
          field: 'expireLe',
          rule: REFUS_PAIE.EXPIRATION_HORS_BORNES,
          params: { min, max },
        },
      ]);
    }

    // Le lendemain du dernier jour, à minuit UTC : « valable jusqu'au 31 »
    // veut dire le 31 compris.
    const expiresAt = new Date(`${decalerDeJours(entree.expireLe, 1)}T00:00:00.000Z`);
    const { valeur, empreinte, indice } = genererJeton();

    const cree = await this.prisma.db.$transaction(async (tx) => {
      // Sous verrou : deux émissions simultanées ne franchissent pas
      // ensemble le plafond (`HRP-058`, même technique).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`jeton_service:${requireTenantId()}`}))`;
      const actifs = await tx.serviceToken.count({
        where: { revokedAt: null, expiresAt: { gt: maintenant } },
      });
      if (actifs >= JETONS_SERVICE_ACTIFS_MAX) {
        throw ApiException.conflict('Too many active service tokens', [
          {
            field: 'nom',
            rule: REFUS_PAIE.TROP_DE_JETONS,
            params: { max: JETONS_SERVICE_ACTIFS_MAX },
          },
        ]);
      }

      const ligne = await tx.serviceToken.create({
        data: {
          tenantId: requireTenantId(),
          name: entree.nom,
          tokenHash: empreinte,
          hint: indice,
          scopes: [...entree.perimetres],
          expiresAt,
          createdByUserId: acteurId,
        },
        select: SELECTION_VUE,
      });

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.JETON_SERVICE,
          resourceId: ligne.id,
          actorUserId: acteurId,
          after: {
            nom: ligne.name,
            indice: `${PREFIXE_JETON_SERVICE}${ligne.hint}…`,
            perimetres: ligne.scopes,
            expireLe: entree.expireLe,
          },
        },
        tx,
      );
      return ligne;
    });

    return { jeton: vueDe(cree, maintenant), valeur };
  }

  /**
   * Révoquer prend effet **à la requête suivante** : l'authentification
   * relit la révocation à chaque appel, sans cache (`HRP-024`, même règle).
   * Un jeton d'une autre entreprise répond 404 par l'isolation (`HRP-011`).
   */
  async revoquer(
    id: string,
    acteurId: string,
    maintenant: Date = new Date(),
  ): Promise<JetonServiceVue> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.serviceToken.findFirst({ where: { id }, select: SELECTION_VUE });
      if (avant === null) throw ApiException.notFound('Service token');

      const { count } = await tx.serviceToken.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: maintenant, revokedByUserId: acteurId },
      });
      if (count === 0) {
        throw ApiException.conflict('Service token already revoked', [
          { field: 'statut', rule: REFUS_PAIE.DEJA_REVOQUE },
        ]);
      }

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.REVOQUER,
          resourceType: AUDIT_RESOURCES.JETON_SERVICE,
          resourceId: id,
          actorUserId: acteurId,
          before: {
            etat: etatJetonService({ expireLe: avant.expiresAt, revoqueLe: null }, maintenant),
          },
          after: { etat: 'REVOQUE' },
        },
        tx,
      );

      const apres = await tx.serviceToken.findFirstOrThrow({
        where: { id },
        select: SELECTION_VUE,
      });
      return vueDe(apres, maintenant);
    });
  }

  /**
   * Authentifie une valeur présentée — **hors portée tenant**, puisque c'est
   * le jeton qui la donne (`HRP-013`, même partage). La révocation,
   * l'expiration et l'état de l'entreprise sont relus à chaque appel.
   */
  async authentifier(
    valeur: string,
    maintenant: Date = new Date(),
  ): Promise<{ appelant: AppelantService } | { refus: RefusJetonService }> {
    if (!jetonBienForme(valeur)) return { refus: { motif: 'MAL_FORME' } };

    const ligne = await runWithoutTenant('authentification d’un jeton de service', async () =>
      this.prisma.db.serviceToken.findUnique({
        where: { tokenHash: empreinteJeton(valeur) },
        select: {
          id: true,
          tenantId: true,
          name: true,
          scopes: true,
          expiresAt: true,
          revokedAt: true,
          tenant: { select: { status: true, activeModules: true } },
        },
      }),
    );

    if (ligne === null) return { refus: { motif: 'INCONNU' } };

    const etat = etatJetonService(
      { expireLe: ligne.expiresAt, revoqueLe: ligne.revokedAt },
      maintenant,
    );
    if (etat !== 'ACTIF') {
      return { refus: { motif: etat, jetonId: ligne.id, tenantId: ligne.tenantId } };
    }

    return {
      appelant: {
        jetonId: ligne.id,
        tenantId: ligne.tenantId,
        nom: ligne.name,
        perimetres: ligne.scopes as PerimetreJetonService[],
        tenantStatus: ligne.tenant.status,
        modulesActifs: ligne.tenant.activeModules,
      },
    };
  }

  /** Dernière utilisation — une indication, écrite au plus une fois par minute. */
  async noterUsage(jetonId: string, maintenant: Date = new Date()): Promise<void> {
    await this.prisma.db.serviceToken.updateMany({
      where: {
        id: jetonId,
        OR: [
          { lastUsedAt: null },
          { lastUsedAt: { lt: new Date(maintenant.getTime() - RAFRAICHISSEMENT_USAGE_MS) } },
        ],
      },
      data: { lastUsedAt: maintenant },
    });
  }
}

function vueDe(ligne: LigneJeton, maintenant: Date): JetonServiceVue {
  const dernierJour = new Date(ligne.expiresAt.getTime() - 86_400_000).toISOString().slice(0, 10);
  return {
    id: ligne.id,
    nom: ligne.name,
    indice: `${PREFIXE_JETON_SERVICE}${ligne.hint}`,
    perimetres: ligne.scopes as PerimetreJetonService[],
    etat: etatJetonService({ expireLe: ligne.expiresAt, revoqueLe: ligne.revokedAt }, maintenant),
    creeLe: ligne.createdAt.toISOString(),
    creePar: ligne.createdBy?.email ?? null,
    expireLe: dernierJour,
    derniereUtilisation: ligne.lastUsedAt?.toISOString() ?? null,
    revoqueLe: ligne.revokedAt?.toISOString() ?? null,
    revoquePar: ligne.revokedBy?.email ?? null,
  };
}

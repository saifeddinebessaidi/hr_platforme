import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { contexteAuditCourant } from '../common/audit/audit-context';
import { AUDIT_ACTIONS, construireLigne } from '../common/audit/audit-entry';
import { createAuditStore, type AuditStore } from '../common/audit/audit-store';
import { createLogger } from '../common/logger/logger';
import { getEnv, REPO_ROOT } from '../config/env';
import { PrismaClient } from '../generated/prisma/client';
import { variableDeLaBase, type ModeHebergement } from '@hrp/shared';
import { createAuditImmutabilityHook } from './audit-immutability';
import { createAuthzHook } from './authz-extension';
import { createTenantHook } from './tenant-extension';
import {
  RouteurBases,
  clesDeclareesDans,
  migrationsDuDepot,
  type EntreeRegistre,
} from './routage/routeur-bases';

const logger = createLogger('prisma');

/**
 * Construit le couple client brut / client filtré.
 *
 * Le client est instancié **ici** et non reçu en paramètre : TypeScript doit
 * inférer son type concret, sinon l'extension perd la carte des modèles et
 * `db.user` n'existe plus pour le compilateur.
 */
function createClients(connectionString: string) {
  const base = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    // Le défaut de Prisma (5 s) suppose une base voisine. Hébergée dans une autre
    // région, chaque requête coûte un aller-retour, et la création d'une
    // entreprise — une cinquantaine de requêtes — expirait avant sa fin.
    transactionOptions: { maxWait: 10_000, timeout: 30_000 },
  });

  /**
   * Écrit avec le client **brut**, et c'est voulu (HRP-026, CA-5) : la
   * tentative refusée appartient à l'entreprise *appelante*, pas à celle de la
   * ressource visée, et l'opération fautive va échouer — une entrée écrite
   * dans sa transaction disparaîtrait avec elle.
   */
  const auditStore = createAuditStore(base.journalAudit);

  const hook = createTenantHook({
    /**
     * La sonde utilise le client **non étendu** : c'est le seul endroit du
     * code autorisé à interroger sans filtre de tenant, et elle n'en tire
     * qu'un booléen destiné au journal (HRP-011, CA-5).
     */
    probe: async (model, where) => {
      const delegate = (base as unknown as Record<string, unknown>)[
        model.charAt(0).toLowerCase() + model.slice(1)
      ] as { findFirst?: (args: unknown) => Promise<unknown> } | undefined;

      if (!delegate?.findFirst) return false;
      return (await delegate.findFirst({ where, select: { id: true } })) !== null;
    },

    onCrossTenantAttempt: async ({ tenantId, model, operation, target }) => {
      const contexte = contexteAuditCourant();
      await auditStore(
        construireLigne(
          {
            resourceType: model,
            resourceId: typeof target['id'] === 'string' ? target['id'] : null,
            action: AUDIT_ACTIONS.ACCES_REFUSE,
            tenantId,
            reason: `tenant — ${model}.${operation}`,
          },
          contexte,
        ),
      );
    },
  });

  // L'extension est passée en objet littéral plutôt que par `defineExtension` :
  // c'est ce qui permet à TypeScript de conserver la carte des modèles, donc
  // `db.user` et `db.session` typés.
  const db = base
    .$extends({
      name: 'tenant-isolation',
      query: { $allModels: { $allOperations: hook } },
    })
    // L'isolation s'exécute d'abord, celle-ci ensuite : une écriture
    // destructrice sur le journal hors portée tenant est donc refusée pour
    // absence de portée, et à l'intérieur d'une portée pour immuabilité
    // (HRP-026, CA-2). Les deux refus conviennent ; aucun chemin ne passe.
    // Après l'isolation : celle-ci répond à « quelle entreprise », celle-là à
    // « quelles lignes de cette entreprise » (HRP-017). Elle ne touche que les
    // modèles déclarés dans `SCOPED_MODELS`, et seulement quand une portée
    // d'autorisation est ouverte — donc jamais à l'amorçage ni dans un
    // travailleur de fond.
    .$extends({
      name: 'authz-scope',
      query: { $allModels: { $allOperations: createAuthzHook() } },
    })
    .$extends({
      name: 'audit-immutability',
      query: { journalAudit: { $allOperations: createAuditImmutabilityHook() } },
    });

  return { base, db, auditStore };
}

/** Client filtré par tenant. C'est le type que manipulent les services. */
export type ScopedPrismaClient = ReturnType<typeof createClients>['db'];

/** Les trois faces d'une base : client brut, client filtré, écriture d'audit hors portée. */
type ClientsDeBase = ReturnType<typeof createClients>;

/**
 * Façade routée (`HRP-136`, `CA-1`).
 *
 * Chaque accès à une propriété de `db` résout **à cet instant** le client de
 * la base courante : un service qui écrit `this.prisma.db.employee.findMany`
 * atteint la base de l'entreprise ouverte sans le savoir — c'est tout le
 * critère. Seules les méthodes `$…` du client sont liées à lui ; un délégué de
 * modèle est rendu tel quel, il porte déjà son client.
 */
function facadeRoutee<T extends object>(courant: () => T): T {
  return new Proxy({} as T, {
    get(_cible, propriete) {
      const client = courant();
      const valeur: unknown = Reflect.get(client, propriete, client);
      if (
        typeof propriete === 'string' &&
        propriete.startsWith('$') &&
        typeof valeur === 'function'
      ) {
        return (valeur as (...args: unknown[]) => unknown).bind(client);
      }
      return valeur;
    },
    has(_cible, propriete) {
      return propriete in courant();
    },
  });
}

/** Entreprises non partagées, lues sur le client **brut** de la base partagée. */
async function lireRegistre(base: PrismaClient): Promise<EntreeRegistre[]> {
  const lignes = await base.tenant.findMany({
    where: { hostingMode: { not: 'SHARED' } },
    select: { id: true, slug: true, hostingMode: true, databaseKey: true },
  });
  return lignes.map((ligne) => ({
    id: ligne.id,
    slug: ligne.slug,
    mode: ligne.hostingMode as ModeHebergement,
    cle: ligne.databaseKey,
  }));
}

/** Migrations appliquées et non annulées, telles que `prisma migrate` les consigne. */
async function migrationsAppliquees(base: PrismaClient): Promise<string[]> {
  const lignes = await base.$queryRaw<{ migration_name: string }[]>`
    SELECT migration_name FROM _prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  return lignes.map((ligne) => ligne.migration_name);
}

/**
 * Accès à la base.
 *
 * `db` est le client **étendu** par l'isolation tenant (`HRP-011`) : toute
 * requête qu'il exécute est filtrée sur le tenant du contexte, et une
 * opération lancée hors contexte échoue. C'est volontairement la seule porte
 * d'entrée offerte aux services — le client brut reste privé.
 *
 * Depuis `HRP-136`, `db` est **routé** : l'entreprise ouverte — à défaut la
 * base épinglée — décide de la base, et une route impossible **refuse**
 * plutôt que de retomber sur la base partagée (`CA-8`). L'extension de
 * `HRP-011` reste en place sur chaque base, dédiées comprises.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly partage: ClientsDeBase;

  /** Routeur des bases (`HRP-136`) : épinglage, passes de tâche, suivi. */
  readonly bases: RouteurBases<ClientsDeBase>;

  /** Client filtré par tenant, routé. À utiliser partout. */
  readonly db: ScopedPrismaClient;

  /**
   * Écriture d'une entrée d'audit hors portée tenant (`HRP-026`).
   *
   * Réservée aux faits qui n'ont pas de portée ouverte : échec de connexion,
   * acte d'un compte opérateur, refus d'accès inter-tenant. Tout le reste
   * passe par `AuditService.consigner`, dans la transaction de l'opération.
   * Routée elle aussi : l'échec de connexion à une entreprise dédiée part
   * dans sa base.
   */
  readonly auditStore: AuditStore;

  constructor() {
    // L'URL vient de la configuration validée au démarrage (HRP-003), jamais
    // du schéma : la bascule vers l'hébergement (HRP-138) ne touchera que le `.env`.
    this.partage = createClients(getEnv().DATABASE_URL);
    this.bases = new RouteurBases<ClientsDeBase>({
      partage: this.partage,
      fabriquer: (url) => createClients(url),
      fermer: (clients) => clients.base.$disconnect(),
      lireRegistre: () => lireRegistre(this.partage.base),
      lireMigrations: (clients) => migrationsAppliquees(clients.base),
      migrationsAttendues: migrationsDuDepot(REPO_ROOT),
      url: (cle) => process.env[variableDeLaBase(cle)],
      clesDeclarees: () => clesDeclareesDans(process.env),
    });
    this.db = facadeRoutee(() => this.bases.client().db);
    this.auditStore = (ligne) => this.bases.client().auditStore(ligne);
  }

  async onModuleInit(): Promise<void> {
    await this.partage.base.$connect();
    logger.info('Connexion à la base établie');
    await this.bases.charger();
  }

  async onModuleDestroy(): Promise<void> {
    await this.bases.fermer();
    await this.partage.base.$disconnect();
  }

  /** Sonde de disponibilité de la base partagée, utilisée par l'endpoint de santé. */
  async isReachable(): Promise<boolean> {
    try {
      await this.partage.base.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      logger.error('Base injoignable', { error: (error as Error).message });
      return false;
    }
  }
}

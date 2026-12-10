import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CLE_BASE_PATTERN,
  ERROR_CODES,
  comparerMigrations,
  verdictRoutage,
  type ComparaisonMigrations,
  type EtatBase,
  type ModeHebergement,
  type MotifRoutage,
  type RouteEntreprise,
} from '@hrp/shared';
import { ApiException } from '../../common/errors/api-exception';
import { createLogger } from '../../common/logger/logger';
import { currentScope } from '../../common/tenant/tenant-context';
import { baseEpinglee, dansLaBase } from './contexte-base';

const logger = createLogger('routage');

/**
 * Durée au-delà de laquelle le registre est relu avant de router (`HRP-136`).
 *
 * C'est aussi ce qui rend la bascule sûre : elle pose `MIGRATING`, puis
 * **attend deux fois cette durée** avant de copier (`scripts/basculer-entreprise.mjs`,
 * `ATTENTE_PROPAGATION_MS`) — passé ce délai, aucun processus ne peut plus
 * écrire l'entreprise dans la base qu'on quitte.
 */
export const FRAICHEUR_REGISTRE_MS = 15_000;

/** Préfixe des variables qui portent la chaîne d'une base dédiée. */
const PREFIXE_VARIABLE = 'DATABASE_URL__';

/** Une entreprise non partagée, telle que le registre la porte. */
export interface EntreeRegistre {
  id: string;
  slug: string;
  mode: ModeHebergement;
  cle: string | null;
}

/** État connu d'une base dédiée. */
export interface EtatConnu {
  cle: string;
  etat: EtatBase;
  appliquees: readonly string[];
  comparaison: ComparaisonMigrations | null;
  verifieeLe: Date;
}

export interface DependancesRouteur<C> {
  partage: C;
  fabriquer(url: string): C;
  fermer(client: C): Promise<void>;
  /** Entreprises **non partagées** du registre, lues dans la base partagée. */
  lireRegistre(): Promise<EntreeRegistre[]>;
  /** Migrations appliquées sur une base, par nom. */
  lireMigrations(client: C): Promise<string[]>;
  migrationsAttendues: readonly string[];
  /** Chaîne de connexion d'une base, depuis l'environnement. */
  url(cle: string): string | undefined;
  /** Clés déclarées dans l'environnement, qu'une entreprise y vive ou non. */
  clesDeclarees(): string[];
}

/** Refus de routage : un 503 qui porte son motif (`CA-3`, `CA-8`). */
export function refusDeRoutage(motif: MotifRoutage, cle: string | null): ApiException {
  return new ApiException(ERROR_CODES.SERVICE_UNAVAILABLE, `Routing refused: ${motif}`, [
    { field: 'base', rule: motif, params: { base: cle ?? 'partagee' } },
  ]);
}

/**
 * Routeur de bases (`HRP-136`, `CA-1`, `CA-3`, `CA-8`).
 *
 * Il ne connaît que les entreprises **non partagées** : une entreprise naît
 * dans la base partagée (`HRP-020`) et n'en sort que par la bascule, qui
 * passe par `MIGRATING` — si bien qu'une entreprise absente du registre est
 * partagée par construction, et non par repli.
 *
 * La décision est **synchrone** (`client()`), parce qu'elle se prend à chaque
 * accès à `prisma.db` ; ce qui demande la base — relire le registre, vérifier
 * les migrations — se fait avant, par `assurerFrais()`, que le middleware et
 * les passes de tâche appellent.
 */
export class RouteurBases<C> {
  private routes = new Map<string, RouteEntreprise>();
  private slugs = new Map<string, string>();
  private readonly clients = new Map<string, C>();
  private etats = new Map<string, EtatConnu>();
  private chargeLe = 0;
  private chargement: Promise<void> | null = null;

  constructor(private readonly deps: DependancesRouteur<C>) {}

  /**
   * Relit le registre et vérifie chaque base dédiée.
   *
   * Une base non servable déclenche une **alerte** (`CA-3`) — une ligne
   * `error` portant `alerte`, et la console qui l'affiche — à chaque
   * **changement** d'état seulement : la répéter toutes les quinze secondes
   * la noierait.
   */
  async charger(): Promise<void> {
    this.chargement ??= this.chargerMaintenant().finally(() => {
      this.chargement = null;
    });
    await this.chargement;
  }

  async assurerFrais(): Promise<void> {
    if (Date.now() - this.chargeLe > FRAICHEUR_REGISTRE_MS) await this.charger();
  }

  private async chargerMaintenant(): Promise<void> {
    const registre = await this.deps.lireRegistre();

    const routes = new Map<string, RouteEntreprise>();
    const slugs = new Map<string, string>();
    for (const entree of registre) {
      routes.set(entree.id, { mode: entree.mode, cle: entree.cle });
      slugs.set(entree.slug, entree.id);
    }

    const cles = new Set<string>(this.deps.clesDeclarees());
    for (const route of routes.values()) if (route.cle) cles.add(route.cle);

    const etats = new Map<string, EtatConnu>();
    for (const cle of cles) etats.set(cle, await this.verifierBase(cle));

    for (const [cle, etat] of etats) {
      const avant = this.etats.get(cle)?.etat;
      if (etat.etat !== 'A_JOUR' && etat.etat !== avant) {
        logger.error('Base dédiée non servie', {
          alerte: 'base-non-servie',
          base: cle,
          etat: etat.etat,
          manquantes: etat.comparaison?.manquantes.length ?? 0,
          inconnues: etat.comparaison?.inconnues.length ?? 0,
        });
      } else if (etat.etat === 'A_JOUR' && avant && avant !== 'A_JOUR') {
        logger.info('Base dédiée de nouveau servie', { base: cle });
      }
    }

    this.routes = routes;
    this.slugs = slugs;
    this.etats = etats;
    this.chargeLe = Date.now();
  }

  private async verifierBase(cle: string): Promise<EtatConnu> {
    const maintenant = new Date();
    const vide = { cle, appliquees: [], comparaison: null, verifieeLe: maintenant };

    if (!CLE_BASE_PATTERN.test(cle)) return { ...vide, etat: 'NON_DECLAREE' };
    const client = this.clientDeLaBase(cle);
    if (!client) return { ...vide, etat: 'NON_DECLAREE' };

    try {
      const appliquees = await this.deps.lireMigrations(client);
      const comparaison = comparerMigrations(this.deps.migrationsAttendues, appliquees);
      return { cle, etat: comparaison.etat, appliquees, comparaison, verifieeLe: maintenant };
    } catch (erreur) {
      logger.warn('Base dédiée injoignable', { base: cle, error: (erreur as Error).message });
      return { ...vide, etat: 'INJOIGNABLE' };
    }
  }

  private clientDeLaBase(cle: string): C | undefined {
    const connu = this.clients.get(cle);
    if (connu) return connu;
    const url = this.deps.url(cle);
    if (!url) return undefined;
    const client = this.deps.fabriquer(url);
    this.clients.set(cle, client);
    return client;
  }

  private etatDe = (cle: string): EtatBase => this.etats.get(cle)?.etat ?? 'NON_DECLAREE';

  /**
   * Client de la base courante — **ou un refus**, jamais un repli (`CA-8`).
   *
   * Une entreprise ouverte décide de la base ; à défaut, l'épinglage ; à
   * défaut, la base partagée, qui est celle du registre et des comptes
   * opérateurs.
   */
  client(): C {
    const scope = currentScope();
    const route =
      scope?.kind === 'tenant'
        ? (this.routes.get(scope.tenantId) ?? { mode: 'SHARED' as const, cle: null })
        : undefined;

    const verdict = verdictRoutage({ route, epinglee: baseEpinglee(), etatDe: this.etatDe });
    if (verdict.kind === 'refus') throw refusDeRoutage(verdict.motif, verdict.cle);
    if (verdict.cle === null) return this.deps.partage;

    const client = this.clients.get(verdict.cle);
    // L'état « à jour » suppose un client : son absence ici est une
    // incohérence interne, et elle refuse comme le reste.
    if (!client) throw refusDeRoutage('base-non-declaree', verdict.cle);
    return client;
  }

  /**
   * Base d'une entreprise nommée par la requête (sous-domaine, formulaire,
   * cookie d'indication), pour l'épingler avant toute lecture.
   *
   * `undefined` : entreprise partagée ou inconnue — la base partagée répondra,
   * et une entreprise inconnue y échouera comme aujourd'hui. Une bascule en
   * cours refuse **dès ici** : la connexion même doit dire la maintenance.
   */
  baseDuSlug(slug: string): { cle: string } | undefined {
    const id = this.slugs.get(slug);
    if (!id) return undefined;
    const route = this.routes.get(id);
    if (!route || route.mode === 'SHARED') return undefined;
    if (route.mode === 'MIGRATING') throw refusDeRoutage('entreprise-en-maintenance', route.cle);
    return route.cle ? { cle: route.cle } : undefined;
  }

  /** Mode et base d'une entreprise, pour la console (`CA-7`). */
  routeDe(tenantId: string): RouteEntreprise {
    return this.routes.get(tenantId) ?? { mode: 'SHARED', cle: null };
  }

  /**
   * Exécute `fn` dans la base d'une entreprise, hors de toute portée tenant —
   * pour les gestes d'exploitation qui la touchent sans l'ouvrir (fermer ses
   * sessions, compter ses comptes).
   */
  async dansLaBaseDe<T>(tenantId: string, origine: string, fn: () => Promise<T>): Promise<T> {
    await this.assurerFrais();
    const route = this.routeDe(tenantId);
    if (route.mode === 'MIGRATING') throw refusDeRoutage('entreprise-en-maintenance', route.cle);
    return dansLaBase({ cle: route.mode === 'DEDICATED' ? route.cle : null, origine }, fn);
  }

  /**
   * Exécute `fn` une fois par base servie : la partagée, puis chaque dédiée
   * à jour. C'est ce qui rend les tâches de fond transparentes — une tâche qui
   * parcourt « toutes les entreprises » le fait base par base, sans le savoir.
   *
   * Une base non servie est **sautée et dite**, pas tentée : son alerte est
   * déjà partie au chargement, et la tâche reprendra sa part à la passe qui
   * suit sa remise à niveau — elles sont toutes écrites pour rattraper.
   */
  async surChaque<T>(
    origine: string,
    fn: (cle: string | null) => Promise<T>,
  ): Promise<Map<string | null, T>> {
    await this.assurerFrais();
    const resultats = new Map<string | null, T>();
    for (const cle of [null, ...this.clesServies()]) {
      resultats.set(cle, await dansLaBase({ cle, origine }, () => fn(cle)));
    }
    for (const etat of this.etats.values()) {
      if (etat.etat !== 'A_JOUR') {
        logger.warn('Base sautée par une passe', { base: etat.cle, etat: etat.etat, origine });
      }
    }
    return resultats;
  }

  /** `surChaque` pour une tâche : une base qui échoue n'arrête pas les autres. */
  async pourChaque(origine: string, fn: () => Promise<void>): Promise<void> {
    await this.surChaque(origine, async () => {
      try {
        await fn();
      } catch (erreur) {
        logger.error('Échec d’une passe sur une base', {
          origine,
          base: baseEpinglee()?.cle ?? 'partagee',
          error: (erreur as Error).message,
        });
      }
    });
  }

  private clesServies(): string[] {
    return [...this.etats.values()]
      .filter((etat) => etat.etat === 'A_JOUR')
      .map((etat) => etat.cle)
      .sort();
  }

  /** États connus, pour le tableau de suivi (`CA-2`). */
  etatsConnus(): EtatConnu[] {
    return [...this.etats.values()].sort((a, b) => a.cle.localeCompare(b.cle));
  }

  /** Nombre d'entreprises routées vers chaque base dédiée. */
  entreprisesParBase(): Map<string, number> {
    const compte = new Map<string, number>();
    for (const route of this.routes.values()) {
      if (route.cle) compte.set(route.cle, (compte.get(route.cle) ?? 0) + 1);
    }
    return compte;
  }

  get migrationsAttendues(): readonly string[] {
    return this.deps.migrationsAttendues;
  }

  async fermer(): Promise<void> {
    for (const client of this.clients.values()) await this.deps.fermer(client);
    this.clients.clear();
  }
}

/** Clés de base dédiée déclarées dans l'environnement. */
export function clesDeclareesDans(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env)
    .filter((nom) => nom.startsWith(PREFIXE_VARIABLE) && nom === nom.toUpperCase() && env[nom])
    .map((nom) => nom.slice(PREFIXE_VARIABLE.length).toLowerCase())
    .filter((cle) => CLE_BASE_PATTERN.test(cle))
    .sort();
}

/**
 * Migrations connues du code : les dossiers de `prisma/migrations`.
 *
 * Lues sur le disque et non recopiées dans une liste : la liste attendue est
 * exactement ce que `prisma migrate deploy` appliquerait, et une seconde
 * source aurait fini par ne pas en compter autant.
 */
export function migrationsDuDepot(racine: string): string[] {
  const dossier = resolve(racine, 'apps/api/prisma/migrations');
  return readdirSync(dossier, { withFileTypes: true })
    .filter((entree) => entree.isDirectory())
    .map((entree) => entree.name)
    .sort();
}

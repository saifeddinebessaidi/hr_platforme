import { Inject, Injectable, Optional } from '@nestjs/common';
import { createLogger } from '../common/logger/logger';
import type { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('employes');

export type ClientTransactionDossier = Parameters<
  Parameters<PrismaService['db']['$transaction']>[0]
>[0];

/**
 * Jeton d'injection des domaines que le dossier employé concerne (HRP-088).
 *
 * **Un multi-provider**, comme les collecteurs de réaffectation de `HRP-025`
 * et pour la même raison : le module des dossiers n'a pas à connaître la
 * performance, les primes ou les postes. Il dit ce qui est arrivé ; ceux que
 * cela regarde s'abonnent, et le jour où les primes suivront les mutations,
 * leur module déclarera son abonné sans qu'une ligne change ici.
 *
 * Le sens de la dépendance est celui du découpage : `EmployesModule` importe
 * `PerformanceModule`, jamais l'inverse. Un `import` dans l'autre sens aurait
 * fermé le cycle.
 */
export const ABONNES_DOSSIER = Symbol('ABONNES_DOSSIER');

/** Un changement de rattachement hiérarchique (`RG-EVA-07`). */
export interface ChangementDeManager {
  employeId: string;
  ancienManagerId: string | null;
  /** `null` quand la personne perd son manager sans remplaçant (`CA-5`). */
  nouveauManagerId: string | null;
}

/** Le départ effectif d'un employé (`CA-7`). */
export interface DepartDEmploye {
  employeId: string;
}

/**
 * Un dossier **qui naît d'un recrutement** (`HRP-115`, `CA-3`).
 *
 * Diffusé par la création quand elle cite une demande de poste. Le dossier
 * **annonce, il ne rattache pas** : il ne sait pas ce qu'est une demande de
 * poste, et le domaine qui le sait écrit dans la transaction de la création
 * — un dossier créé et non rattaché est l'état qu'on ne rattrape qu'à la
 * main (`HRP-088`, même partage).
 */
export interface EmbaucheDEmploye {
  employeId: string;
  demandePosteId: string;
}

/**
 * Un domaine qui tire les conséquences d'un mouvement de dossier.
 *
 * **Deux temps, et c'est tout l'intérêt de l'interface.** Les écritures se
 * font `…Dans(tx, …)`, dans la transaction du geste qui les cause — une
 * mutation enregistrée dont l'évaluation serait restée chez l'ancien manager
 * décrirait un fait qui n'a pas eu lieu (`HRP-026`). Les notifications, elles,
 * partent **après** par `notifier` : une panne du service de messagerie ne
 * doit pas faire perdre la mutation (`HRP-060`, `HRP-086`, même arbitrage).
 *
 * Les effets voyagent de l'un à l'autre en aller-retour, sans que le
 * diffuseur ait à savoir ce qu'ils contiennent.
 */
export interface AbonneDossier {
  readonly domaine: string;
  managerChangeDans(
    tx: ClientTransactionDossier,
    evenement: ChangementDeManager,
  ): Promise<readonly unknown[]>;
  departDans(tx: ClientTransactionDossier, evenement: DepartDEmploye): Promise<readonly unknown[]>;
  /**
   * `HRP-115`, `CA-3` — un dossier vient d'être créé depuis une demande de
   * poste. Un domaine que cela ne regarde pas rend une liste vide.
   */
  embaucheDans(
    tx: ClientTransactionDossier,
    evenement: EmbaucheDEmploye,
  ): Promise<readonly unknown[]>;
  notifier(effets: readonly unknown[]): Promise<void>;
}

/** Ce qu'un domaine a produit, à lui rendre une fois la transaction close. */
export interface SuiteDeDossier {
  domaine: string;
  effets: readonly unknown[];
}

/**
 * Diffusion des mouvements de dossier aux domaines concernés (HRP-088).
 *
 * **Un service et non trois lignes recopiées à chaque point d'écriture.** Le
 * lien manager a deux auteurs — la modification immédiate (`HRP-039`) et
 * l'effet différé qui l'applique au jour dit (`HRP-043`) — et le départ en a
 * deux aussi : le changement de statut à la main et la tâche quotidienne
 * (`HRP-038`). Quatre endroits, une seule façon de prévenir : recopier
 * l'appel aurait garanti qu'un cinquième l'oublie, ce qui est exactement le
 * défaut que `HRP-025` décrit sur la coupure d'accès.
 *
 * Il ne **décide de rien** : il ne sait ni ce qu'est une évaluation, ni ce
 * qu'il convient d'en faire. C'est l'abonné qui tranche, avec sa règle à lui
 * (`RG-EVA-07` pour la performance).
 */
@Injectable()
export class EvenementsDossierService {
  constructor(
    @Optional()
    @Inject(ABONNES_DOSSIER)
    private readonly abonnes: readonly AbonneDossier[] = [],
  ) {}

  /** `CA-1`, `CA-2`, `CA-4` — le rattachement a changé. */
  async managerChangeDans(
    tx: ClientTransactionDossier,
    evenement: ChangementDeManager,
  ): Promise<readonly SuiteDeDossier[]> {
    return this.diffuser((abonne) => abonne.managerChangeDans(tx, evenement));
  }

  /** `CA-7` — l'évalué a quitté l'entreprise. */
  async departDans(
    tx: ClientTransactionDossier,
    evenement: DepartDEmploye,
  ): Promise<readonly SuiteDeDossier[]> {
    return this.diffuser((abonne) => abonne.departDans(tx, evenement));
  }

  /** `HRP-115`, `CA-3` — le dossier est né d'un recrutement. */
  async embaucheDans(
    tx: ClientTransactionDossier,
    evenement: EmbaucheDEmploye,
  ): Promise<readonly SuiteDeDossier[]> {
    return this.diffuser((abonne) => abonne.embaucheDans(tx, evenement));
  }

  /**
   * Rend ses effets à chaque domaine, **hors transaction**.
   *
   * Un échec d'envoi est journalisé et n'est pas relevé : la transaction est
   * close, le geste a eu lieu, et lever ici ferait répondre en erreur à une
   * modification parfaitement enregistrée (`HRP-055`, même arbitrage sur
   * l'instanciation d'une checklist).
   */
  async notifier(suites: readonly SuiteDeDossier[]): Promise<void> {
    for (const suite of suites) {
      if (suite.effets.length === 0) continue;
      const abonne = this.abonnes.find((candidat) => candidat.domaine === suite.domaine);
      if (!abonne) continue;

      try {
        await abonne.notifier(suite.effets);
      } catch (erreur) {
        logger.error('Échec de notification après un mouvement de dossier', {
          domaine: suite.domaine,
          error: (erreur as Error).message,
        });
      }
    }
  }

  private async diffuser(
    appel: (abonne: AbonneDossier) => Promise<readonly unknown[]>,
  ): Promise<readonly SuiteDeDossier[]> {
    const suites: SuiteDeDossier[] = [];
    for (const abonne of this.abonnes) {
      suites.push({ domaine: abonne.domaine, effets: await appel(abonne) });
    }
    return suites;
  }
}

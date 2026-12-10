import { Injectable } from '@nestjs/common';
import {
  PERMISSIONS,
  resoudreValideur,
  type ResolutionValideur,
  type SourceValideur,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { PrismaService } from '../prisma/prisma.service';
import { DelegationsService } from './delegation.service';
import {
  COMPTES_UTILISABLES,
  PopulationService,
  compteUtilisable,
} from '../workflow/population.service';

/** Source d'API → valeur PostgreSQL. Une table, pas une convention de nom. */
export const SOURCE_VERS_BASE: Readonly<
  Record<SourceValideur, 'MANAGER' | 'DELEGATE' | 'HR' | 'ETAPE'>
> = {
  MANAGER: 'MANAGER',
  DELEGUE: 'DELEGATE',
  RH: 'HR',
  ETAPE: 'ETAPE',
};

/**
 * Statuts de compte capables de recevoir une demande à traiter.
 *
 * Réexporté depuis le moteur de circuits (`HRP-106`) : la définition a quitté
 * ce fichier avec la population de recours, parce qu'elle n'a jamais eu quoi
 * que ce soit de congés.
 */
export { COMPTES_UTILISABLES };

/**
 * Désignation du valideur (HRP-063, `RG-CON-04`).
 *
 * Le service **assemble les candidats, la fonction pure décide** — même
 * partage qu'entre `HierarchyService` et le refus de boucle (`HRP-037`) :
 * ce qui demande la base est ici, ce qui se raisonne est dans
 * `packages/shared/src/conges/valideur.ts`, où une cascade s'éprouve sur un
 * tableau de cas plutôt qu'à travers trois couches.
 *
 * Deux décisions tiennent le reste.
 *
 * **« RH » n'est pas un rôle, c'est un droit à l'échelle de l'entreprise.**
 * Chercher `ROLES.HR_MANAGER` aurait oublié les rôles personnalisés
 * (`HRP-098`) le jour où une entreprise crée le sien ; la population est
 * donc « qui détient `conges.demande.valider` en portée `ENTREPRISE` » — un
 * manager, dont la portée est son équipe, n'en fait pas partie, et c'est
 * exactement la distinction que `RG-CON-04` trace entre les deux échelons.
 *
 * **Un manager sans compte utilisable est un manager absent.** Le désigner
 * laisserait la demande dans une file que personne n'ouvre ; la cascade
 * passe donc à la suite, et la tâche de réaffectation traite le cas où le
 * compte est coupé *après* la soumission (`CA-5`).
 */
@Injectable()
export class ResolveurValideur {
  constructor(
    private readonly prisma: PrismaService,
    private readonly populations: PopulationService,
    private readonly delegations: DelegationsService,
  ) {}

  /**
   * Qui validera la demande de ce dossier.
   *
   * **Hors portée d'autorisation** : le serveur désigne, pas l'appelant. Un
   * salarié en portée `propre` ne voit ni le dossier de son manager ni les
   * attributions de rôles, et la désignation ne doit pas dépendre de ce que
   * le demandeur a le droit de lire.
   */
  async pour(employeId: string): Promise<ResolutionValideur> {
    return runWithoutAuthzScope(async () => {
      const dossier = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: {
          userId: true,
          manager: { select: { userId: true, user: { select: { status: true } } } },
        },
      });

      const manager = dossier?.manager;
      const managerUtilisable = manager?.userId != null && compteUtilisable(manager.user?.status);

      /*
       * `HRP-127`, `RG-CON-04` — « si absent et délégation définie, le
       * remplaçant ». **Une délégation active vaut absence** : le manager l'a
       * déclarée, et c'est la seule absence que le produit connaisse — un
       * congé posé ne dit pas qu'on ne lit plus ses demandes. La date est
       * relue ici, à chaque résolution, et non posée par une tâche.
       *
       * Le délégataire traverse ensuite **le même tamis** que tout candidat
       * (`TST-012`) : s'il est lui-même le demandeur, la cascade passe aux RH
       * plutôt que de revenir au manager qu'on sait absent.
       */
      const remplacant =
        manager?.userId != null ? await this.delegations.remplacantDe(manager.userId) : null;

      return resoudreValideur({
        demandeurUserId: dossier?.userId ?? null,
        managerUserId: remplacant === null && managerUtilisable ? (manager?.userId ?? null) : null,
        delegueUserId: remplacant?.userId ?? null,
        rhUserIds: await this.candidatsRh(),
      });
    });
  }

  /**
   * Les comptes pouvant valider un congé **à l'échelle de l'entreprise**.
   *
   * La requête a quitté ce fichier (`HRP-106`) : « qui détient ce droit en
   * portée entreprise » est la même question pour les congés, les postes et
   * les primes, et deux copies auraient fini par ne pas filtrer les comptes
   * de la même façon. Ce qui reste ici est le seul choix propre aux congés —
   * **quelle** permission définit la population.
   */
  async candidatsRh(): Promise<string[]> {
    return this.populations.detenteursEntreprise(PERMISSIONS.CONGES_DEMANDE_VALIDER);
  }
}

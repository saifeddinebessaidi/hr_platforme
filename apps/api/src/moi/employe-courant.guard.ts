import {
  Injectable,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { CLES_IDENTIFIANT_EMPLOYE, REFUS_MOI } from '@hrp/shared';
import type { Request } from 'express';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('moi');

/** Préfixe de l'espace personnel, hors préfixe d'API. */
export const PREFIXE_MOI = 'moi/';

/**
 * L'identité de l'employé vient de la session, **jamais d'un paramètre**
 * (HRP-068, `RG-SEC-02`, `CA-ESP-02`, `TST-003`).
 *
 * Quatre décisions portent cette garde.
 *
 * **Une garde et non un contrôle par endpoint.** `RG-SEC-02` est une règle de
 * forme : elle doit valoir pour les cinq écrans de Mon espace et pour ceux
 * qu'on ajoutera. Un contrôle posé endpoint par endpoint protège ce à quoi on
 * a pensé — c'est l'argument de `HRP-017` pour la garde d'autorisation, et il
 * vaut ici mot pour mot. Elle ne s'applique qu'au préfixe `moi/`, qu'aucun
 * endpoint RH n'emprunte.
 *
 * **Elle refuse l'identifiant plutôt que de l'ignorer** (`CA-3`). L'ignorer
 * en silence aurait été plus doux et moins sûr : le client qui l'envoie croit
 * qu'il sert, et c'est exactement le malentendu dont `TST-003` cherche à
 * s'assurer qu'il n'existe pas. Le refus est un **403** — « ce n'est pas la
 * bonne porte » — et non un 422, qui dirait que la valeur était mal formée et
 * laisserait croire qu'une autre passerait.
 *
 * **Le refus part en `warn`, pas au journal d'audit.** Une tentative de
 * passage d'identifiant est un incident d'exploitation, pas un acte métier à
 * conserver — même arbitrage qu'un contrôle de congé qui joue (`HRP-061`).
 * Ce qui *est* un acte métier, l'accès d'un opérateur plateforme à une
 * donnée RH, est déjà consigné par la garde d'autorisation (`HRP-022`).
 *
 * **Sans dossier : 404, et l'opérateur n'arrive jamais jusqu'ici** (`CA-4`).
 *
 * `CA-4` nomme son sujet entre parenthèses — « opérateur plateforme » — et
 * demande un 403. Il l'obtient, mais **en amont** : un compte d'exploitation
 * ne détient aucune permission d'un domaine RH, et la garde d'autorisation
 * le refuse avec son entrée au journal d'audit (`HRP-022`). Rien à reprendre
 * ici : le cloisonnement est déjà la bonne réponse, et la dupliquer aurait
 * fait deux endroits où se tromper.
 *
 * Reste le compte d'entreprise qui n'a pas **encore** de dossier — un
 * administrateur purement technique. Celui-là regarde une **donnée absente**
 * et non une porte fermée : **404**, comme `HRP-058` et `HRP-059` l'avaient
 * tranché. En faire un 403 aurait fait d'un refus d'autorisation la réponse
 * à une situation ordinaire, et la suite de sécurité systématique
 * (`HRP-020`) l'aurait lu comme tel.
 *
 * **Le refus est porté par le décorateur, pas par la garde.** Mon
 * espace a deux sortes d'endpoints : ceux qui parlent de *mon dossier* —
 * soldes, décompte, fiche — et ceux qui parlent de *mon compte* — mes
 * tâches, mes notifications, mon contexte. Une tâche de checklist peut être
 * confiée à un rôle que tient un administrateur sans dossier (`HRP-055`), et
 * exiger un dossier de tout Mon espace l'aurait enfermé dehors. La garde
 * résout donc **sans exiger**, et `@EmployeCourant()` exige quand on le lui
 * demande.
 */
@Injectable()
export class EmployeCourantGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const requete = context.switchToHttp().getRequest<RequeteMoi>();
    if (!cheminDeMonEspace(requete)) return true;

    this.refuserUnIdentifiant(requete);
    requete.employeCourantId = await this.resoudre(requete);
    return true;
  }

  /**
   * Le dossier du compte en session, ou `null`.
   *
   * Une lecture indexée par requête de Mon espace : le coût est celui d'un
   * `findFirst` sur `user_id`, et le gain est qu'aucun endpoint n'a plus à
   * se demander comment on résout un dossier — c'est la question à laquelle
   * trois contrôleurs répondaient différemment.
   */
  private async resoudre(requete: RequeteMoi): Promise<string | null> {
    const userId = requete.auth?.userId;
    if (userId === undefined) return null;

    /*
     * Un compte d'exploitation n'a **pas de portée d'entreprise**
     * (`HRP-022`) : l'interroger ferait lever l'extension d'isolation, qui a
     * raison de lever — il n'y a pas d'entreprise dans laquelle chercher. Et
     * il n'a par construction aucun dossier : la question ne se pose pas.
     */
    if (requete.auth?.tenantId == null) return null;

    const dossier = await this.prisma.db.employee.findFirst({
      where: { userId },
      select: { id: true },
    });
    return dossier?.id ?? null;
  }

  /**
   * `CA-3` — un identifiant d'employé dans la requête est un refus.
   *
   * Les trois sources sont regardées — chemin, requête, corps —, parce que
   * les trois sont à la portée de qui ouvre les outils de son navigateur, et
   * que `TST-003` consiste précisément à les essayer.
   */
  private refuserUnIdentifiant(requete: RequeteMoi): void {
    const trouvees = [
      ...clesSuspectes(requete.params),
      ...clesSuspectes(requete.query),
      ...clesSuspectes(requete.body),
    ];
    if (trouvees.length === 0) return;

    logger.warn('Identifiant d’employé refusé sur Mon espace', {
      chemin: requete.path,
      cles: [...new Set(trouvees)],
      userId: requete.auth?.userId ?? null,
    });

    throw ApiException.forbidden('employee id is never accepted under /moi', [
      { field: trouvees[0] ?? 'employeId', rule: REFUS_MOI.IDENTIFIANT_REFUSE },
    ]);
  }
}

/**
 * Le dossier de l'employé connecté.
 *
 * Ne lit **rien de la requête** : la garde a résolu, le décorateur rend. Un
 * décorateur qui irait chercher l'identifiant lui-même aurait pu être posé
 * sur un endpoint que la garde ne couvre pas, et aurait alors rendu ce que le
 * client avait envoyé.
 */
export const EmployeCourant = createParamDecorator(
  (_donnee: unknown, context: ExecutionContext) => {
    const requete = context.switchToHttp().getRequest<RequeteMoi>();
    const employeId = requete.employeCourantId;

    if (typeof employeId === 'string') return employeId;

    /*
     * `undefined` : la garde n'a pas tourné, donc l'endpoint est **hors
     * `moi/`** et a pris ce décorateur par mégarde. Un 403 explicite vaut
     * mieux que `undefined` propagé jusqu'à une requête Prisma, qui aurait
     * rendu les données de quelqu'un.
     */
    if (employeId === undefined) {
      throw ApiException.forbidden('employee id is resolved under /moi only', [
        { field: 'employeId', rule: REFUS_MOI.SANS_DOSSIER },
      ]);
    }

    /*
     * `null` : compte d'entreprise sans dossier. **404 et non 403** — un
     * administrateur purement technique n'a pas de solde, c'est une donnée
     * absente et non un droit refusé (`HRP-058`).
     */
    throw ApiException.notFound('employe');
  },
);

/** La requête, augmentée de ce que la garde y dépose. */
interface RequeteMoi extends Request {
  /** `null` : le compte n'a pas de dossier. `undefined` : la garde n'a pas tourné. */
  employeCourantId?: string | null;
}

/**
 * Le chemin relève-t-il de Mon espace ?
 *
 * Sur le **chemin brut** et non sur le contrôleur : un endpoint ajouté
 * demain sous `moi/` est couvert sans que personne pense à le marquer, ce qui
 * est tout l'objet d'une garde globale.
 */
export function cheminDeMonEspace(requete: Pick<Request, 'path'>): boolean {
  const segments = requete.path.split('/').filter(Boolean);
  // `/api/v1/moi/...` → on cherche le segment `moi`, quel que soit le préfixe.
  return segments.includes(PREFIXE_MOI.replace('/', ''));
}

/** Les clés d'un objet qui désignent un employé. */
function clesSuspectes(source: unknown): string[] {
  if (typeof source !== 'object' || source === null) return [];
  return Object.keys(source as Record<string, unknown>).filter((cle) =>
    (CLES_IDENTIFIANT_EMPLOYE as readonly string[]).includes(cle),
  );
}

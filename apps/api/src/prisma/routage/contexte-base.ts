import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Base épinglée (`HRP-136`).
 *
 * Une **seconde** portée, à côté de celle du tenant (`HRP-011`), et non un
 * champ de plus sur elle : la portée tenant répond à « quelle entreprise »,
 * celle-ci à « quelle base ». Les garder séparées permet à un
 * `runWithoutTenant` imbriqué — une tâche qui parcourt toutes les entreprises
 * — de rester dans la base de sa passe sans le savoir : il ouvre une nouvelle
 * portée tenant, il ne touche pas à celle-ci.
 *
 * Deux sources l'ouvrent, et deux seulement :
 *  • le middleware de routage, depuis l'entreprise que nomme la requête ;
 *  • une passe de tâche de fond, une fois par base (`RouteurBases.pourChaque`).
 */
export interface BaseEpinglee {
  /** Nulle pour la base partagée. */
  cle: string | null;
  /** D'où vient l'épinglage, pour les journaux. */
  origine: string;
}

const stockage = new AsyncLocalStorage<BaseEpinglee>();

/**
 * Exécute `callback` épinglé sur une base, **et attend son résultat à
 * l'intérieur** — même raison que `runWithTenant` : une promesse Prisma est
 * paresseuse, et la requête partirait sinon hors de la portée.
 */
export function dansLaBase<T>(base: BaseEpinglee, callback: () => T): T {
  return stockage.run(base, () => {
    const resultat: unknown = callback();
    if (
      typeof resultat === 'object' &&
      resultat !== null &&
      typeof (resultat as PromiseLike<unknown>).then === 'function'
    ) {
      return (async () => await (resultat as PromiseLike<unknown>))() as T;
    }
    return resultat as T;
  });
}

/** Base épinglée, ou `undefined` si personne n'a épinglé. */
export function baseEpinglee(): BaseEpinglee | undefined {
  return stockage.getStore();
}

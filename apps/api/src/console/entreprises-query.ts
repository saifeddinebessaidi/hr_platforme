import type { TenantStatus } from '@hrp/shared';

/**
 * Construction de la requête de recherche de la console (HRP-019, CA-3).
 *
 * Écrit comme une **fonction pure**, pour la même raison que `tenant-scope.ts`
 * et `scope-condition.ts` : un filtre de recherche doit pouvoir s'éprouver
 * terme par terme, sans base ni serveur. C'est aussi ce qui garantit que le
 * compteur affiché et la page affichée sortent du **même** `where` — un total
 * calculé avec un filtre légèrement différent est un bug qu'on ne voit qu'une
 * fois le client au téléphone.
 */

export interface FiltreEntreprises {
  /** Terme libre : nom **ou** identifiant légal. */
  recherche?: string | undefined;
  statut?: TenantStatus | undefined;
}

/** Fragment `where` Prisma. Typé largement : ce fichier ne dépend pas du client. */
export type WhereEntreprises = Record<string, unknown>;

/**
 * Traduit le filtre en clause `where`.
 *
 * La recherche est insensible à la casse et aux accents du côté de la casse
 * seulement — `mode: 'insensitive'` est une comparaison Prisma paramétrée, pas
 * une concaténation : le terme ne peut pas s'échapper vers du SQL.
 *
 * Un terme vide ou blanc ne produit **aucune** clause plutôt qu'une clause qui
 * ne correspond à rien : effacer le champ de recherche doit rendre la liste
 * entière, pas une page vide.
 */
export function whereEntreprises(filtre: FiltreEntreprises): WhereEntreprises {
  const where: WhereEntreprises = {};

  const terme = filtre.recherche?.trim();
  if (terme) {
    where['OR'] = [
      { name: { contains: terme, mode: 'insensitive' } },
      { legalId: { contains: terme, mode: 'insensitive' } },
    ];
  }

  if (filtre.statut) {
    where['status'] = filtre.statut;
  }

  return where;
}

/**
 * Ordre d'affichage : par nom, puis par identifiant.
 *
 * Le second critère n'est pas cosmétique. Deux entreprises homonymes — un
 * doublon que `HRP-020` autorise sur confirmation — sortiraient sinon dans un
 * ordre que PostgreSQL ne garantit pas d'une requête à l'autre, et la même
 * ligne pourrait apparaître sur deux pages, ou sur aucune.
 */
export const ORDRE_ENTREPRISES = [{ name: 'asc' }, { id: 'asc' }] as const;

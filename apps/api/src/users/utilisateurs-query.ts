import type { UserStatut } from '@hrp/shared';

/**
 * Construction de la requête de l'écran d'administration (HRP-024, CA-1).
 *
 * Fonction pure, pour la même raison que `entreprises-query.ts` : un filtre
 * doit pouvoir s'éprouver terme par terme sans base, et le compteur affiché
 * comme la page affichée doivent sortir du **même** `where` — un total calculé
 * avec un filtre légèrement différent est un écart qu'on ne voit qu'une fois
 * l'administrateur au téléphone.
 */

export interface FiltreUtilisateurs {
  /** Terme libre, sur l'adresse. */
  recherche?: string | undefined;
  statut?: UserStatut | undefined;
  /** Code de rôle détenu, portée indifférente. */
  role?: string | undefined;
}

/** Fragment `where` Prisma. Typé largement : ce fichier ne dépend pas du client. */
export type WhereUtilisateurs = Record<string, unknown>;

/**
 * Traduit le filtre en clause `where`.
 *
 * Le tenant n'y figure pas : l'extension d'isolation l'ajoute (`HRP-011`), et
 * l'écrire ici serait le genre de duplication qui finit par diverger.
 *
 * `mode: 'insensitive'` est une comparaison Prisma paramétrée, pas une
 * concaténation : le terme ne peut pas s'échapper vers du SQL.
 */
export function whereUtilisateurs(filtre: FiltreUtilisateurs): WhereUtilisateurs {
  const where: WhereUtilisateurs = {};

  const terme = filtre.recherche?.trim();
  if (terme) {
    where['email'] = { contains: terme, mode: 'insensitive' };
  }

  if (filtre.statut) {
    where['status'] = filtre.statut;
  }

  if (filtre.role) {
    // `some` et non `every` : un compte cumule des rôles, et filtrer par
    // « Manager » doit rendre les comptes qui le sont **aussi**.
    where['roleAssignments'] = { some: { role: { code: filtre.role } } };
  }

  return where;
}

/**
 * Ordre d'affichage : par adresse, puis par identifiant.
 *
 * Le second critère n'est pas cosmétique : l'unicité porte sur
 * `(tenant_id, email)`, mais la pagination compare des lignes d'une même
 * entreprise, et deux adresses égales ne peuvent pas y coexister. Il reste là
 * comme départage stable — sans lui, PostgreSQL ne garantit rien d'une requête
 * à l'autre, et la même ligne pourrait paraître sur deux pages, ou sur aucune.
 */
export const ORDRE_UTILISATEURS = [{ email: 'asc' }, { id: 'asc' }] as const;

import { normaliserPourRecherche, type AnnuaireQuery } from '@hrp/shared';

/**
 * Construction de la requête d'annuaire (HRP-041, CA-1).
 *
 * Fonction pure, pour la raison qui vaut déjà pour `utilisateurs-query.ts` :
 * un filtre doit s'éprouver terme par terme sans base, et le **compteur
 * affiché comme la page affichée sortent du même `where`** — un total calculé
 * avec un filtre légèrement différent est un écart qu'on ne voit qu'une fois
 * l'utilisateur au téléphone.
 */

/** Fragment `where` Prisma. Typé largement : ce fichier ne dépend pas du client. */
export type WhereAnnuaire = Record<string, unknown>;

/** Statut terminal, recopié ici pour que la fonction reste sans dépendance. */
const PARTI = 'LEFT';

/**
 * Traduit les filtres en clause `where`.
 *
 * Le tenant n'y figure pas : l'extension d'isolation l'ajoute (`HRP-011`).
 *
 * La recherche porte sur `search_text`, que le déclencheur tient à jour en
 * minuscules et sans accents ; le terme reçoit **la même normalisation**
 * (`normaliserPourRecherche`) avant comparaison. Les deux côtés de l'égalité
 * passent donc par la même définition — c'est ce qui fait que « Benoît »
 * trouve « Benoit », et l'inverse (`CA-3`).
 *
 * `contains` est une comparaison Prisma paramétrée, pas une concaténation :
 * le terme ne peut pas s'échapper vers du SQL.
 */
export function whereAnnuaire(filtre: AnnuaireQuery): WhereAnnuaire {
  // `CA-4` — les partis ne figurent pas à l'annuaire. Sans filtre de statut
  // pour les retrouver : un annuaire qui propose des personnes sorties fait
  // écrire des courriels à des adresses fermées, et savoir qui est en préavis
  // est exactement le statut détaillé que `CA-2` refuse de divulguer.
  const where: WhereAnnuaire = { status: { not: PARTI } };

  const terme = normaliserPourRecherche(filtre.recherche ?? '');
  if (terme.length > 0) {
    where['searchText'] = { contains: terme };
  }

  if (filtre.departementId) where['departmentId'] = filtre.departementId;
  if (filtre.siteId) where['siteId'] = filtre.siteId;
  if (filtre.managerId) where['managerId'] = filtre.managerId;

  return where;
}

/**
 * Ordre d'affichage.
 *
 * Toujours terminé par `id`, et ce n'est pas cosmétique : deux homonymes
 * existent, et sans départage stable PostgreSQL ne garantit rien d'une requête
 * à l'autre — la même personne pourrait paraître sur deux pages, ou sur
 * aucune.
 */
export function ordreAnnuaire(
  tri: AnnuaireQuery['tri'],
  sens: AnnuaireQuery['sens'],
): Record<string, string>[] {
  const colonnes: Record<AnnuaireQuery['tri'], string[]> = {
    nom: ['lastName', 'firstName'],
    prenom: ['firstName', 'lastName'],
    poste: ['jobTitle', 'lastName'],
  };

  return [...colonnes[tri].map((colonne) => ({ [colonne]: sens })), { id: 'asc' }];
}

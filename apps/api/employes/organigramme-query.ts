import { normaliserPourRecherche, type OrganigrammeQuery } from '@hrp/shared';
import { whereAnnuaire, type WhereAnnuaire } from './annuaire-query';

/**
 * Construction de la requête d'organigramme (HRP-049, CA-1 et CA-2).
 *
 * Elle **part de celle de l'annuaire** (`RG-ORG-02` : même source, même
 * contrôle d'accès) et n'ajoute que ce que la structure demande — le poste et
 * le statut. Réécrire un second `where` aurait fait deux définitions de « qui
 * figure dans l'organisation », et elles auraient fini par différer sur les
 * partis.
 *
 * Fonction pure : le compteur affiché comme la page affichée sortent du même
 * `where`, et cela doit pouvoir s'éprouver terme par terme.
 */
export function whereOrganigramme(filtre: OrganigrammeQuery): WhereAnnuaire {
  const where = whereAnnuaire({
    page: filtre.page,
    pageSize: filtre.pageSize,
    tri: 'nom',
    sens: 'asc',
    ...(filtre.recherche === undefined ? {} : { recherche: filtre.recherche }),
    ...(filtre.departementId === undefined ? {} : { departementId: filtre.departementId }),
    ...(filtre.siteId === undefined ? {} : { siteId: filtre.siteId }),
    ...(filtre.managerId === undefined ? {} : { managerId: filtre.managerId }),
  });

  // `CA-3` — le statut demandé **remplace** le masquage par défaut des
  // partis : c'est le seul moyen de les retrouver, et il est explicite.
  if (filtre.statut !== undefined) where['status'] = filtre.statut;

  const poste = normaliserPourRecherche(filtre.poste ?? '');
  if (poste.length > 0) {
    // Les intitulés sont du texte libre : la comparaison est en sous-chaîne,
    // insensible à la casse, comme la recherche de l'annuaire.
    where['jobTitle'] = { contains: filtre.poste?.trim(), mode: 'insensitive' };
  }

  return where;
}

/**
 * Ordre d'affichage.
 *
 * Terminé par `id`, comme partout : sans départage stable, deux homonymes
 * peuvent paraître sur deux pages, ou sur aucune.
 */
export function ordreOrganigramme(
  tri: OrganigrammeQuery['tri'],
  sens: OrganigrammeQuery['sens'],
): Record<string, string>[] {
  const colonnes: Record<OrganigrammeQuery['tri'], string[]> = {
    nom: ['lastName', 'firstName'],
    poste: ['jobTitle', 'lastName'],
    statut: ['status', 'lastName'],
  };

  return [...colonnes[tri].map((colonne) => ({ [colonne]: sens })), { id: 'asc' }];
}

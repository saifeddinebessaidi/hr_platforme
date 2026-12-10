import { PERMISSIONS, grantedScope } from '@hrp/shared';
import type { Request } from 'express';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * « Qui cite cette ligne ? » — outillage commun aux entités de référence de
 * l'entreprise (HRP-033, HRP-035).
 *
 * Sites, départements, grades et champs personnalisés partagent une règle :
 * **rien ne se supprime dès que c'est cité**, cela s'archive. Le comptage est
 * écrit ici une seule fois, parce qu'une seconde copie finirait par diverger
 * — exactement ce que `HRP-033` dit du refus de boucle que `HRP-037`
 * réutilisera.
 */

/** Une colonne qui cite une entité de référence. */
export interface TableCitante {
  table: string;
  column: string;
}

/**
 * Échappe un identifiant SQL.
 *
 * Les valeurs viennent d'une constante du code, jamais d'une requête — mais
 * une interpolation non vérifiée dans du SQL reste une interpolation non
 * vérifiée, et la prochaine personne à toucher ce fichier n'aura pas
 * forcément cette constante en tête.
 */
export function identifiantSql(nom: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(nom)) {
    throw new Error(`Identifiant SQL invalide : « ${nom} »`);
  }
  return `"${nom}"`;
}

/** La table citante existe-t-elle déjà ? Plusieurs n'arrivent qu'avec `HRP-036`. */
export async function tableExiste(prisma: PrismaService, table: string): Promise<boolean> {
  const lignes = await prisma.db.$queryRawUnsafe<{ existe: boolean }[]>(
    'SELECT to_regclass($1) IS NOT NULL AS existe',
    `public.${table}`,
  );
  return lignes[0]?.existe === true;
}

/**
 * Compte les lignes qui citent l'entité.
 *
 * **En SQL brut**, pour la même raison que `HierarchyService` : la table
 * visée n'existe pas toujours encore, et la décrire évite de faire dépendre
 * une règle d'intégrité d'un modèle Prisma qui n'est pas écrit. Conséquence à
 * ne pas perdre de vue — le SQL brut traverse l'extension d'isolation sans
 * être filtré : le `tenant_id` est donc posé **à la main**, et il vient du
 * contexte, jamais d'un paramètre d'appel.
 */
export async function compterCitations(
  prisma: PrismaService,
  sources: readonly TableCitante[],
  id: string,
): Promise<number> {
  const tenantId = requireTenantId();
  let total = 0;

  for (const source of sources) {
    if (!(await tableExiste(prisma, source.table))) continue;

    const lignes = await prisma.db.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM ${identifiantSql(source.table)}
        WHERE ${identifiantSql('tenant_id')} = $1::uuid AND ${identifiantSql(source.column)} = $2::uuid`,
      tenantId,
      id,
    );
    total += Number(lignes[0]?.n ?? 0);
  }

  return total;
}

/** Refuse la suppression dès qu'une ligne cite l'entité (`HRP-033`, CA-2). */
export async function refuserSiCite(
  prisma: PrismaService,
  nom: string,
  sources: readonly TableCitante[],
  id: string,
  regle: string,
): Promise<void> {
  const citations = await compterCitations(prisma, sources, id);
  if (citations === 0) return;

  throw ApiException.conflict(
    `${nom} ${id} is referenced by ${citations} record(s) and can only be archived`,
    [{ field: 'id', rule: regle, params: { citations } }],
  );
}

/**
 * Le demandeur peut-il lire un champ personnalisé marqué sensible (`HRP-035`,
 * CA-5) ?
 *
 * Lu sur les droits effectifs de la requête et non sur un rôle : un rôle
 * personnalisé (`HRP-098`) à qui l'entreprise accorde la permission doit voir
 * le champ sans que personne ne touche à ce fichier.
 */
export function peutLireChampSensible(request: Request): boolean {
  const droits = request.auth?.rights;
  return (
    droits !== undefined &&
    grantedScope(droits, PERMISSIONS.EMPLOYES_CHAMP_SENSIBLE_CONSULTER) !== undefined
  );
}

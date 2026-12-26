import { PREFIXES_CODE, prochainCode, type NatureCode } from '@hrp/shared';
import { requireTenantId } from './tenant/tenant-context';

/**
 * Attribution des codes : `SITE-001`, `DEP-002`, `EMP-014`…
 *
 * Le code est **calculé et écrit dans la même transaction**, derrière un
 * verrou par entreprise et par série : deux créations simultanées liraient
 * sinon le même dernier rang. L'aperçu que l'écran affiche avant la création
 * passe par la même fonction, sans verrou — il annonce, il ne réserve pas.
 */
interface ClientVerrou {
  $executeRawUnsafe(requete: string, ...valeurs: unknown[]): Promise<number>;
}

export async function attribuerCode(
  tx: unknown,
  nature: NatureCode,
  lireLesCodes: (prefixe: string) => Promise<readonly string[]>,
): Promise<string> {
  const prefixe = PREFIXES_CODE[nature];
  await (tx as ClientVerrou).$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended('hrp:code:' || $1::text || ':' || $2::text, 0))`,
    requireTenantId(),
    prefixe,
  );
  return prochainCode(prefixe, await lireLesCodes(prefixe));
}

export async function annoncerCode(
  nature: NatureCode,
  lireLesCodes: (prefixe: string) => Promise<readonly string[]>,
): Promise<string> {
  const prefixe = PREFIXES_CODE[nature];
  return prochainCode(prefixe, await lireLesCodes(prefixe));
}

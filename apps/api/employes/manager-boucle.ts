import { PROFONDEUR_MAX, cheminDeBoucle, tableDesParents } from '../common/hierarchie';

/**
 * Refus d'une relation hiérarchique circulaire (HRP-037, `RG-EMP-02`).
 *
 * Une boucle dans `manager_id` rend l'arbre de l'organigramme infini
 * (`HRP-050`) et laisse une évaluation sans évaluateur (`EP-05`). Elle se
 * refuse donc **à l'écriture**, et non à l'affichage.
 *
 * Deux moitiés, et chacune fait ce qu'elle sait faire :
 *
 *  • **la base remonte la chaîne** — une requête récursive depuis le manager
 *    proposé, dans la transaction d'écriture. Charger les liens de toute
 *    l'entreprise pour n'en lire que dix tiendrait jusqu'au millier
 *    d'employés et plus après (`NFR-PER-02`) ;
 *  • **la fonction pure décide** — `cheminDeBoucle`, la même qui refuse les
 *    boucles de départements depuis `HRP-033`. Une seconde détection écrite
 *    ici finirait par diverger de la première, et c'est précisément ce que
 *    `HRP-033` annonçait vouloir éviter.
 *
 * La requête s'arrête d'elle-même à `PROFONDEUR_MAX` : les données peuvent
 * déjà porter une boucle qu'un import ou une migration auraient laissée, et
 * la vérification ne doit pas être ce qui fait tourner le serveur en rond.
 */

/** Le minimum que ce module attend d'un client de transaction. */
export interface ClientSql {
  $queryRawUnsafe<T = unknown>(requete: string, ...parametres: unknown[]): Promise<T>;
  $executeRawUnsafe(requete: string, ...parametres: unknown[]): Promise<number>;
}

export interface Verdict {
  /** Chemin de la boucle, du manager proposé jusqu'à l'employé. `null` : pas de boucle. */
  chemin: string[] | null;
  /** La chaîne dépasse `PROFONDEUR_MAX` : donnée anormale, à refuser aussi. */
  tronquee: boolean;
}

/**
 * Verrou de sérialisation des changements de manager, par entreprise (`CA-5`).
 *
 * Sans lui, deux modifications concurrentes lisent chacune une chaîne où
 * l'autre n'a pas encore écrit, concluent toutes deux à l'absence de boucle,
 * et la referment ensemble — le cas que `CA-5` décrit exactement.
 *
 * Un verrou **consultatif de transaction** et non un `SELECT … FOR UPDATE` sur
 * la chaîne : les deux modifications concurrentes peuvent porter sur des
 * branches disjointes qui ne se rejoignent qu'une fois toutes deux écrites.
 * Verrouiller les lignes lues ne couvrirait donc pas le cas. Il est tenu
 * jusqu'à la fin de la transaction, et ne sérialise que les réorganisations
 * d'une même entreprise — jamais une lecture, jamais une autre entreprise.
 */
export async function verrouillerLaHierarchie(tx: ClientSql, tenantId: string): Promise<void> {
  // `hashtextextended` plutôt que `hashtext` : un verrou consultatif se
  // désigne par un entier, et deux entreprises qui partageraient un hachage
  // 32 bits s'attendraient mutuellement sans raison. Le préfixe distingue ce
  // verrou de tout autre usage futur de `pg_advisory_xact_lock`.
  await tx.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended('hrp:manager:' || $1::text, 0))`,
    tenantId,
  );
}

/**
 * `nouveauManagerId` deviendrait-il le manager de `employeId` en refermant la
 * hiérarchie sur elle-même ?
 *
 * `parents` est lu **dans la transaction** : c'est l'état sur lequel
 * l'écriture va se poser, pas celui d'une lecture antérieure.
 */
export async function verifierBoucleManager(
  tx: ClientSql,
  tenantId: string,
  employeId: string,
  nouveauManagerId: string | null,
): Promise<Verdict> {
  if (nouveauManagerId === null) return { chemin: null, tronquee: false };
  if (nouveauManagerId === employeId) return { chemin: [employeId], tronquee: false };

  const lignes = await tx.$queryRawUnsafe<{ id: string; parentId: string | null }[]>(
    `WITH RECURSIVE chaine AS (
       SELECT "id", "manager_id", 1 AS profondeur
         FROM "employee"
        WHERE "tenant_id" = $1::uuid AND "id" = $2::uuid
       UNION ALL
       SELECT e."id", e."manager_id", c.profondeur + 1
         FROM "employee" e
         JOIN chaine c ON e."id" = c."manager_id"
        WHERE e."tenant_id" = $1::uuid AND c.profondeur <= $3::int
     )
     SELECT "id" AS "id", "manager_id" AS "parentId" FROM chaine`,
    tenantId,
    nouveauManagerId,
    PROFONDEUR_MAX,
  );

  // `UNION ALL` et non `UNION` : la borne de profondeur fait déjà l'arrêt, et
  // `UNION` masquerait une boucle déjà présente en données en dédoublonnant
  // ses nœuds — on veut au contraire que `cheminDeBoucle` la voie.
  return cheminDeBoucle(tableDesParents(lignes), employeId, nouveauManagerId);
}

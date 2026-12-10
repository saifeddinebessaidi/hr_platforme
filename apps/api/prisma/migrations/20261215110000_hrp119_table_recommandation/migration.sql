-- HRP-119 — la table des recommandations porte **un seul nom**.
--
-- `HRP-117` comptait l'usage d'une politique sur `recommandation_prime`,
-- quand `HRP-087` (`SOURCES_IMPACT_REOUVERTURE`) et la spécification de
-- `HRP-120` nommaient `bonus_recommendation`. Deux noms pour la même table
-- à naître, et un `to_regclass` ouvert par construction : le verrou
-- d'immuabilité de `HRP-117` n'aurait **jamais** joué le jour où la table
-- serait créée — sans bruit, sans échec, et sans que rien le signale. Une
-- politique de primes aurait continué de se modifier sous les
-- recommandations qu'elle a produites, ce que `CA-4` existe pour empêcher.
--
-- C'est exactement la divergence que « décrire une table avant qu'elle
-- existe » doit éviter, et elle s'était produite entre deux tickets. Le nom
-- est désormais déclaré **une fois** côté TypeScript
-- (`TABLE_RECOMMANDATION_PRIME`), et c'est lui que la fonction reprend ici.

CREATE OR REPLACE FUNCTION hrp_politique_prime_utilisee(politique UUID)
RETURNS BIGINT AS $$
DECLARE
  total BIGINT;
BEGIN
  -- La table des recommandations n'existe pas encore (`HRP-120`). La décrire
  -- avant qu'elle existe évite d'avoir à revenir ici le jour où elle naît.
  IF to_regclass('public.bonus_recommendation') IS NULL THEN
    RETURN 0;
  END IF;

  EXECUTE 'SELECT count(*) FROM public.bonus_recommendation WHERE policy_id = $1'
    INTO total USING politique;
  RETURN total;
END;
$$ LANGUAGE plpgsql;

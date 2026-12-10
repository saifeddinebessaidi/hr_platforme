-- HRP-123 — séparation des tâches sur le circuit de primes (`RG-PRI-03`).
--
-- `HRP-122` tenait en base la première moitié de la règle : nul ne traite sa
-- propre prime. Ce ticket y ajoute la seconde — **un même compte ne cumule
-- pas deux étapes du même dossier** —, vérifiée **sur l'historique** et non
-- sur les rôles : dans une PME, le même compte est Manager, Responsable RH et
-- Approbateur Finance, et un contrôle par rôle n'aurait rien séparé.
--
-- Posée en base parce qu'une séparation des tâches qui ne tient que dans une
-- couche applicative n'en est pas une (`HRP-063`, `HRP-106`, `CA-5`).
--
-- La règle porte sur le **cycle en cours** — depuis la dernière soumission :
-- une prime renvoyée au manager puis resoumise recommence un circuit. Et **la
-- même étape n'est pas une autre étape** : un lot renvoyé par la Finance
-- revient au valideur RH qui l'avait accordé, et c'est lui qui le reprend. Un
-- renvoi n'est pas une étape franchie — il n'a rien accordé.

CREATE OR REPLACE FUNCTION hrp_circuit_prime_separation() RETURNS trigger AS $$
DECLARE
  entreprise uuid;
  titulaire uuid;
  auteur uuid;
  debut_cycle timestamp(3);
BEGIN
  SELECT r."tenant_id", e."user_id", r."recommender_user_id"
    INTO entreprise, titulaire, auteur
    FROM "bonus_recommendation" r
    JOIN "employee" e ON e."id" = r."employee_id"
   WHERE r."id" = NEW."recommendation_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HRP-122 : geste de circuit sur une prime inconnue'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF entreprise IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'HRP-122 : geste de circuit rattaché à une autre entreprise que sa prime'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."actor_user_id" IS NOT NULL AND titulaire IS NOT NULL
     AND NEW."actor_user_id" = titulaire THEN
    RAISE EXCEPTION 'HRP-122 (RG-PRI-03) : nul ne traite sa propre prime'
      USING ERRCODE = '42501';
  END IF;

  -- La soumission est la première étape : elle n'a rien à cumuler.
  IF NEW."action" = 'SOUMISE' OR NEW."actor_user_id" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."actor_user_id" = auteur THEN
    RAISE EXCEPTION 'HRP-123 (RG-PRI-03) : l''auteur de la recommandation ne la traite pas'
      USING ERRCODE = '42501';
  END IF;

  SELECT max(c."created_at") INTO debut_cycle
    FROM "circuit_prime" c
   WHERE c."recommendation_id" = NEW."recommendation_id"
     AND c."action" = 'SOUMISE';

  PERFORM 1
     FROM "circuit_prime" c
    WHERE c."recommendation_id" = NEW."recommendation_id"
      AND (debut_cycle IS NULL OR c."created_at" >= debut_cycle)
      AND c."actor_user_id" = NEW."actor_user_id"
      AND (c."action" = 'SOUMISE'
           OR (c."action" = 'ACCORDEE' AND c."position" IS DISTINCT FROM NEW."position"));
  IF FOUND THEN
    RAISE EXCEPTION 'HRP-123 (RG-PRI-03) : un même compte ne traite pas deux étapes du même dossier'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

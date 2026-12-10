-- HRP-121 — planification des primes (`REW-PLN-001`, `EXI-PRI-03`).
--
-- Deux changements, et le second **corrige** `HRP-120`.
--
-- **Le seuil de justification est porté par la politique** (`CA-2`) : c'est
-- elle qui dit ce qu'est un écart acceptable, comme elle dit la base et le
-- plafond. La campagne aurait été le mauvais porteur — `HRP-093` y avait mis
-- les seuils de rappel parce que c'est elle qui a une échéance ; ici c'est la
-- politique qui a une doctrine.
--
-- **`CA-2` relâche la règle de `HRP-120`, et la base doit suivre.** Hier,
-- *tout* écart à la suggestion devait être motivé, et un `CHECK` le tenait.
-- Le ticket demande une **tolérance configurable** : en deçà du seuil, le
-- produit n'exige plus un mot. Or le seuil vit sur la politique, et une
-- contrainte `CHECK` ne lit pas une autre table — la règle complète passe
-- donc au service, qui la pose avec la politique sous les yeux.
--
-- Ce que la base **peut** tenir seule, elle le garde : **sans suggestion, la
-- justification reste obligatoire**. C'est le cas limite de l'écart, celui
-- que `CA-6` nomme — un dossier sans évaluation finalisée —, et il ne dépend
-- d'aucun seuil : il n'y a rien à dépasser quand il n'y a rien à égaler.

ALTER TABLE "politique_prime"
    ADD COLUMN "justification_threshold_hundredths" INTEGER NOT NULL DEFAULT 2000;

ALTER TABLE "politique_prime"
    ADD CONSTRAINT "politique_prime_seuil_justification"
    CHECK ("justification_threshold_hundredths" BETWEEN 0 AND 10000);

ALTER TABLE "bonus_recommendation"
    DROP CONSTRAINT "bonus_recommendation_ecart_justifie";

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_saisie_sans_calcul_justifiee"
    CHECK (
      "amount_cents" IS NULL
      OR "suggested_amount_cents" IS NOT NULL
      OR length(btrim(COALESCE("justification", ''))) >= 20
    );

-- Le seuil fait partie de ce qu'une politique **en service** ne réécrit plus
-- (`HRP-117`) : changer la tolérance sous des recommandations déjà motivées
-- rendrait illisible pourquoi l'une porte un mot et l'autre non. La colonne
-- rejoint donc la liste **nommée** du déclencheur — une colonne ajoutée hors
-- de cette liste deviendrait modifiable d'office (`HRP-080`, `HRP-109`).
CREATE OR REPLACE FUNCTION hrp_politique_prime_figee()
RETURNS TRIGGER AS $$
BEGIN
  IF hrp_politique_prime_utilisee(OLD."id") = 0 THEN
    RETURN NEW;
  END IF;

  IF ROW(NEW."name", NEW."lineage_id", NEW."version",
         NEW."eligible_department_ids", NEW."eligible_grade_ids",
         NEW."eligible_site_ids", NEW."min_tenure_months",
         NEW."eligible_statuses", NEW."base", NEW."fixed_amount_cents",
         NEW."target_rate_hundredths", NEW."cap_kind", NEW."cap_value",
         NEW."justification_threshold_hundredths")
     IS NOT DISTINCT FROM
     ROW(OLD."name", OLD."lineage_id", OLD."version",
         OLD."eligible_department_ids", OLD."eligible_grade_ids",
         OLD."eligible_site_ids", OLD."min_tenure_months",
         OLD."eligible_statuses", OLD."base", OLD."fixed_amount_cents",
         OLD."target_rate_hundredths", OLD."cap_kind", OLD."cap_value",
         OLD."justification_threshold_hundredths")
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'HRP-117 (CA-4) : une politique de primes déjà utilisée ne se modifie plus ; créez-en une version'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

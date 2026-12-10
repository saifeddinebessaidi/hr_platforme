-- HRP-125 — Historique, export et versement des primes (`EXI-PRI-05`).
--
-- Pas de paie : la plateforme ne verse rien. `VERSEE` déclare un fait
-- survenu ailleurs, et ces colonnes en portent la date (le fait) et la
-- saisie (le geste).

ALTER TABLE "bonus_recommendation"
    ADD COLUMN "paid_on" DATE,
    ADD COLUMN "payment_confirmed_at" TIMESTAMP(3),
    ADD COLUMN "payment_confirmed_by_user_id" UUID;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_payment_confirmed_by_user_id_fkey"
    FOREIGN KEY ("payment_confirmed_by_user_id") REFERENCES "app_user"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- `CA-2`, `CA-3` — « versée » **si et seulement si** une date de versement
-- est déclarée : une prime autorisée ne peut pas porter de date, une prime
-- versée ne peut pas en manquer. La date ne précède pas l'autorisation.
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_versement_date"
    CHECK (("status" = 'VERSEE') = ("paid_on" IS NOT NULL)),
    ADD CONSTRAINT "bonus_recommendation_versement_saisi"
    CHECK (("paid_on" IS NULL) = ("payment_confirmed_at" IS NULL)),
    ADD CONSTRAINT "bonus_recommendation_versement_apres_autorisation"
    CHECK ("paid_on" IS NULL OR "paid_on" >= "authorized_at"::date);

-- `CA-4` — fermé par défaut.
ALTER TABLE "tenant"
    ADD COLUMN "bonus_visible_to_employee" BOOLEAN NOT NULL DEFAULT false;

-- `CA-8` — la table des pas de `HRP-122` gagne **un** pas en arrière :
-- `VERSEE → AUTORISEE`, l'annulation d'une confirmation saisie par erreur.
-- Le reste est inchangé ; la liste des colonnes figées reste nommée, et les
-- colonnes du versement n'y entrent pas — ce sont elles qu'on écrit.
CREATE OR REPLACE FUNCTION hrp_recommandation_prime_circuit() RETURNS trigger AS $$
DECLARE
  tenant_circuit uuid;
  domaine_circuit text;
BEGIN
  IF OLD."status" <> 'BROUILLON'
     AND ROW(NEW."campaign_id", NEW."employee_id", NEW."policy_id", NEW."department_id",
             NEW."recommender_user_id", NEW."suggested_amount_cents", NEW."amount_cents",
             NEW."justification", NEW."calculation_detail")
         IS DISTINCT FROM
         ROW(OLD."campaign_id", OLD."employee_id", OLD."policy_id", OLD."department_id",
             OLD."recommender_user_id", OLD."suggested_amount_cents", OLD."amount_cents",
             OLD."justification", OLD."calculation_detail")
  THEN
    RAISE EXCEPTION 'HRP-122 (CA-8) : une prime sortie du brouillon ne se modifie plus (statut %)', OLD."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'BROUILLON'   AND NEW."status" = 'RECOMMANDEE')
    OR (OLD."status" = 'RECOMMANDEE' AND NEW."status" IN ('VALIDEE_RH', 'AUTORISEE', 'BROUILLON'))
    OR (OLD."status" = 'VALIDEE_RH'  AND NEW."status" IN ('RECOMMANDEE', 'AUTORISEE', 'BROUILLON'))
    OR (OLD."status" = 'AUTORISEE'   AND NEW."status" = 'VERSEE')
    OR (OLD."status" = 'VERSEE'      AND NEW."status" = 'AUTORISEE')
  ) THEN
    RAISE EXCEPTION 'HRP-122 : transition de prime % -> % refusée', OLD."status", NEW."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."workflow_id" IS NOT NULL
     AND NEW."workflow_id" IS DISTINCT FROM OLD."workflow_id" THEN
    SELECT "tenant_id", "domain"::text INTO tenant_circuit, domaine_circuit
      FROM "workflow" WHERE "id" = NEW."workflow_id";
    IF tenant_circuit IS DISTINCT FROM NEW."tenant_id" OR domaine_circuit IS DISTINCT FROM 'PRIMES' THEN
      RAISE EXCEPTION 'HRP-122 : le circuit cité n''est pas un circuit de primes de cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- `RG-PRI-03` — nul ne constate le versement de sa propre prime. Posée au
-- service en 403 et répétée ici (`HRP-063`, `HRP-120`) : l'écran n'est pas
-- le seul chemin d'écriture. Le confirmant doit aussi être de l'entreprise :
-- la clé étrangère ne dit rien de son `tenant_id` (`HRP-036`).
CREATE OR REPLACE FUNCTION hrp_recommandation_prime_versement() RETURNS trigger AS $$
DECLARE
  compte_titulaire uuid;
  tenant_confirmant uuid;
BEGIN
  IF NEW."payment_confirmed_by_user_id" IS NOT NULL
     AND NEW."payment_confirmed_by_user_id" IS DISTINCT FROM OLD."payment_confirmed_by_user_id" THEN
    SELECT "user_id" INTO compte_titulaire FROM "employee" WHERE "id" = NEW."employee_id";
    IF compte_titulaire IS NOT DISTINCT FROM NEW."payment_confirmed_by_user_id" THEN
      RAISE EXCEPTION 'HRP-125 (RG-PRI-03) : nul ne confirme le versement de sa propre prime'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT "tenant_id" INTO tenant_confirmant FROM "app_user" WHERE "id" = NEW."payment_confirmed_by_user_id";
    IF tenant_confirmant IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'HRP-125 : le confirmant n''appartient pas à cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER recommandation_prime_versement
  BEFORE UPDATE ON "bonus_recommendation"
  FOR EACH ROW EXECUTE FUNCTION hrp_recommandation_prime_versement();

-- `CA-1` — l'export lit les primes décidées d'un exercice, en flux.
CREATE INDEX "bonus_recommendation_decidees_idx"
    ON "bonus_recommendation" ("tenant_id", "status", "employee_id")
    WHERE "status" IN ('AUTORISEE', 'VERSEE');

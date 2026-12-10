-- AlterTable
ALTER TABLE "employee" ADD COLUMN     "departure_processed_at" TIMESTAMP(3);

-- ---------------------------------------------------------------------------
-- Départ planifié — HRP-038
--
-- `HRP-036` exigeait qu'une date de départ n'existe que sur un dossier
-- `LEFT`. C'était trop strict : un départ se saisit presque toujours à
-- l'avance (`CA-3`), et c'est précisément cette date que la tâche quotidienne
-- compare au jour courant. La contrainte garde donc son sens utile — un parti
-- a toujours une date — et laisse tomber l'implication inverse.
-- ---------------------------------------------------------------------------

ALTER TABLE "employee" DROP CONSTRAINT "employee_departure_date_matches_status";

ALTER TABLE "employee"
  ADD CONSTRAINT "employee_left_has_departure_date"
  CHECK ("status" <> 'LEFT' OR "departure_date" IS NOT NULL);

-- ---------------------------------------------------------------------------
-- Le compte lié appartient à la même entreprise que le dossier — HRP-038
--
-- La clé étrangère ne le dit pas : elle pointe la ligne, pas son `tenant_id`.
-- Même raisonnement que le déclencheur sur `manager_id` (`HRP-036`), et même
-- nécessité — un compte lié au dossier d'une autre entreprise donnerait à son
-- titulaire la portée `PROPRE` sur un dossier qui n'est pas le sien.
--
-- Un compte **opérateur plateforme** a un `tenant_id` nul (`HRP-022`) : il ne
-- peut donc être lié à aucun dossier, ce qui est le comportement voulu.
CREATE OR REPLACE FUNCTION hrp_employee_user_same_tenant() RETURNS trigger AS $$
DECLARE
  tenant_du_compte uuid;
BEGIN
  IF NEW."user_id" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "tenant_id" INTO tenant_du_compte FROM "app_user" WHERE "id" = NEW."user_id";

  IF tenant_du_compte IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'user % belongs to another tenant', NEW."user_id"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER employee_user_same_tenant
  BEFORE INSERT OR UPDATE OF "user_id", "tenant_id" ON "employee"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_user_same_tenant();

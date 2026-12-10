-- Historique professionnel de l'employé (HRP-043).

CREATE TYPE "employee_change_type" AS ENUM (
  'POSTE', 'DEPARTEMENT', 'MANAGER', 'GRADE', 'SITE', 'STATUT', 'SALAIRE'
);

CREATE TABLE "employee_history" (
  "id"                uuid NOT NULL,
  "tenant_id"         uuid NOT NULL,
  "employee_id"       uuid NOT NULL,
  "change_type"       "employee_change_type" NOT NULL,
  "value_before"      varchar(500),
  "value_after"       varchar(500),
  "effective_date"    date NOT NULL,
  "reason"            varchar(500),
  "actor_user_id"     uuid,
  "applied_at"        timestamp(3),
  "corrected_at"      timestamp(3),
  "correction_reason" varchar(500),
  "created_at"        timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "employee_history_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "employee_history"
  ADD CONSTRAINT "employee_history_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_history"
  ADD CONSTRAINT "employee_history_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_history"
  ADD CONSTRAINT "employee_history_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Lecture d'un dossier, du plus récent au plus ancien (`CA-3`).
CREATE INDEX "employee_history_tenant_id_employee_id_effective_date_idx"
  ON "employee_history" ("tenant_id", "employee_id", "effective_date");

-- Tâche quotidienne : les effets différés encore à appliquer (`CA-2`).
CREATE INDEX "employee_history_tenant_id_applied_at_effective_date_idx"
  ON "employee_history" ("tenant_id", "applied_at", "effective_date");

-- ---------------------------------------------------------------------------
-- Un parcours ne se réécrit pas
-- ---------------------------------------------------------------------------
--
-- Même doctrine que le journal d'audit (`HRP-026`) : une entrée se corrige
-- (`CA-5`), elle ne se modifie ni ne se supprime. Posé en base et non dans le
-- service, parce qu'une règle d'intégrité qui ne vit que dans le code se
-- contourne par un `UPDATE` écrit un soir de reprise de données.
--
-- Deux écritures restent permises après coup, et deux seulement :
--  • `applied_at`, que la tâche quotidienne pose quand l'effet différé arrive ;
--  • `corrected_at` / `correction_reason`, qui barrent l'entrée sans l'effacer.
CREATE OR REPLACE FUNCTION hrp_employee_history_ajout_seul() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'employee_history est en ajout seul : une entrée se corrige, elle ne se supprime pas';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id"
    OR NEW."change_type" IS DISTINCT FROM OLD."change_type"
    OR NEW."value_before" IS DISTINCT FROM OLD."value_before"
    OR NEW."value_after" IS DISTINCT FROM OLD."value_after"
    OR NEW."effective_date" IS DISTINCT FROM OLD."effective_date"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION
      'employee_history : seules l''application et la correction sont modifiables';
  END IF;

  -- Une correction ne se défait pas, et ne se réécrit pas une seconde fois.
  IF OLD."corrected_at" IS NOT NULL
    AND (NEW."corrected_at" IS DISTINCT FROM OLD."corrected_at"
      OR NEW."correction_reason" IS DISTINCT FROM OLD."correction_reason")
  THEN
    RAISE EXCEPTION 'employee_history : une entrée corrigée ne se corrige pas deux fois';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER employee_history_ajout_seul
  BEFORE UPDATE OR DELETE ON "employee_history"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_history_ajout_seul();

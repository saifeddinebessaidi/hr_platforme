-- HRP-115 — Clôture « pourvu » et rattachement du dossier recruté
-- (`EXI-POS-07`, `RG-POS-04`).

ALTER TABLE "demande_poste"
  ADD COLUMN "employee_hired_id" UUID;

-- `Restrict` : le dossier d'un recruté ne s'efface pas en laissant derrière
-- lui un poste qui prétend l'avoir embauché.
ALTER TABLE "demande_poste"
  ADD CONSTRAINT "demande_poste_employee_hired_id_fkey"
    FOREIGN KEY ("employee_hired_id") REFERENCES "employee"("id")
    ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX "demande_poste_tenant_id_employee_hired_id_idx"
  ON "demande_poste" ("tenant_id", "employee_hired_id");

-- `CA-3` — un dossier n'est rattaché qu'à un poste **pourvu**. Le service le
-- dit déjà ; la base le répète, parce que l'écran n'est pas le seul chemin
-- d'écriture (`HRP-035`, `HRP-106`, `HRP-109`, `HRP-114`).
ALTER TABLE "demande_poste"
  ADD CONSTRAINT "hrp_demande_poste_recrutement" CHECK (
    "employee_hired_id" IS NULL OR "status" = 'POURVUE'
  );

-- La colonne entre dans la liste des champs figés après soumission
-- (`HRP-106`, `HRP-109`) : elle est **nommée** comme les autres, un filtre
-- par négation ayant figé d'office toute colonne ajoutée demain.
CREATE OR REPLACE FUNCTION hrp_demande_poste_figee() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'BROUILLON' THEN
    RETURN NEW;
  END IF;

  IF NEW."title" IS DISTINCT FROM OLD."title"
     OR NEW."department_id" IS DISTINCT FROM OLD."department_id"
     OR NEW."hiring_manager_id" IS DISTINCT FROM OLD."hiring_manager_id"
     OR NEW."contract_type" IS DISTINCT FROM OLD."contract_type"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."desired_start_date" IS DISTINCT FROM OLD."desired_start_date"
     OR NEW."min_experience_years" IS DISTINCT FROM OLD."min_experience_years"
     OR NEW."missions" IS DISTINCT FROM OLD."missions"
     OR NEW."budget_min" IS DISTINCT FROM OLD."budget_min"
     OR NEW."budget_max" IS DISTINCT FROM OLD."budget_max"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."source_template_id" IS DISTINCT FROM OLD."source_template_id"
     OR NEW."source_template_version" IS DISTINCT FROM OLD."source_template_version"
  THEN
    RAISE EXCEPTION 'HRP-106 (CA-4) : une demande soumise ne se modifie plus'
      USING ERRCODE = 'check_violation';
  END IF;

  -- `HRP-115` — le rattachement ne se **défait** pas et ne se remplace pas :
  -- un poste recrute une fois. Le poser est permis, le reprendre non.
  IF OLD."employee_hired_id" IS NOT NULL
     AND NEW."employee_hired_id" IS DISTINCT FROM OLD."employee_hired_id"
  THEN
    RAISE EXCEPTION 'HRP-115 (CA-3) : un poste pourvu ne se rattache qu''une fois'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

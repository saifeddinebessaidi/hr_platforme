-- CreateEnum
CREATE TYPE "employee_status" AS ENUM ('PRE_ONBOARDING', 'ACTIVE', 'NOTICE', 'LEFT');

-- CreateTable
CREATE TABLE "employee" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_number" VARCHAR(32) NOT NULL,
    "first_name" VARCHAR(80) NOT NULL,
    "last_name" VARCHAR(80) NOT NULL,
    "work_email" VARCHAR(254) NOT NULL,
    "job_title" VARCHAR(120) NOT NULL,
    "department_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "grade_id" UUID,
    "manager_id" UUID,
    "user_id" UUID,
    "status" "employee_status" NOT NULL DEFAULT 'PRE_ONBOARDING',
    "hire_date" DATE NOT NULL,
    "departure_date" DATE,
    "rehired_from_id" UUID,
    "custom_fields" JSONB NOT NULL DEFAULT '{}',
    "phone" VARCHAR(32),
    "personal_phone" VARCHAR(32),
    "personal_email" VARCHAR(254),
    "address" VARCHAR(200),
    "postal_code" VARCHAR(16),
    "city" VARCHAR(120),
    "country" CHAR(2),
    "emergency_contact_name" VARCHAR(80),
    "emergency_contact_relation" VARCHAR(64),
    "emergency_contact_phone" VARCHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_salary" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_salary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "employee_user_id_key" ON "employee"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "employee_rehired_from_id_key" ON "employee"("rehired_from_id");

-- CreateIndex
CREATE INDEX "employee_tenant_id_manager_id_idx" ON "employee"("tenant_id", "manager_id");

-- CreateIndex
CREATE INDEX "employee_tenant_id_department_id_status_idx" ON "employee"("tenant_id", "department_id", "status");

-- CreateIndex
CREATE INDEX "employee_tenant_id_site_id_status_idx" ON "employee"("tenant_id", "site_id", "status");

-- CreateIndex
CREATE INDEX "employee_tenant_id_status_idx" ON "employee"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "employee_tenant_id_employee_number_key" ON "employee"("tenant_id", "employee_number");

-- CreateIndex
CREATE UNIQUE INDEX "employee_tenant_id_work_email_key" ON "employee"("tenant_id", "work_email");

-- CreateIndex
CREATE UNIQUE INDEX "employee_salary_employee_id_key" ON "employee_salary"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "employee_salary_tenant_id_employee_id_key" ON "employee_salary"("tenant_id", "employee_id");

-- AddForeignKey
ALTER TABLE "department" ADD CONSTRAINT "department_manager_employee_id_fkey" FOREIGN KEY ("manager_employee_id") REFERENCES "employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_grade_id_fkey" FOREIGN KEY ("grade_id") REFERENCES "grade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee" ADD CONSTRAINT "employee_rehired_from_id_fkey" FOREIGN KEY ("rehired_from_id") REFERENCES "employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_salary" ADD CONSTRAINT "employee_salary_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_salary" ADD CONSTRAINT "employee_salary_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Garde-fous posés en base — HRP-036
--
-- Mêmes règles que le service, répétées ici pour la raison de `HRP-022` :
-- l'application n'est pas le seul chemin d'écriture. Un import (`HRP-047`),
-- une migration de données ou une main sur la base passeraient à côté.
-- ---------------------------------------------------------------------------

-- RG-EMP-01 — un employé n'est pas son propre manager. La boucle plus longue
-- est refusée par `HRP-037` ; celle-ci tient en une contrainte, et il serait
-- absurde de l'attendre.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_manager_not_self"
  CHECK ("manager_id" IS NULL OR "manager_id" <> "id");

-- Un dossier n'est pas la réembauche de lui-même.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_rehire_not_self"
  CHECK ("rehired_from_id" IS NULL OR "rehired_from_id" <> "id");

-- `transitions-etats` — une date de départ n'a de sens que pour un parti, et
-- un parti en a toujours une. Le schéma Zod le dit déjà ; la base le tient.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_departure_date_matches_status"
  CHECK (
    ("status" = 'LEFT' AND "departure_date" IS NOT NULL)
    OR ("status" <> 'LEFT' AND "departure_date" IS NULL)
  );

-- Un départ ne précède pas l'embauche.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_departure_after_hire"
  CHECK ("departure_date" IS NULL OR "departure_date" >= "hire_date");

-- Un salaire est positif. `numeric` accepterait un montant négatif sans
-- broncher, et une prime calculée dessus (`EP-08`) partirait à l'envers.
ALTER TABLE "employee_salary"
  ADD CONSTRAINT "employee_salary_amount_positive"
  CHECK ("amount" >= 0);

-- Le manager appartient à la même entreprise que son collaborateur.
--
-- La clé étrangère ne le dit pas : elle pointe la ligne, pas son `tenant_id`.
-- L'extension d'isolation (`HRP-011`) rend un manager d'une autre entreprise
-- introuvable, donc impossible à désigner **par l'application** — mais c'est
-- exactement la phrase que ce déclencheur est là pour ne pas avoir à croire.
CREATE OR REPLACE FUNCTION hrp_employee_manager_same_tenant() RETURNS trigger AS $$
DECLARE
  tenant_du_manager uuid;
BEGIN
  IF NEW."manager_id" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "tenant_id" INTO tenant_du_manager FROM "employee" WHERE "id" = NEW."manager_id";

  IF tenant_du_manager IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'manager % belongs to another tenant', NEW."manager_id"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER employee_manager_same_tenant
  BEFORE INSERT OR UPDATE OF "manager_id", "tenant_id" ON "employee"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_manager_same_tenant();

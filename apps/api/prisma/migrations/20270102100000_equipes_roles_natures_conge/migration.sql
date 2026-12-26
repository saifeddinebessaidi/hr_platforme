-- Retours de test de décembre 2026.
--
-- 1. L'organisation gagne deux niveaux : département → équipe → rôle RH.
-- 2. Le dossier employé gagne genre, date de naissance, régime horaire, et
--    ses rattachements à une équipe et à un rôle.
-- 3. Un type de congé a une nature — congé, maladie, autorisation — et
--    chaque nature a ses réglages ; une demande d'autorisation se compte en
--    minutes, sur une seule journée.

-- ---------------------------------------------------------------------------
-- Équipes et rôles RH
-- ---------------------------------------------------------------------------

CREATE TABLE "team" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "status" "structure_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "team_tenant_id_code_key" ON "team"("tenant_id", "code");
CREATE UNIQUE INDEX "team_tenant_id_department_id_name_key" ON "team"("tenant_id", "department_id", "name");
CREATE INDEX "team_tenant_id_status_idx" ON "team"("tenant_id", "status");

ALTER TABLE "team"
    ADD CONSTRAINT "team_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "team"
    ADD CONSTRAINT "team_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "job_role" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "status" "structure_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_role_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "job_role_tenant_id_code_key" ON "job_role"("tenant_id", "code");
CREATE UNIQUE INDEX "job_role_tenant_id_team_id_name_key" ON "job_role"("tenant_id", "team_id", "name");
CREATE INDEX "job_role_tenant_id_status_idx" ON "job_role"("tenant_id", "status");

ALTER TABLE "job_role"
    ADD CONSTRAINT "job_role_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_role"
    ADD CONSTRAINT "job_role_team_id_fkey"
    FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une clé étrangère ne dit rien du `tenant_id` de la ligne visée (HRP-036).
CREATE OR REPLACE FUNCTION hrp_team_meme_entreprise() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "department" d WHERE d."id" = NEW."department_id" AND d."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'team: département d''une autre entreprise';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "hrp_team_meme_entreprise"
    BEFORE INSERT OR UPDATE ON "team"
    FOR EACH ROW EXECUTE FUNCTION hrp_team_meme_entreprise();

CREATE OR REPLACE FUNCTION hrp_job_role_meme_entreprise() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "team" t WHERE t."id" = NEW."team_id" AND t."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'job_role: équipe d''une autre entreprise';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "hrp_job_role_meme_entreprise"
    BEFORE INSERT OR UPDATE ON "job_role"
    FOR EACH ROW EXECUTE FUNCTION hrp_job_role_meme_entreprise();

-- ---------------------------------------------------------------------------
-- Dossier employé
-- ---------------------------------------------------------------------------

CREATE TYPE "employee_gender" AS ENUM ('FEMALE', 'MALE');

ALTER TABLE "employee"
    ADD COLUMN "gender" "employee_gender",
    ADD COLUMN "birth_date" DATE,
    ADD COLUMN "weekly_hours" SMALLINT,
    ADD COLUMN "team_id" UUID,
    ADD COLUMN "job_role_id" UUID;

ALTER TABLE "employee"
    ADD CONSTRAINT "employee_team_id_fkey"
    FOREIGN KEY ("team_id") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee"
    ADD CONSTRAINT "employee_job_role_id_fkey"
    FOREIGN KEY ("job_role_id") REFERENCES "job_role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "employee_tenant_id_team_id_idx" ON "employee"("tenant_id", "team_id");

ALTER TABLE "employee"
    ADD CONSTRAINT "employee_weekly_hours_check"
    CHECK ("weekly_hours" IS NULL OR "weekly_hours" IN (40, 48));

-- Un rôle appartient à une équipe : le porter sans elle n'a pas de sens.
ALTER TABLE "employee"
    ADD CONSTRAINT "employee_role_avec_equipe_check"
    CHECK ("job_role_id" IS NULL OR "team_id" IS NOT NULL);

CREATE OR REPLACE FUNCTION hrp_employee_equipe_meme_entreprise() RETURNS trigger AS $$
BEGIN
  IF NEW."team_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "team" t WHERE t."id" = NEW."team_id" AND t."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'employee: équipe d''une autre entreprise';
  END IF;
  IF NEW."job_role_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "job_role" r
     WHERE r."id" = NEW."job_role_id" AND r."team_id" = NEW."team_id" AND r."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'employee: rôle RH étranger à l''équipe du dossier';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "hrp_employee_equipe_meme_entreprise"
    BEFORE INSERT OR UPDATE OF "team_id", "job_role_id", "tenant_id" ON "employee"
    FOR EACH ROW EXECUTE FUNCTION hrp_employee_equipe_meme_entreprise();

-- ---------------------------------------------------------------------------
-- Nature des types de congé
-- ---------------------------------------------------------------------------

CREATE TYPE "leave_nature" AS ENUM ('CONGE', 'MALADIE', 'AUTORISATION', 'AUTRE');

ALTER TABLE "leave_type"
    ADD COLUMN "nature" "leave_nature" NOT NULL DEFAULT 'AUTRE',
    ADD COLUMN "annual_cap_half_days" INTEGER,
    ADD COLUMN "daily_cap_minutes" INTEGER,
    ADD COLUMN "slot_minutes" INTEGER;

ALTER TABLE "leave_type"
    ADD CONSTRAINT "leave_type_annual_cap_check"
    CHECK ("annual_cap_half_days" IS NULL OR "annual_cap_half_days" > 0);

-- Une autorisation se règle en minutes et ne retranche aucun solde ; les
-- autres natures n'ont ni créneau ni plafond quotidien.
ALTER TABLE "leave_type"
    ADD CONSTRAINT "leave_type_autorisation_check"
    CHECK (
      ("nature" = 'AUTORISATION'
        AND "slot_minutes" IS NOT NULL AND "slot_minutes" IN (30, 60)
        AND "daily_cap_minutes" IS NOT NULL
        AND "daily_cap_minutes" BETWEEN "slot_minutes" AND 720
        AND "daily_cap_minutes" % "slot_minutes" = 0
        AND NOT "deducts_balance")
      OR ("nature" <> 'AUTORISATION' AND "slot_minutes" IS NULL AND "daily_cap_minutes" IS NULL)
    );

ALTER TABLE "leave_request"
    ADD COLUMN "title" VARCHAR(120),
    ADD COLUMN "start_minute" INTEGER,
    ADD COLUMN "duration_minutes" INTEGER;

-- Une demande se compte en demi-journées, ou en minutes sur un seul jour :
-- jamais les deux, jamais aucun des deux.
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_half_days_check";
ALTER TABLE "leave_request"
    ADD CONSTRAINT "leave_request_half_days_check"
    CHECK (
      ("duration_minutes" IS NULL AND "start_minute" IS NULL AND "half_days" > 0)
      OR ("duration_minutes" IS NOT NULL AND "duration_minutes" > 0
        AND "start_minute" IS NOT NULL AND "start_minute" >= 0
        AND "start_minute" + "duration_minutes" <= 1440
        AND "half_days" = 0
        AND "start_date" = "end_date"
        AND "title" IS NOT NULL)
    );

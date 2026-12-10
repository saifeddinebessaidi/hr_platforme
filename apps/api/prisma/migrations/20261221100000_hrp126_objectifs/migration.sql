-- HRP-126 — Objectifs et plans de développement avec jalons (EXI-PER-10).

-- CreateEnum
CREATE TYPE "objectif_statut" AS ENUM ('EN_COURS', 'ATTEINT', 'NON_ATTEINT', 'ABANDONNE');

-- CreateEnum
CREATE TYPE "proposition_competence_statut" AS ENUM ('PROPOSEE', 'CONFIRMEE', 'ECARTEE');

-- CreateEnum
CREATE TYPE "jalon_statut" AS ENUM ('A_FAIRE', 'ATTEINT', 'NON_ATTEINT');

-- CreateTable
CREATE TABLE "objectif" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(4000),
    "success_criterion" VARCHAR(1000) NOT NULL,
    "due_on" DATE NOT NULL,
    "weight_hundredths" INTEGER,
    "status" "objectif_statut" NOT NULL DEFAULT 'EN_COURS',
    "closed_at" TIMESTAMP(3),
    "created_by_user_id" UUID,
    "meeting_id" UUID,
    "target_skill_id" UUID,
    "target_skill_level" SMALLINT,
    "skill_proposal" "proposition_competence_statut",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "objectif_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jalon_objectif" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "objective_id" UUID NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "due_on" DATE NOT NULL,
    "status" "jalon_statut" NOT NULL DEFAULT 'A_FAIRE',
    "achieved_on" DATE,
    "overdue_notified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "jalon_objectif_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mise_a_jour_objectif" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "objective_id" UUID NOT NULL,
    "author_user_id" UUID,
    "progress_percent" SMALLINT,
    "comment" VARCHAR(2000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mise_a_jour_objectif_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "objectif_tenant_id_employee_id_status_idx" ON "objectif"("tenant_id", "employee_id", "status");

-- CreateIndex
CREATE INDEX "jalon_objectif_tenant_id_objective_id_idx" ON "jalon_objectif"("tenant_id", "objective_id");

-- CreateIndex
CREATE INDEX "jalon_objectif_status_due_on_idx" ON "jalon_objectif"("status", "due_on");

-- CreateIndex
CREATE INDEX "mise_a_jour_objectif_tenant_id_objective_id_created_at_idx" ON "mise_a_jour_objectif"("tenant_id", "objective_id", "created_at");

-- AddForeignKey
ALTER TABLE "objectif" ADD CONSTRAINT "objectif_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "objectif" ADD CONSTRAINT "objectif_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "objectif" ADD CONSTRAINT "objectif_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "objectif" ADD CONSTRAINT "objectif_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "evaluation_meeting"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "objectif" ADD CONSTRAINT "objectif_target_skill_id_fkey" FOREIGN KEY ("target_skill_id") REFERENCES "skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jalon_objectif" ADD CONSTRAINT "jalon_objectif_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jalon_objectif" ADD CONSTRAINT "jalon_objectif_objective_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "objectif"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mise_a_jour_objectif" ADD CONSTRAINT "mise_a_jour_objectif_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mise_a_jour_objectif" ADD CONSTRAINT "mise_a_jour_objectif_objective_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "objectif"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mise_a_jour_objectif" ADD CONSTRAINT "mise_a_jour_objectif_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Règles posées en base : l'écran n'est pas le seul chemin d'écriture
-- (`HRP-035`, `HRP-106`).
-- ---------------------------------------------------------------------------

-- `CA-1` — un critère trop court ne se suit pas.
ALTER TABLE "objectif"
    ADD CONSTRAINT "objectif_critere_reussite"
    CHECK (char_length(btrim("success_criterion")) >= 10),
    -- Clos ⇔ daté : « en cours » n'a pas de date de clôture, le reste en a une.
    ADD CONSTRAINT "objectif_cloture_datee"
    CHECK (("status" = 'EN_COURS') = ("closed_at" IS NULL)),
    ADD CONSTRAINT "objectif_ponderation"
    CHECK ("weight_hundredths" IS NULL OR "weight_hundredths" BETWEEN 1 AND 10000),
    -- La compétence voyage avec son niveau, ou pas du tout.
    ADD CONSTRAINT "objectif_competence_niveau"
    CHECK (("target_skill_id" IS NULL) = ("target_skill_level" IS NULL)),
    ADD CONSTRAINT "objectif_competence_niveau_positif"
    CHECK ("target_skill_level" IS NULL OR "target_skill_level" >= 1),
    -- `CA-5` — une proposition n'existe que pour un objectif atteint qui
    -- visait une compétence.
    ADD CONSTRAINT "objectif_proposition"
    CHECK ("skill_proposal" IS NULL OR ("target_skill_id" IS NOT NULL AND "status" = 'ATTEINT'));

ALTER TABLE "jalon_objectif"
    ADD CONSTRAINT "jalon_realise_date"
    CHECK (("status" = 'ATTEINT') = ("achieved_on" IS NOT NULL));

ALTER TABLE "mise_a_jour_objectif"
    ADD CONSTRAINT "mise_a_jour_objectif_avancement"
    CHECK ("progress_percent" IS NULL OR "progress_percent" BETWEEN 0 AND 100),
    -- Une mise à jour qui ne dit rien n'en est pas une.
    ADD CONSTRAINT "mise_a_jour_objectif_non_vide"
    CHECK ("progress_percent" IS NOT NULL OR ("comment" IS NOT NULL AND btrim("comment") <> ''));

-- `CA-8` — un objectif clos est figé. Seule la proposition de compétence
-- bouge encore (`CA-5`) : c'est la confirmation du manager, qui vient
-- après la clôture par construction. Colonnes **nommées** (`HRP-080`,
-- `HRP-109`). Les entités citées doivent être de la même entreprise : la clé
-- étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`).
CREATE OR REPLACE FUNCTION hrp_objectif_regles() RETURNS trigger AS $$
DECLARE
  tenant_cite uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" <> 'EN_COURS'
     AND ROW(NEW."employee_id", NEW."title", NEW."description", NEW."success_criterion",
             NEW."due_on", NEW."weight_hundredths", NEW."status", NEW."closed_at",
             NEW."meeting_id", NEW."target_skill_id", NEW."target_skill_level")
         IS DISTINCT FROM
         ROW(OLD."employee_id", OLD."title", OLD."description", OLD."success_criterion",
             OLD."due_on", OLD."weight_hundredths", OLD."status", OLD."closed_at",
             OLD."meeting_id", OLD."target_skill_id", OLD."target_skill_level")
  THEN
    RAISE EXCEPTION 'HRP-126 (CA-8) : un objectif clos ne se modifie plus (statut %)', OLD."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."skill_proposal" IS DISTINCT FROM NEW."skill_proposal"
     AND NOT (OLD."skill_proposal" IS NULL AND NEW."skill_proposal" = 'PROPOSEE')
     AND NOT (OLD."skill_proposal" = 'PROPOSEE' AND NEW."skill_proposal" IN ('CONFIRMEE', 'ECARTEE'))
  THEN
    RAISE EXCEPTION 'HRP-126 (CA-5) : proposition de compétence % -> % refusée',
      OLD."skill_proposal", NEW."skill_proposal" USING ERRCODE = 'check_violation';
  END IF;

  SELECT "tenant_id" INTO tenant_cite FROM "employee" WHERE "id" = NEW."employee_id";
  IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'HRP-126 : le dossier cité n''appartient pas à cette entreprise'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."target_skill_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_cite FROM "skill" WHERE "id" = NEW."target_skill_id";
    IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'HRP-126 : la compétence citée n''appartient pas à cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."meeting_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_cite FROM "evaluation_meeting" WHERE "id" = NEW."meeting_id";
    IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'HRP-126 : l''entretien cité n''appartient pas à cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER objectif_regles
  BEFORE INSERT OR UPDATE ON "objectif"
  FOR EACH ROW EXECUTE FUNCTION hrp_objectif_regles();

-- Un jalon ne s'ajoute ni ne bouge, une mise à jour ne s'écrit pas, sur un
-- objectif clos ; et l'un comme l'autre restent dans l'entreprise de leur
-- objectif. Une suppression passe : c'est la cascade d'un objectif effacé
-- avec son dossier, le chemin par lequel une entreprise s'efface (`HRP-088`).
CREATE OR REPLACE FUNCTION hrp_objectif_enfant() RETURNS trigger AS $$
DECLARE
  statut_parent text;
  tenant_parent uuid;
BEGIN
  SELECT "status"::text, "tenant_id" INTO statut_parent, tenant_parent
    FROM "objectif" WHERE "id" = NEW."objective_id";
  IF tenant_parent IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'HRP-126 : l''objectif cité n''appartient pas à cette entreprise'
      USING ERRCODE = 'check_violation';
  END IF;
  IF statut_parent IS DISTINCT FROM 'EN_COURS' THEN
    RAISE EXCEPTION 'HRP-126 (CA-8) : l''objectif est clos (statut %)', statut_parent
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Le jalon : à l'insertion et à toute modification **sauf** la réservation
-- de la notification d'échéance, que la tâche pose sans rien changer au fond.
CREATE TRIGGER jalon_objectif_regles
  BEFORE INSERT OR UPDATE OF "label", "due_on", "status", "achieved_on", "objective_id"
  ON "jalon_objectif"
  FOR EACH ROW EXECUTE FUNCTION hrp_objectif_enfant();

CREATE TRIGGER mise_a_jour_objectif_regles
  BEFORE INSERT ON "mise_a_jour_objectif"
  FOR EACH ROW EXECUTE FUNCTION hrp_objectif_enfant();

-- `CA-3` — l'historique du suivi est en ajout seul (`HRP-026`, `HRP-043`).
CREATE OR REPLACE FUNCTION hrp_mise_a_jour_objectif_ajout_seul() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'HRP-126 (CA-3) : une mise à jour d''objectif ne se réécrit pas'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER mise_a_jour_objectif_ajout_seul
  BEFORE UPDATE ON "mise_a_jour_objectif"
  FOR EACH ROW EXECUTE FUNCTION hrp_mise_a_jour_objectif_ajout_seul();

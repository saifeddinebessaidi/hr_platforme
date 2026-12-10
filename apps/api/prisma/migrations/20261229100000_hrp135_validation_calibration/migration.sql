-- HRP-135 — validation N+2 et calibration entre managers (EXI-PER-11, RG-EVA-06).
--
-- Deux mécanismes désactivés par défaut (CA-8) : une entreprise qui n'a rien
-- décidé garde le circuit de R1 sans qu'une ligne change.

-- CreateEnum
CREATE TYPE "EvaluationReviewSource" AS ENUM ('N2', 'HR');

-- CreateEnum
CREATE TYPE "CalibrationSessionStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "evaluation" ADD COLUMN     "review_source" "EvaluationReviewSource",
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_user_id" UUID,
ADD COLUMN     "reviewer_id" UUID;

-- AlterTable
ALTER TABLE "evaluation_campaign" ADD COLUMN     "second_level_review" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "evaluation_calibration_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "evaluation_second_level_review" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "session_calibration" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "status" "CalibrationSessionStatus" NOT NULL DEFAULT 'OPEN',
    "created_by_user_id" UUID,
    "closed_by_user_id" UUID,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "session_calibration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_calibration_evaluation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "evaluation_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_calibration_evaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_calibration_participant" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "session_calibration_participant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ajustement_calibration" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "evaluation_id" UUID NOT NULL,
    "score_before_hundredths" INTEGER NOT NULL,
    "score_after_hundredths" INTEGER NOT NULL,
    "justification" VARCHAR(2000) NOT NULL,
    "submitted_at" TIMESTAMP(3) NOT NULL,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ajustement_calibration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "session_calibration_tenant_id_campaign_id_status_idx" ON "session_calibration"("tenant_id", "campaign_id", "status");

-- CreateIndex
CREATE INDEX "session_calibration_evaluation_tenant_id_evaluation_id_idx" ON "session_calibration_evaluation"("tenant_id", "evaluation_id");

-- CreateIndex
CREATE UNIQUE INDEX "session_calibration_evaluation_tenant_id_session_id_evaluat_key" ON "session_calibration_evaluation"("tenant_id", "session_id", "evaluation_id");

-- CreateIndex
CREATE INDEX "session_calibration_participant_tenant_id_user_id_idx" ON "session_calibration_participant"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "session_calibration_participant_tenant_id_session_id_user_i_key" ON "session_calibration_participant"("tenant_id", "session_id", "user_id");

-- CreateIndex
CREATE INDEX "ajustement_calibration_tenant_id_evaluation_id_submitted_at_idx" ON "ajustement_calibration"("tenant_id", "evaluation_id", "submitted_at");

-- CreateIndex
CREATE INDEX "ajustement_calibration_tenant_id_session_id_idx" ON "ajustement_calibration"("tenant_id", "session_id");

-- CreateIndex
CREATE INDEX "evaluation_tenant_id_reviewer_id_reviewed_at_idx" ON "evaluation"("tenant_id", "reviewer_id", "reviewed_at");

ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "session_calibration" ADD CONSTRAINT "session_calibration_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "session_calibration" ADD CONSTRAINT "session_calibration_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "evaluation_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "session_calibration" ADD CONSTRAINT "session_calibration_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "session_calibration" ADD CONSTRAINT "session_calibration_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "session_calibration_evaluation" ADD CONSTRAINT "session_calibration_evaluation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "session_calibration_evaluation" ADD CONSTRAINT "session_calibration_evaluation_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session_calibration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "session_calibration_evaluation" ADD CONSTRAINT "session_calibration_evaluation_evaluation_id_fkey" FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "session_calibration_participant" ADD CONSTRAINT "session_calibration_participant_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "session_calibration_participant" ADD CONSTRAINT "session_calibration_participant_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session_calibration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "session_calibration_participant" ADD CONSTRAINT "session_calibration_participant_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ajustement_calibration" ADD CONSTRAINT "ajustement_calibration_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ajustement_calibration" ADD CONSTRAINT "ajustement_calibration_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session_calibration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ajustement_calibration" ADD CONSTRAINT "ajustement_calibration_evaluation_id_fkey" FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ajustement_calibration" ADD CONSTRAINT "ajustement_calibration_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- CA-1, CA-2 — la source et le valideur voyagent ensemble : `N2` nomme un
-- dossier, `HR` désigne une population et **personne** (`HRP-063`) — sans
-- quoi « sans valideur » et « confiée aux RH » seraient le même `NULL`.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_review_source_coherente" CHECK (
    ("review_source" IS NULL AND "reviewer_id" IS NULL AND "reviewed_at" IS NULL AND "reviewed_by_user_id" IS NULL)
    OR ("review_source" = 'N2' AND "reviewer_id" IS NOT NULL)
    OR ("review_source" = 'HR' AND "reviewer_id" IS NULL)
  );

-- `RG-EVA-02` répété pour la validation : nul ne valide sa propre copie, ni
-- celle qu'il a rédigée (`HRP-085`, posée deux fois).
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_reviewer_ni_evalue_ni_evaluateur" CHECK (
    "reviewer_id" IS NULL
    OR ("reviewer_id" <> "employee_id" AND "reviewer_id" IS DISTINCT FROM "evaluator_id")
  );

-- Une validation ne vaut que sur une copie soumise ou arrêtée après elle.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_validee_soumise" CHECK (
    "reviewed_at" IS NULL OR "status" IN ('SUBMITTED', 'FINALIZED')
  );

ALTER TABLE "session_calibration"
  ADD CONSTRAINT "session_calibration_close_datee" CHECK (
    ("status" = 'CLOSED') = ("closed_at" IS NOT NULL)
  ),
  ADD CONSTRAINT "session_calibration_nom_non_vide" CHECK (char_length(btrim("name")) > 0);

-- CA-4 — un ajustement porte un changement et sa justification (vingt
-- caractères, le motif d'une réouverture : on défait ici le chiffre d'un
-- manager, `HRP-087`).
ALTER TABLE "ajustement_calibration"
  ADD CONSTRAINT "ajustement_calibration_change" CHECK (
    "score_before_hundredths" <> "score_after_hundredths"
  ),
  ADD CONSTRAINT "ajustement_calibration_justifie" CHECK (
    char_length(btrim("justification")) >= 20
  ),
  ADD CONSTRAINT "ajustement_calibration_scores_positifs" CHECK (
    "score_before_hundredths" >= 0 AND "score_after_hundredths" >= 0
  );

-- CA-4, CA-7 — en ajout seul, derrière la porte des évaluations
-- (`hrp.evaluation_purge`, `HRP-088`, `HRP-090`) : ces lignes tombent en
-- cascade avec l'évaluation, et la clôture d'une session les conserve.
CREATE TRIGGER "ajustement_calibration_ajout_seul"
  BEFORE UPDATE OR DELETE ON "ajustement_calibration"
  FOR EACH ROW EXECUTE FUNCTION hrp_acte_evalue_en_ajout_seul();

-- CA-6 — on n'ajuste qu'une copie **soumise**, dans une session **ouverte**
-- qui l'inclut. Posé en base parce que l'écran n'est pas le seul chemin
-- d'écriture (`HRP-035`, `HRP-106`).
CREATE OR REPLACE FUNCTION hrp_ajustement_calibration_recevable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  statut_session "CalibrationSessionStatus";
  statut_evaluation "EvaluationStatus";
BEGIN
  SELECT "status" INTO statut_session FROM "session_calibration"
   WHERE "id" = NEW."session_id" AND "tenant_id" = NEW."tenant_id";
  IF statut_session IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'calibration session % is not open', NEW."session_id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "session_calibration_evaluation"
     WHERE "session_id" = NEW."session_id" AND "evaluation_id" = NEW."evaluation_id"
       AND "tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'evaluation % is not part of session %', NEW."evaluation_id", NEW."session_id"
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT "status" INTO statut_evaluation FROM "evaluation"
   WHERE "id" = NEW."evaluation_id" AND "tenant_id" = NEW."tenant_id";
  IF statut_evaluation IS DISTINCT FROM 'SUBMITTED' THEN
    RAISE EXCEPTION 'evaluation % is not submitted', NEW."evaluation_id"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "ajustement_calibration_recevable"
  BEFORE INSERT ON "ajustement_calibration"
  FOR EACH ROW EXECUTE FUNCTION hrp_ajustement_calibration_recevable();

-- CA-6 — une copie finalisée n'entre pas en session.
CREATE OR REPLACE FUNCTION hrp_session_calibration_evaluation_soumise()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "evaluation"
     WHERE "id" = NEW."evaluation_id" AND "tenant_id" = NEW."tenant_id"
       AND "status" = 'SUBMITTED'
  ) THEN
    RAISE EXCEPTION 'evaluation % is not submitted', NEW."evaluation_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "session_calibration_evaluation_soumise"
  BEFORE INSERT ON "session_calibration_evaluation"
  FOR EACH ROW EXECUTE FUNCTION hrp_session_calibration_evaluation_soumise();

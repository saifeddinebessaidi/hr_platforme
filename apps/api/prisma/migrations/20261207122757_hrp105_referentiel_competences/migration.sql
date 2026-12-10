-- CreateEnum
CREATE TYPE "skill_category" AS ENUM ('TECHNIQUE', 'METIER', 'TRANSVERSE', 'LANGUE');

-- CreateEnum
CREATE TYPE "skill_source" AS ENUM ('EMPLOYE', 'MANAGER', 'RH');

-- DropForeignKey
ALTER TABLE "evaluation" DROP CONSTRAINT "evaluation_campaign_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation" DROP CONSTRAINT "evaluation_employee_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation" DROP CONSTRAINT "evaluation_evaluator_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation" DROP CONSTRAINT "evaluation_template_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation" DROP CONSTRAINT "evaluation_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_answer" DROP CONSTRAINT "evaluation_answer_criterion_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_answer" DROP CONSTRAINT "evaluation_answer_evaluation_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_answer" DROP CONSTRAINT "evaluation_answer_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_campaign" DROP CONSTRAINT "evaluation_campaign_template_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_campaign" DROP CONSTRAINT "evaluation_campaign_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_criterion" DROP CONSTRAINT "evaluation_criterion_template_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_criterion" DROP CONSTRAINT "evaluation_criterion_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_template" DROP CONSTRAINT "evaluation_template_parent_id_fkey";

-- DropForeignKey
ALTER TABLE "evaluation_template" DROP CONSTRAINT "evaluation_template_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_balance_movement" DROP CONSTRAINT "leave_balance_movement_request_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_approver_user_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_decided_by_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_employee_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_leave_type_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_proof_file_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "leave_request" DROP CONSTRAINT "leave_request_workflow_fkey";

-- DropForeignKey
ALTER TABLE "workflow" DROP CONSTRAINT "workflow_created_by_fkey";

-- DropIndex
DROP INDEX "employee_search_text_trgm";

-- DropIndex
DROP INDEX "evaluation_reminder_nature_idx";

-- DropIndex
DROP INDEX "site_tenant_id_holiday_calendar_id_idx";

-- AlterTable
ALTER TABLE "employee" ALTER COLUMN "work_pattern" SET DEFAULT ARRAY[2, 2, 2, 2, 2, 0, 0]::SMALLINT[];

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "skill_level_max" SMALLINT NOT NULL DEFAULT 4;

-- CreateTable
CREATE TABLE "skill" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "label_normalized" VARCHAR(120) NOT NULL,
    "category" "skill_category" NOT NULL,
    "description" VARCHAR(500),
    "status" "structure_status" NOT NULL DEFAULT 'ACTIVE',
    "merged_into_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "skill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_skill" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "skill_id" UUID NOT NULL,
    "level" SMALLINT NOT NULL,
    "source" "skill_source" NOT NULL,
    "assessed_on" DATE NOT NULL,
    "declared_by_user_id" UUID,
    "confirmed_by_user_id" UUID,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_skill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "skill_tenant_id_status_category_idx" ON "skill"("tenant_id", "status", "category");

-- CreateIndex
CREATE UNIQUE INDEX "skill_tenant_id_label_normalized_key" ON "skill"("tenant_id", "label_normalized");

-- CreateIndex
CREATE INDEX "employee_skill_tenant_id_skill_id_level_idx" ON "employee_skill"("tenant_id", "skill_id", "level");

-- CreateIndex
CREATE INDEX "employee_skill_tenant_id_employee_id_idx" ON "employee_skill"("tenant_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "employee_skill_tenant_id_employee_id_skill_id_key" ON "employee_skill"("tenant_id", "employee_id", "skill_id");

-- AddForeignKey
ALTER TABLE "workflow" ADD CONSTRAINT "workflow_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balance_movement" ADD CONSTRAINT "leave_balance_movement_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "leave_request"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_proof_file_id_fkey" FOREIGN KEY ("proof_file_id") REFERENCES "file"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_approver_user_id_fkey" FOREIGN KEY ("approver_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_template" ADD CONSTRAINT "evaluation_template_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_template" ADD CONSTRAINT "evaluation_template_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "evaluation_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_criterion" ADD CONSTRAINT "evaluation_criterion_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_criterion" ADD CONSTRAINT "evaluation_criterion_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "evaluation_template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_campaign" ADD CONSTRAINT "evaluation_campaign_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_campaign" ADD CONSTRAINT "evaluation_campaign_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "evaluation_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "evaluation_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_evaluator_id_fkey" FOREIGN KEY ("evaluator_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation" ADD CONSTRAINT "evaluation_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "evaluation_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_answer" ADD CONSTRAINT "evaluation_answer_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_answer" ADD CONSTRAINT "evaluation_answer_evaluation_id_fkey" FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_answer" ADD CONSTRAINT "evaluation_answer_criterion_id_fkey" FOREIGN KEY ("criterion_id") REFERENCES "evaluation_criterion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill" ADD CONSTRAINT "skill_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill" ADD CONSTRAINT "skill_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_skill" ADD CONSTRAINT "employee_skill_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_skill" ADD CONSTRAINT "employee_skill_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_skill" ADD CONSTRAINT "employee_skill_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "evaluation_campagne_employe_unique" RENAME TO "evaluation_tenant_id_campaign_id_employee_id_key";

-- RenameIndex
ALTER INDEX "evaluation_evaluateur_idx" RENAME TO "evaluation_tenant_id_evaluator_id_status_idx";

-- RenameIndex
ALTER INDEX "evaluation_evalue_idx" RENAME TO "evaluation_tenant_id_employee_id_idx";

-- RenameIndex
ALTER INDEX "evaluation_answer_critere_unique" RENAME TO "evaluation_answer_tenant_id_evaluation_id_criterion_id_key";

-- RenameIndex
ALTER INDEX "evaluation_answer_evaluation_idx" RENAME TO "evaluation_answer_tenant_id_evaluation_id_idx";

-- RenameIndex
ALTER INDEX "evaluation_campagne_statut_idx" RENAME TO "evaluation_campaign_tenant_id_status_created_at_idx";

-- RenameIndex
ALTER INDEX "evaluation_criterion_modele_idx" RENAME TO "evaluation_criterion_tenant_id_template_id_idx";

-- RenameIndex
ALTER INDEX "evaluation_criterion_position_unique" RENAME TO "evaluation_criterion_tenant_id_template_id_position_key";

-- RenameIndex
ALTER INDEX "evaluation_reminder_unique_idx" RENAME TO "evaluation_reminder_tenant_id_campaign_id_evaluator_id_remi_key";

-- RenameIndex
ALTER INDEX "evaluation_template_statut_idx" RENAME TO "evaluation_template_tenant_id_status_created_at_idx";

-- RenameIndex
ALTER INDEX "evaluation_template_version_unique" RENAME TO "evaluation_template_tenant_id_parent_id_version_key";

-- RenameIndex
ALTER INDEX "leave_accrual_rule_tenant_id_leave_type_id_target_target_id_ver" RENAME TO "leave_accrual_rule_tenant_id_leave_type_id_target_target_id_key";

-- RenameIndex
ALTER INDEX "leave_balance_movement_request_idx" RENAME TO "leave_balance_movement_tenant_id_request_id_idx";

-- RenameIndex
ALTER INDEX "leave_balance_movement_tenant_employee_type_date_idx" RENAME TO "leave_balance_movement_tenant_id_employee_id_leave_type_id__idx";

-- RenameIndex
ALTER INDEX "leave_request_decideur_idx" RENAME TO "leave_request_tenant_id_decided_by_user_id_decided_at_idx";

-- RenameIndex
ALTER INDEX "leave_request_employe_statut_idx" RENAME TO "leave_request_tenant_id_employee_id_status_start_date_idx";

-- RenameIndex
ALTER INDEX "leave_request_file_rh_idx" RENAME TO "leave_request_tenant_id_approver_source_status_idx";

-- RenameIndex
ALTER INDEX "leave_request_valideur_idx" RENAME TO "leave_request_tenant_id_approver_user_id_status_idx";

-- RenameIndex
ALTER INDEX "leave_request_reminder_unique_idx" RENAME TO "leave_request_reminder_tenant_id_request_id_kind_key";

-- RenameIndex
ALTER INDEX "privacy_request_tenant_employe_idx" RENAME TO "privacy_request_tenant_id_employee_id_idx";

-- RenameIndex
ALTER INDEX "privacy_request_tenant_statut_idx" RENAME TO "privacy_request_tenant_id_status_received_on_idx";

-- RenameIndex
ALTER INDEX "retention_policy_tenant_category_key" RENAME TO "retention_policy_tenant_id_category_key";

-- RenameIndex
ALTER INDEX "workflow_en_vigueur_idx" RENAME TO "workflow_tenant_id_domain_version_idx";

-- RenameIndex
ALTER INDEX "workflow_version_unique_idx" RENAME TO "workflow_tenant_id_domain_version_key";

-- RenameIndex
ALTER INDEX "workflow_step_position_unique_idx" RENAME TO "workflow_step_tenant_id_workflow_id_position_key";

-- ---------------------------------------------------------------------------
-- HRP-105 — ce que le service dit déjà, posé aussi en base
--
-- L'écran n'est pas le seul chemin d'écriture (HRP-035, HRP-063, HRP-084).
-- ---------------------------------------------------------------------------

-- Le libellé normalisé a **un seul auteur** : ce déclencheur (HRP-041).
--
-- La normalisation est celle de l'annuaire, pas une seconde (HRP-094) ; un
-- test tient `normaliserPourRecherche` face à ce déclencheur sur une table de
-- libellés retors, pour que l'unicité vue du service soit celle de la base.
--
-- Déclencheur et non colonne générée : `unaccent` n'est pas `IMMUTABLE`, et
-- PostgreSQL refuse une colonne générée qui l'appelle — l'envelopper dans une
-- fonction déclarée `IMMUTABLE` serait un mensonge au planificateur, qui se
-- paie le jour où le dictionnaire change (HRP-041, même refus).
CREATE OR REPLACE FUNCTION hrp_skill_normalize() RETURNS trigger AS $$
BEGIN
  NEW."label_normalized" := regexp_replace(btrim(lower(unaccent(NEW."label"))), '\s+', ' ', 'g');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER skill_normalize
  BEFORE INSERT OR UPDATE OF "label" ON "skill"
  FOR EACH ROW EXECUTE FUNCTION hrp_skill_normalize();

-- Un libellé vide normalise en chaîne vide, qui passerait l'unicité une fois
-- puis refuserait toute autre compétence vide : le refus doit nommer la cause.
ALTER TABLE "skill"
  ADD CONSTRAINT "skill_label_not_blank" CHECK (btrim("label") <> '');

-- Une compétence absorbée ne s'absorbe pas elle-même, et une compétence
-- absorbée est archivée : les deux vont ensemble, et l'une sans l'autre
-- laisserait une compétence fusionnée encore proposée à la saisie (CA-6).
ALTER TABLE "skill"
  ADD CONSTRAINT "skill_merge_coherente" CHECK (
    "merged_into_id" IS NULL
    OR ("merged_into_id" <> "id" AND "status" = 'ARCHIVED')
  );

-- Le niveau tient dans l'échelle de **son** entreprise (CA-2).
--
-- Un `CHECK` ne peut pas lire `tenant.skill_level_max` — une sous-requête y
-- est interdite (HRP-093 l'a appris à ses dépens) —, donc la borne haute est
-- vérifiée par déclencheur et la borne basse, qui ne dépend de rien, par un
-- `CHECK`.
ALTER TABLE "employee_skill"
  ADD CONSTRAINT "employee_skill_level_min" CHECK ("level" >= 1);

CREATE OR REPLACE FUNCTION hrp_employee_skill_level_scale() RETURNS trigger AS $$
DECLARE
  maximum smallint;
BEGIN
  SELECT "skill_level_max" INTO maximum FROM "tenant" WHERE "id" = NEW."tenant_id";
  IF maximum IS NULL THEN
    RAISE EXCEPTION 'Entreprise introuvable pour la compétence employé %', NEW."id";
  END IF;
  IF NEW."level" > maximum THEN
    RAISE EXCEPTION 'Niveau % hors échelle (maximum %) pour l''entreprise %',
      NEW."level", maximum, NEW."tenant_id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER employee_skill_level_scale
  BEFORE INSERT OR UPDATE OF "level", "tenant_id" ON "employee_skill"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_skill_level_scale();

-- Une confirmation se date et se signe, ou n'existe pas (CA-3).
--
-- Deux colonnes et non un booléen : « confirmée » sans dire par qui ni quand
-- ne se défend pas six mois plus tard — et l'une sans l'autre est une
-- confirmation à moitié écrite.
ALTER TABLE "employee_skill"
  ADD CONSTRAINT "employee_skill_confirmation_complete" CHECK (
    ("confirmed_by_user_id" IS NULL) = ("confirmed_at" IS NULL)
  );

-- La compétence et l'employé appartiennent à la **même** entreprise.
--
-- La clé étrangère ne dit rien du `tenant_id` de la ligne visée (HRP-036,
-- même trou, même bouchon).
CREATE OR REPLACE FUNCTION hrp_employee_skill_meme_tenant() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "employee" WHERE "id" = NEW."employee_id" AND "tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'Dossier % hors de l''entreprise %', NEW."employee_id", NEW."tenant_id";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "skill" WHERE "id" = NEW."skill_id" AND "tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'Compétence % hors de l''entreprise %', NEW."skill_id", NEW."tenant_id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER employee_skill_meme_tenant
  BEFORE INSERT OR UPDATE OF "employee_id", "skill_id", "tenant_id" ON "employee_skill"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_skill_meme_tenant();

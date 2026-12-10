-- HRP-130 — Extraction de compétences assistée, avec vérification humaine.
--
-- Une **proposition, jamais une association** (CA-1) : rien ici n'écrit dans
-- `employee_skill`, sinon le drapeau `assisted_extraction` que la porte de
-- HRP-105 pose quand une personne valide. Le texte du document n'est stocké
-- nulle part ; seul un extrait justificatif vit sur la proposition, et il est
-- effacé dès qu'elle est tranchée ou qu'elle expire.

-- CreateEnum
CREATE TYPE "extraction_competences_statut" AS ENUM ('TERMINEE', 'ECHEC');

-- CreateEnum
CREATE TYPE "extraction_proposition_statut" AS ENUM ('PROPOSEE', 'VALIDEE', 'REJETEE', 'EXPIREE');

-- AlterTable
ALTER TABLE "employee_skill" ADD COLUMN     "assisted_extraction" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "politique_prime" ALTER COLUMN "eligible_department_ids" DROP DEFAULT,
ALTER COLUMN "eligible_grade_ids" DROP DEFAULT,
ALTER COLUMN "eligible_site_ids" DROP DEFAULT,
ALTER COLUMN "eligible_statuses" DROP DEFAULT;

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "skill_extraction_accepted_at" TIMESTAMP(3),
ADD COLUMN     "skill_extraction_accepted_by_user_id" UUID,
ADD COLUMN     "skill_extraction_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "skill_extraction_provider" VARCHAR(40);

-- CreateTable
CREATE TABLE "extraction_competences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "document_id" UUID,
    "document_title" VARCHAR(200) NOT NULL,
    "provider_code" VARCHAR(40) NOT NULL,
    "status" "extraction_competences_statut" NOT NULL,
    "failure_reason" VARCHAR(40),
    "characters_sent" INTEGER NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "redactions" JSONB NOT NULL DEFAULT '{}',
    "launched_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extraction_competences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_proposition" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "extraction_id" UUID NOT NULL,
    "rank" SMALLINT NOT NULL,
    "detected_label" VARCHAR(120) NOT NULL,
    "excerpt" VARCHAR(400),
    "confidence" SMALLINT NOT NULL,
    "matched_skill_id" UUID,
    "similarity" SMALLINT,
    "status" "extraction_proposition_statut" NOT NULL DEFAULT 'PROPOSEE',
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "employee_skill_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extraction_proposition_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "extraction_competences_tenant_id_employee_id_created_at_idx" ON "extraction_competences"("tenant_id", "employee_id", "created_at");

-- CreateIndex
CREATE INDEX "extraction_proposition_status_created_at_idx" ON "extraction_proposition"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_proposition_tenant_id_extraction_id_rank_key" ON "extraction_proposition"("tenant_id", "extraction_id", "rank");

-- AddForeignKey
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_skill_extraction_accepted_by_user_id_fkey" FOREIGN KEY ("skill_extraction_accepted_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "employee_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_launched_by_user_id_fkey" FOREIGN KEY ("launched_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extraction_competences"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_matched_skill_id_fkey" FOREIGN KEY ("matched_skill_id") REFERENCES "skill"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_employee_skill_id_fkey" FOREIGN KEY ("employee_skill_id") REFERENCES "employee_skill"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Contraintes
-- ---------------------------------------------------------------------------

-- CA-6 — activée suppose un fournisseur nommé et des conditions acceptées.
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_extraction_conditions_check"
  CHECK (NOT "skill_extraction_enabled"
         OR ("skill_extraction_provider" IS NOT NULL AND "skill_extraction_accepted_at" IS NOT NULL));

-- Un échec dit pourquoi ; une analyse terminée n'a pas de motif d'échec.
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_echec_check"
  CHECK (("status" = 'ECHEC') = ("failure_reason" IS NOT NULL));
ALTER TABLE "extraction_competences" ADD CONSTRAINT "extraction_competences_caracteres_check"
  CHECK ("characters_sent" >= 0);

ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_confiance_check"
  CHECK ("confidence" BETWEEN 0 AND 100);
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_similarite_check"
  CHECK ("similarity" IS NULL OR "similarity" BETWEEN 0 AND 100);
-- Un rapprochement porte sa similarité. L'inverse ne tient pas : une
-- compétence supprimée depuis laisse la similarité sans cible.
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_rapprochement_check"
  CHECK ("matched_skill_id" IS NULL OR "similarity" IS NOT NULL);
-- Une décision humaine a un auteur et une date ; une expiration n'en a pas.
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_decision_check"
  CHECK (("status" IN ('VALIDEE', 'REJETEE')) = ("decided_at" IS NOT NULL));
-- L'extrait ne survit pas à la décision : c'est un morceau du document.
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_extrait_check"
  CHECK ("status" = 'PROPOSEE' OR "excerpt" IS NULL);
-- Seule une validation écrit une ligne de compétence.
ALTER TABLE "extraction_proposition" ADD CONSTRAINT "extraction_proposition_ligne_check"
  CHECK ("employee_skill_id" IS NULL OR "status" = 'VALIDEE');

-- ---------------------------------------------------------------------------
-- Cohérence d'entreprise — une clé étrangère ne dit rien du `tenant_id` visé
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_extraction_competences_entreprise() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'extraction_competences' THEN
    IF NOT EXISTS (SELECT 1 FROM "employee" e WHERE e."id" = NEW."employee_id" AND e."tenant_id" = NEW."tenant_id")
       OR (NEW."document_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "employee_document" d
             WHERE d."id" = NEW."document_id" AND d."tenant_id" = NEW."tenant_id"
               AND d."employee_id" = NEW."employee_id")) THEN
      RAISE EXCEPTION 'une analyse porte sur un document du dossier analysé, dans son entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'extraction_proposition' THEN
    IF NOT EXISTS (SELECT 1 FROM "extraction_competences" x WHERE x."id" = NEW."extraction_id" AND x."tenant_id" = NEW."tenant_id")
       OR (NEW."matched_skill_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "skill" s WHERE s."id" = NEW."matched_skill_id" AND s."tenant_id" = NEW."tenant_id"))
       OR (NEW."employee_skill_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "employee_skill" k
             JOIN "extraction_competences" x ON x."id" = NEW."extraction_id"
             WHERE k."id" = NEW."employee_skill_id" AND k."tenant_id" = NEW."tenant_id"
               AND k."employee_id" = x."employee_id")) THEN
      RAISE EXCEPTION 'une proposition ne cite que des lignes de son entreprise et du dossier analysé'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "extraction_competences_entreprise"
  BEFORE INSERT OR UPDATE ON "extraction_competences"
  FOR EACH ROW EXECUTE FUNCTION hrp_extraction_competences_entreprise();

CREATE TRIGGER "extraction_proposition_entreprise"
  BEFORE INSERT OR UPDATE ON "extraction_proposition"
  FOR EACH ROW EXECUTE FUNCTION hrp_extraction_competences_entreprise();

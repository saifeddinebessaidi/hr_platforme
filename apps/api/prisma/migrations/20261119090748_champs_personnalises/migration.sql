-- CreateEnum
CREATE TYPE "custom_field_type" AS ENUM ('TEXT', 'NUMBER', 'DATE', 'LIST', 'BOOLEAN');

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "employee_editable_fields" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "custom_field" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "type" "custom_field_type" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "employee_editable" BOOLEAN NOT NULL DEFAULT false,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "status" "structure_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_field_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_field_tenant_id_status_idx" ON "custom_field"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "custom_field_tenant_id_code_key" ON "custom_field"("tenant_id", "code");

-- AddForeignKey
ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Garde-fous posés en base — HRP-035
--
-- Les mêmes règles sont déjà portées par les schémas Zod et par le service.
-- Elles sont répétées ici pour la raison de `HRP-022` : **l'écran n'est pas
-- le seul chemin d'écriture**. Un import, une migration de données ou une
-- main sur la base contourneraient l'application ; ils ne contournent pas une
-- contrainte.
-- ---------------------------------------------------------------------------

-- CA-5 — on ne confie pas à l'employé l'écriture d'un champ qu'il n'a pas le
-- droit de relire.
ALTER TABLE "custom_field"
  ADD CONSTRAINT "custom_field_sensitive_not_editable"
  CHECK (NOT ("sensitive" AND "employee_editable"));

-- CA-4 — un champ `LIST` énumère ses valeurs ; les autres types n'en portent
-- aucune. Sans cela, un menu déroulant sans choix, ou une liste que rien ne
-- vérifie.
ALTER TABLE "custom_field"
  ADD CONSTRAINT "custom_field_options_match_type"
  CHECK (
    ("type" = 'LIST' AND array_length("options", 1) >= 1)
    OR ("type" <> 'LIST' AND COALESCE(array_length("options", 1), 0) = 0)
  );

-- CA-3 — liste noire absolue de `RG-EMP-04`. Poste, manager, salaire et
-- statut n'entrent jamais dans la liste des champs modifiables par
-- l'employé, pas même par une erreur de configuration. La liste reprend les
-- variantes de nom : une contrainte qui ne connaîtrait que `managerId`
-- laisserait passer `manager`.
ALTER TABLE "tenant"
  ADD CONSTRAINT "tenant_employee_editable_fields_excludes_hr_only"
  CHECK (
    NOT ("employee_editable_fields" && ARRAY[
      'poste', 'posteId',
      'manager', 'managerId',
      'salaire', 'salaireBrut',
      'statut',
      'departement', 'departementId',
      'grade', 'gradeId',
      'site', 'siteId',
      'dateEmbauche', 'dateSortie',
      'matricule'
    ]::TEXT[])
  );

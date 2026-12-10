-- Correspondance de colonnes enregistrée pour les imports (HRP-047, CA-5).
--
-- Une ligne par entreprise : le critère demande de ne pas refaire la
-- correspondance au prochain import, pas de gérer un catalogue de formats.
CREATE TABLE "import_mapping" (
  "id"         uuid NOT NULL,
  "tenant_id"  uuid NOT NULL,
  "mapping"    jsonb NOT NULL,
  "updated_at" timestamp(3) NOT NULL,

  CONSTRAINT "import_mapping_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "import_mapping"
  ADD CONSTRAINT "import_mapping_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "import_mapping_tenant_id_key" ON "import_mapping" ("tenant_id");

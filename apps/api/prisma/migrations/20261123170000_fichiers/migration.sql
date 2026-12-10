-- Socle de stockage de fichiers (HRP-044).

CREATE TYPE "file_type" AS ENUM ('PDF', 'PNG', 'JPEG', 'DOCX', 'XLSX', 'CSV');
CREATE TYPE "file_domain" AS ENUM ('employe_document', 'conge_justificatif', 'import');

CREATE TABLE "file" (
  "id"                  uuid NOT NULL,
  "tenant_id"           uuid NOT NULL,
  "storage_key"         varchar(255) NOT NULL,
  "original_name"       varchar(255) NOT NULL,
  "file_type"           "file_type" NOT NULL,
  "size_bytes"          integer NOT NULL,
  "checksum"            char(64) NOT NULL,
  "domain"              "file_domain" NOT NULL,
  "uploaded_by_user_id" uuid,
  "created_at"          timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "file_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "file"
  ADD CONSTRAINT "file_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "file"
  ADD CONSTRAINT "file_uploaded_by_user_id_fkey"
  FOREIGN KEY ("uploaded_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "file_storage_key_key" ON "file" ("storage_key");
CREATE INDEX "file_tenant_id_domain_created_at_idx" ON "file" ("tenant_id", "domain", "created_at");

-- La clé **porte le tenant** (`CA-1`), et la base le vérifie : un fichier rangé
-- sous le préfixe d'une autre entreprise serait une erreur d'isolation
-- silencieuse, exactement ce que ce chemin existe pour rendre visible.
ALTER TABLE "file" ADD CONSTRAINT "file_storage_key_porte_le_tenant"
  CHECK ("storage_key" LIKE 'tenant/' || "tenant_id"::text || '/%');

-- Une taille nulle ou négative n'est pas un fichier.
ALTER TABLE "file" ADD CONSTRAINT "file_size_positive" CHECK ("size_bytes" > 0);

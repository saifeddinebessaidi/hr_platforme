-- Documents de l'employé et historique de consultation (HRP-045).

CREATE TYPE "document_category" AS ENUM ('CONTRAT', 'AVENANT', 'ATTESTATION', 'DIPLOME', 'AUTRE');
CREATE TYPE "document_sensitivity" AS ENUM ('NORMAL', 'SENSIBLE', 'CONFIDENTIEL_RH');

CREATE TABLE "employee_document" (
  "id"                  uuid NOT NULL,
  "tenant_id"           uuid NOT NULL,
  "employee_id"         uuid NOT NULL,
  "file_id"             uuid NOT NULL,
  "title"               varchar(200) NOT NULL,
  "category"            "document_category" NOT NULL,
  "sensitivity"         "document_sensitivity" NOT NULL DEFAULT 'NORMAL',
  "visible_to_employee" boolean NOT NULL DEFAULT true,
  "shared_with_manager" boolean NOT NULL DEFAULT false,
  "expires_on"          date,
  "uploaded_by_user_id" uuid,
  "created_at"          timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "employee_document_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "employee_document"
  ADD CONSTRAINT "employee_document_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_document"
  ADD CONSTRAINT "employee_document_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `RESTRICT` : supprimer le fichier sans sa fiche laisserait une ligne qui
-- désigne le vide.
ALTER TABLE "employee_document"
  ADD CONSTRAINT "employee_document_file_id_fkey"
  FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_document"
  ADD CONSTRAINT "employee_document_uploaded_by_user_id_fkey"
  FOREIGN KEY ("uploaded_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "employee_document_file_id_key" ON "employee_document" ("file_id");
CREATE INDEX "employee_document_tenant_id_employee_id_category_idx"
  ON "employee_document" ("tenant_id", "employee_id", "category");

-- Un document **confidentiel RH** n'est jamais partagé avec la hiérarchie.
-- La règle est d'abord dans la fonction pure `peutVoirLeDocument`, qui décide
-- à la lecture ; elle est répétée ici parce qu'un drapeau posé à l'écriture
-- par un autre chemin rendrait cette décision moins lisible qu'elle ne l'est.
ALTER TABLE "employee_document" ADD CONSTRAINT "employee_document_confidentiel_non_partage"
  CHECK ("sensitivity" <> 'CONFIDENTIEL_RH' OR "shared_with_manager" = false);

-- ---------------------------------------------------------------------------
-- Historique de consultation
-- ---------------------------------------------------------------------------
--
-- C'est cette table qui distingue un dossier RH d'un partage de fichiers :
-- « qui a ouvert mon contrat, et quand ? » doit trouver une réponse.
CREATE TABLE "document_access_log" (
  "id"            uuid NOT NULL,
  "tenant_id"     uuid NOT NULL,
  "document_id"   uuid NOT NULL,
  "actor_user_id" uuid,
  "ip_address"    inet,
  "accessed_at"   timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "document_access_log_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "document_access_log"
  ADD CONSTRAINT "document_access_log_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CASCADE` : l'historique d'un document supprimé n'a plus d'objet. Ce que la
-- plateforme conserve du geste de suppression est dans le journal d'audit,
-- qui, lui, ne s'efface pas (`HRP-026`).
ALTER TABLE "document_access_log"
  ADD CONSTRAINT "document_access_log_document_id_fkey"
  FOREIGN KEY ("document_id") REFERENCES "employee_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "document_access_log"
  ADD CONSTRAINT "document_access_log_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "document_access_log_tenant_id_document_id_accessed_at_idx"
  ON "document_access_log" ("tenant_id", "document_id", "accessed_at");

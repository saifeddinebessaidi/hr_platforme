-- HRP-132 — générateur de rapports configurable (EXI-REP-04).

-- CreateEnum
CREATE TYPE "rapport_compose_execution_statut" AS ENUM ('EN_ATTENTE', 'EN_COURS', 'TERMINEE', 'ECHEC');

-- CreateTable
CREATE TABLE "rapport_compose" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "definition" JSONB NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "archived_at" TIMESTAMP(3),

CONSTRAINT "rapport_compose_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rapport_compose_partage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "shared_by_user_id" UUID NOT NULL,
    "shared_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "rapport_compose_partage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rapport_compose_execution" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "report_id" UUID,
    "requested_by_user_id" UUID NOT NULL,
    "gate" VARCHAR(16) NOT NULL,
    "definition" JSONB NOT NULL,
    "estimate" JSONB NOT NULL,
    "status" "rapport_compose_execution_statut" NOT NULL DEFAULT 'EN_ATTENTE',
    "result" JSONB,
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),

CONSTRAINT "rapport_compose_execution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rapport_compose_tenant_id_created_by_user_id_idx" ON "rapport_compose"("tenant_id", "created_by_user_id");

-- CreateIndex
CREATE INDEX "rapport_compose_partage_tenant_id_user_id_idx" ON "rapport_compose_partage"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "rapport_compose_partage_tenant_id_report_id_user_id_key" ON "rapport_compose_partage"("tenant_id", "report_id", "user_id");

-- CreateIndex
CREATE INDEX "rapport_compose_execution_status_created_at_idx" ON "rapport_compose_execution"("status", "created_at");

-- CreateIndex
CREATE INDEX "rapport_compose_execution_tenant_id_requested_by_user_id_cr_idx" ON "rapport_compose_execution"("tenant_id", "requested_by_user_id", "created_at");

-- AddForeignKey
ALTER TABLE "rapport_compose" ADD CONSTRAINT "rapport_compose_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose" ADD CONSTRAINT "rapport_compose_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_partage" ADD CONSTRAINT "rapport_compose_partage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_partage" ADD CONSTRAINT "rapport_compose_partage_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "rapport_compose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_partage" ADD CONSTRAINT "rapport_compose_partage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_partage" ADD CONSTRAINT "rapport_compose_partage_shared_by_user_id_fkey" FOREIGN KEY ("shared_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_execution" ADD CONSTRAINT "rapport_compose_execution_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_execution" ADD CONSTRAINT "rapport_compose_execution_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "rapport_compose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_compose_execution" ADD CONSTRAINT "rapport_compose_execution_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Ce que le service dit déjà, tenu en base (`HRP-035`, `HRP-106`).
-- ---------------------------------------------------------------------------

ALTER TABLE "rapport_compose"
  ADD CONSTRAINT "rapport_compose_nom" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  -- `CA-7` — une définition est un objet versionné, jamais un texte : il
  -- n'existe aucune forme sous laquelle une requête libre y entrerait.
  ADD CONSTRAINT "rapport_compose_definition" CHECK (
    jsonb_typeof("definition") = 'object' AND "definition" ->> 'version' = '1'
  );

ALTER TABLE "rapport_compose_execution"
  ADD CONSTRAINT "rapport_compose_execution_porte" CHECK ("gate" IN ('RH', 'EQUIPE')),
  ADD CONSTRAINT "rapport_compose_execution_definition" CHECK (
    jsonb_typeof("definition") = 'object' AND "definition" ->> 'version' = '1'
  ),
  -- Un résultat n'existe que terminé, et une exécution terminée en a un.
  ADD CONSTRAINT "rapport_compose_execution_resultat" CHECK (
    ("status" = 'TERMINEE') = ("result" IS NOT NULL)
  ),
  ADD CONSTRAINT "rapport_compose_execution_fin" CHECK (
    ("status" IN ('TERMINEE', 'ECHEC')) = ("finished_at" IS NOT NULL)
    AND ("status" <> 'TERMINEE' OR "expires_at" IS NOT NULL)
  );

-- On ne se partage pas un rapport à soi-même : l'auteur le lit déjà.
CREATE OR REPLACE FUNCTION hrp_rapport_compose_entreprise() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'rapport_compose' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."created_by_user_id" AND u."tenant_id" = NEW."tenant_id") THEN
      RAISE EXCEPTION 'un rapport composé a pour auteur un compte de son entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'rapport_compose_partage' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."user_id" AND u."tenant_id" = NEW."tenant_id")
       OR NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."shared_by_user_id" AND u."tenant_id" = NEW."tenant_id")
       OR NOT EXISTS (SELECT 1 FROM "rapport_compose" r WHERE r."id" = NEW."report_id" AND r."tenant_id" = NEW."tenant_id") THEN
      RAISE EXCEPTION 'un rapport se partage entre comptes de son entreprise (CA-3)'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "rapport_compose" r WHERE r."id" = NEW."report_id" AND r."created_by_user_id" = NEW."user_id") THEN
      RAISE EXCEPTION 'l''auteur d''un rapport ne figure pas parmi ses destinataires'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'rapport_compose_execution' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."requested_by_user_id" AND u."tenant_id" = NEW."tenant_id")
       OR (NEW."report_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "rapport_compose" r WHERE r."id" = NEW."report_id" AND r."tenant_id" = NEW."tenant_id")) THEN
      RAISE EXCEPTION 'une exécution est demandée par un compte de l''entreprise du rapport'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "rapport_compose_entreprise"
  BEFORE INSERT OR UPDATE ON "rapport_compose"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_compose_entreprise();

CREATE TRIGGER "rapport_compose_partage_entreprise"
  BEFORE INSERT OR UPDATE ON "rapport_compose_partage"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_compose_entreprise();

CREATE TRIGGER "rapport_compose_execution_entreprise"
  BEFORE INSERT ON "rapport_compose_execution"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_compose_entreprise();

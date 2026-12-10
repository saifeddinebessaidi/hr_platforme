-- HRP-134 — intégration paie : jetons de service.

-- CreateTable
CREATE TABLE "jeton_service" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "hint" VARCHAR(16) NOT NULL,
    "scopes" VARCHAR(40)[],
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" UUID,

    CONSTRAINT "jeton_service_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jeton_service_token_hash_key" ON "jeton_service"("token_hash");

-- CreateIndex
CREATE INDEX "jeton_service_tenant_id_revoked_at_idx" ON "jeton_service"("tenant_id", "revoked_at");

-- AddForeignKey
ALTER TABLE "jeton_service" ADD CONSTRAINT "jeton_service_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jeton_service" ADD CONSTRAINT "jeton_service_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jeton_service" ADD CONSTRAINT "jeton_service_revoked_by_user_id_fkey" FOREIGN KEY ("revoked_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Ce que le service dit déjà, tenu en base (`HRP-035`, `HRP-106`) : un jeton
-- porte au moins un périmètre, **et seulement des périmètres déclarés** —
-- un périmètre écrit par une autre porte que le service n'ouvrirait rien de
-- plus, mais il ne doit pas exister.
ALTER TABLE "jeton_service"
  ADD CONSTRAINT "jeton_service_perimetres_chk"
    CHECK (cardinality("scopes") >= 1 AND "scopes" <@ ARRAY['paie.lecture']::varchar(40)[]),
  ADD CONSTRAINT "jeton_service_expiration_chk" CHECK ("expires_at" > "created_at"),
  ADD CONSTRAINT "jeton_service_revocation_chk"
    CHECK ("revoked_by_user_id" IS NULL OR "revoked_at" IS NOT NULL),
  ADD CONSTRAINT "jeton_service_empreinte_chk" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');

-- Un jeton ne change pas : seuls sa dernière utilisation et sa révocation
-- s'écrivent après sa naissance, et une révocation ne se défait pas —
-- rouvrir une porte fermée se fait en émettant un nouveau jeton, dont la
-- valeur est neuve. Les comptes cités sont de la même entreprise.
CREATE OR REPLACE FUNCTION hrp_jeton_service_fige() RETURNS trigger AS $$
BEGIN
  IF NEW."created_by_user_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."created_by_user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'hrp_jeton_service: compte d''une autre entreprise' USING ERRCODE = '23514';
  END IF;
  IF NEW."revoked_by_user_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."revoked_by_user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'hrp_jeton_service: compte d''une autre entreprise' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."tenant_id", NEW."name", NEW."token_hash", NEW."hint", NEW."scopes", NEW."expires_at", NEW."created_at")
       IS DISTINCT FROM
       (OLD."tenant_id", OLD."name", OLD."token_hash", OLD."hint", OLD."scopes", OLD."expires_at", OLD."created_at") THEN
      RAISE EXCEPTION 'hrp_jeton_service: un jeton ne se modifie pas' USING ERRCODE = '23514';
    END IF;
    IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
      RAISE EXCEPTION 'hrp_jeton_service: une révocation ne se défait pas' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_jeton_service_fige BEFORE INSERT OR UPDATE ON "jeton_service"
  FOR EACH ROW EXECUTE FUNCTION hrp_jeton_service_fige();

-- HRP-133 — Authentification unique (OIDC / SAML).
-- Généré par `prisma migrate diff`, restreint aux objets de ce ticket, puis
-- complété des contraintes que le schéma Prisma ne sait pas dire.

-- CreateEnum
CREATE TYPE "sso_protocole" AS ENUM ('OIDC', 'SAML');

-- CreateEnum
CREATE TYPE "sso_tentative_statut" AS ENUM ('EN_COURS', 'VALIDEE', 'SERVIE', 'ECHOUEE');

-- CreateTable
CREATE TABLE "configuration_sso" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "protocol" "sso_protocole" NOT NULL,
    "issuer" VARCHAR(2048) NOT NULL,
    "client_id" VARCHAR(255),
    "client_secret_sealed" TEXT,
    "authorization_endpoint" VARCHAR(2048),
    "token_endpoint" VARCHAR(2048),
    "jwks_uri" VARCHAR(2048),
    "sso_url" VARCHAR(2048),
    "certificate" TEXT,
    "email_attribute" VARCHAR(255),
    "domains" TEXT[],
    "provisioning" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "configuration_sso_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sso_compte_secours" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "configuration_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sso_compte_secours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sso_tentative" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "protocol" "sso_protocole" NOT NULL,
    "state_hash" CHAR(64) NOT NULL,
    "binding_hash" CHAR(64) NOT NULL,
    "nonce" VARCHAR(128),
    "code_verifier_sealed" TEXT,
    "request_id" VARCHAR(128),
    "status" "sso_tentative_statut" NOT NULL DEFAULT 'EN_COURS',
    "user_id" UUID,
    "failure_reason" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "sso_tentative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identite_sso" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "issuer" VARCHAR(2048) NOT NULL,
    "subject" VARCHAR(1024) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_login_at" TIMESTAMP(3),

    CONSTRAINT "identite_sso_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "configuration_sso_tenant_id_key" ON "configuration_sso"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "sso_compte_secours_tenant_id_user_id_key" ON "sso_compte_secours"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "sso_tentative_state_hash_key" ON "sso_tentative"("state_hash");

-- CreateIndex
CREATE INDEX "sso_tentative_expires_at_idx" ON "sso_tentative"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "identite_sso_tenant_id_issuer_subject_key" ON "identite_sso"("tenant_id", "issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "identite_sso_tenant_id_user_id_issuer_key" ON "identite_sso"("tenant_id", "user_id", "issuer");

-- AddForeignKey
ALTER TABLE "configuration_sso" ADD CONSTRAINT "configuration_sso_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_compte_secours" ADD CONSTRAINT "sso_compte_secours_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_compte_secours" ADD CONSTRAINT "sso_compte_secours_configuration_id_fkey" FOREIGN KEY ("configuration_id") REFERENCES "configuration_sso"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_compte_secours" ADD CONSTRAINT "sso_compte_secours_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_tentative" ADD CONSTRAINT "sso_tentative_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sso_tentative" ADD CONSTRAINT "sso_tentative_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identite_sso" ADD CONSTRAINT "identite_sso_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identite_sso" ADD CONSTRAINT "identite_sso_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chaque protocole a ses champs, et seulement les siens.
ALTER TABLE "configuration_sso" ADD CONSTRAINT "configuration_sso_protocole_check" CHECK (
  ("protocol" = 'OIDC'
    AND "client_id" IS NOT NULL AND "client_secret_sealed" IS NOT NULL
    AND "authorization_endpoint" IS NOT NULL AND "token_endpoint" IS NOT NULL
    AND "jwks_uri" IS NOT NULL
    AND "sso_url" IS NULL AND "certificate" IS NULL AND "email_attribute" IS NULL)
  OR
  ("protocol" = 'SAML'
    AND "sso_url" IS NOT NULL AND "certificate" IS NOT NULL
    AND "client_id" IS NULL AND "client_secret_sealed" IS NULL
    AND "authorization_endpoint" IS NULL AND "token_endpoint" IS NULL AND "jwks_uri" IS NULL)
);
ALTER TABLE "configuration_sso" ADD CONSTRAINT "configuration_sso_domaines_check"
  CHECK (cardinality("domains") BETWEEN 1 AND 20);
ALTER TABLE "configuration_sso" ADD CONSTRAINT "configuration_sso_activation_check"
  CHECK ("enabled" = ("enabled_at" IS NOT NULL));

ALTER TABLE "sso_tentative" ADD CONSTRAINT "sso_tentative_protocole_check" CHECK (
  ("protocol" = 'OIDC' AND "nonce" IS NOT NULL AND "code_verifier_sealed" IS NOT NULL AND "request_id" IS NULL)
  OR ("protocol" = 'SAML' AND "request_id" IS NOT NULL AND "nonce" IS NULL AND "code_verifier_sealed" IS NULL)
);
ALTER TABLE "sso_tentative" ADD CONSTRAINT "sso_tentative_compte_check"
  CHECK ("status" <> 'VALIDEE' OR "user_id" IS NOT NULL);
ALTER TABLE "sso_tentative" ADD CONSTRAINT "sso_tentative_fin_check"
  CHECK (("status" IN ('SERVIE', 'ECHOUEE')) = ("finished_at" IS NOT NULL));

-- Cohérence d'entreprise : une clé étrangère ne dit rien du `tenant_id` de la
-- ligne visée (`HRP-036`).
CREATE OR REPLACE FUNCTION hrp_sso_entreprise() RETURNS trigger AS $$
BEGIN
  IF NEW."user_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'hrp_sso_entreprise: compte d''une autre entreprise' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'sso_compte_secours' AND NOT EXISTS (
    SELECT 1 FROM "configuration_sso" c WHERE c."id" = NEW."configuration_id" AND c."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'hrp_sso_entreprise: configuration d''une autre entreprise' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_sso_compte_secours_entreprise BEFORE INSERT OR UPDATE ON "sso_compte_secours"
  FOR EACH ROW EXECUTE FUNCTION hrp_sso_entreprise();
CREATE TRIGGER hrp_identite_sso_entreprise BEFORE INSERT OR UPDATE ON "identite_sso"
  FOR EACH ROW EXECUTE FUNCTION hrp_sso_entreprise();
CREATE TRIGGER hrp_sso_tentative_entreprise BEFORE INSERT OR UPDATE ON "sso_tentative"
  FOR EACH ROW EXECUTE FUNCTION hrp_sso_entreprise();

-- `CA-4`, posée une seconde fois : une configuration active garde au moins
-- un compte de secours. Contrainte **différée** à la fin de la transaction,
-- parce que le service réécrit le jeu de secours en entier (supprimer puis
-- insérer) et qu'entre les deux il n'en reste aucun.
CREATE OR REPLACE FUNCTION hrp_sso_secours_requis() RETURNS trigger AS $$
DECLARE
  config_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'configuration_sso' THEN
    config_id := NEW."id";
  ELSE
    config_id := OLD."configuration_id";
  END IF;
  IF EXISTS (
    SELECT 1 FROM "configuration_sso" c
    WHERE c."id" = config_id AND c."enabled"
      AND NOT EXISTS (SELECT 1 FROM "sso_compte_secours" s WHERE s."configuration_id" = c."id")
  ) THEN
    RAISE EXCEPTION 'hrp_sso_secours_requis: authentification unique active sans compte de secours'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER hrp_configuration_sso_secours
  AFTER INSERT OR UPDATE ON "configuration_sso"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION hrp_sso_secours_requis();
CREATE CONSTRAINT TRIGGER hrp_sso_compte_secours_retrait
  AFTER DELETE ON "sso_compte_secours"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION hrp_sso_secours_requis();

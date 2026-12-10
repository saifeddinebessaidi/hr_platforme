-- CreateTable
CREATE TABLE "invitation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "invited_by_id" UUID,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invitation_token_hash_key" ON "invitation"("token_hash");

-- CreateIndex
CREATE INDEX "invitation_tenant_id_user_id_idx" ON "invitation"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "invitation_tenant_id_expires_at_idx" ON "invitation"("tenant_id", "expires_at");

-- AddForeignKey
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_invited_by_id_fkey" FOREIGN KEY ("invited_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Un seul lien valide à la fois — HRP-023, CA-4
--
-- Index unique partiel : un compte ne peut pas avoir deux invitations en
-- attente. Le renvoi consomme la précédente dans la même transaction ; cet
-- index garantit qu'aucun chemin — concurrence comprise — n'en laisse deux
-- ouvertes, ce qu'une vérification applicative ne peut pas promettre.
--
-- Non exprimable en Prisma, comme l'index partiel des comptes opérateur.
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX "invitation_en_attente_unique"
  ON "invitation" ("tenant_id", "user_id")
  WHERE "used_at" IS NULL;

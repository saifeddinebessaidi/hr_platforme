-- CreateTable
CREATE TABLE "notification" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "type" VARCHAR(80) NOT NULL,
    "message_key" VARCHAR(120) NOT NULL,
    "variables" JSONB,
    "resource_type" VARCHAR(64) NOT NULL,
    "resource_id" VARCHAR(64),
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_tenant_id_recipient_user_id_read_at_created_at_idx" ON "notification"("tenant_id", "recipient_user_id", "read_at", "created_at");

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Déduplication des notifications — HRP-028, CA-4
--
-- Index unique **partiel** : deux notifications de même type sur la même
-- ressource ne coexistent pas chez un destinataire tant que la première n'est
-- pas lue. Le rejeu d'un événement n'en crée donc pas une seconde.
--
-- Partiel, et non total : une fois la première lue et traitée, un nouvel
-- événement sur la même ressource — une évaluation rouverte, une demande
-- de congé modifiée — mérite d'être annoncé. Un index total le ferait taire.
--
-- `COALESCE` sur la ressource : en SQL deux NULL sont distincts, et sans lui
-- les notifications sans ressource précise échapperaient à la déduplication.
--
-- Non exprimable en Prisma, comme l'index partiel des comptes opérateur.
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX "notification_non_lue_unique"
  ON "notification" ("tenant_id", "recipient_user_id", "type", COALESCE("resource_id", ''))
  WHERE "read_at" IS NULL;

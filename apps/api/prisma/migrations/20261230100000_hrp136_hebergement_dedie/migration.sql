-- HRP-136 — Isolation renforcée par base dédiée.
--
-- Dans la base partagée, la ligne `tenant` devient le **registre** du routeur :
-- mode d'hébergement et clé de la base dédiée. La chaîne de connexion n'y
-- figure jamais — elle vit dans l'environnement (`DATABASE_URL__<CLE>`).

-- CreateEnum
CREATE TYPE "tenant_hosting_mode" AS ENUM ('SHARED', 'MIGRATING', 'DEDICATED');

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "database_key" VARCHAR(31),
ADD COLUMN     "hosting_changed_at" TIMESTAMP(3),
ADD COLUMN     "hosting_mode" "tenant_hosting_mode" NOT NULL DEFAULT 'SHARED';

-- Une entreprise partagée n'a pas de base dédiée, une entreprise dédiée ou en
-- bascule en a une : sans cette contrainte, `DEDICATED` sans clé serait un
-- routage impossible écrit en base, et le routeur devrait choisir un repli.
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_hebergement_coherent"
  CHECK (("hosting_mode" = 'SHARED') = ("database_key" IS NULL));

-- La clé est un nom court, la même forme que `CLE_BASE_PATTERN` : elle compose
-- le nom d'une variable d'environnement, et rien d'autre ne doit y entrer.
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_database_key_forme"
  CHECK ("database_key" IS NULL OR "database_key" ~ '^[a-z][a-z0-9_]{1,30}$');

CREATE INDEX "tenant_hosting_mode_idx" ON "tenant" ("hosting_mode") WHERE "hosting_mode" <> 'SHARED';

-- Assistant de mise en route (HRP-048).
--
-- La table ne stocke que des **déclarations** : « j'ai relu le profil », « je
-- passe cette étape ». Tout ce qui se déduit des données l'est — « il existe au
-- moins un site » se vérifie, là où un drapeau mentirait dès qu'on supprime ce
-- qu'on venait de créer.

CREATE TYPE "setup_step_status" AS ENUM ('A_FAIRE', 'TERMINEE', 'PASSEE');

CREATE TABLE "tenant_setup_step" (
  "id"         uuid NOT NULL,
  "tenant_id"  uuid NOT NULL,
  "step"       varchar(32) NOT NULL,
  "status"     "setup_step_status" NOT NULL,
  "updated_at" timestamp(3) NOT NULL,

  CONSTRAINT "tenant_setup_step_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "tenant_setup_step"
  ADD CONSTRAINT "tenant_setup_step_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "tenant_setup_step_tenant_id_step_key"
  ON "tenant_setup_step" ("tenant_id", "step");

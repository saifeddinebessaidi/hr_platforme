-- Changements structurants à quatre yeux.
--
-- Qui modifie le poste, le département, le site, le grade ou le manager d'un
-- dossier ne l'applique pas : la modification attend ici qu'une autre
-- personne l'approuve. Ce que le service dit, la base le redit — l'écran
-- n'est pas le seul chemin d'écriture (HRP-035, HRP-063, HRP-106).

CREATE TYPE "employee_change_request_status" AS ENUM ('EN_ATTENTE', 'APPROUVEE', 'REJETEE', 'ANNULEE');

CREATE TABLE "employee_change_request" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "before" JSONB NOT NULL,
    "changes" JSONB NOT NULL,
    "effective_on" DATE,
    "request_reason" VARCHAR(500),
    "status" "employee_change_request_status" NOT NULL DEFAULT 'EN_ATTENTE',
    "requested_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decision_reason" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_change_request_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "employee_change_request_tenant_id_status_created_at_idx"
    ON "employee_change_request"("tenant_id", "status", "created_at");

CREATE INDEX "employee_change_request_tenant_id_employee_id_idx"
    ON "employee_change_request"("tenant_id", "employee_id");

ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_requested_by_user_id_fkey"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_decided_by_user_id_fkey"
    FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une seule demande en attente par dossier : deux demandes concurrentes
-- sur le même manager laisseraient l'approbateur choisir sans voir l'autre.
CREATE UNIQUE INDEX "employee_change_request_une_en_attente"
    ON "employee_change_request"("tenant_id", "employee_id")
    WHERE "status" = 'EN_ATTENTE';

-- Nul ne tranche sa propre demande.
ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_quatre_yeux"
    CHECK ("decided_by_user_id" IS NULL OR "decided_by_user_id" <> "requested_by_user_id");

-- En attente : rien de tranché. Approuvée ou rejetée : un décideur et une
-- date. Annulée par son auteur : une date, aucun décideur — sans quoi le
-- `CHECK` précédent aurait refusé l'annulation.
ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_decision_complete"
    CHECK (
      ("status" = 'EN_ATTENTE' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL)
      OR ("status" IN ('APPROUVEE', 'REJETEE') AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
      OR ("status" = 'ANNULEE' AND "decided_by_user_id" IS NULL AND "decided_at" IS NOT NULL)
    );

-- Un rejet se justifie (dix caractères, comme un refus de congé, HRP-062).
ALTER TABLE "employee_change_request"
    ADD CONSTRAINT "employee_change_request_motif_rejet"
    CHECK ("status" <> 'REJETEE' OR length(btrim(coalesce("decision_reason", ''))) >= 10);

-- Les clés étrangères ne disent rien du `tenant_id` de la ligne visée
-- (HRP-036) : le dossier et les deux comptes appartiennent à l'entreprise.
CREATE OR REPLACE FUNCTION hrp_changement_dossier_meme_entreprise() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "employee" e WHERE e."id" = NEW."employee_id" AND e."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'employee_change_request: dossier d''une autre entreprise';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."requested_by_user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'employee_change_request: demandeur d''une autre entreprise';
  END IF;
  IF NEW."decided_by_user_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."decided_by_user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'employee_change_request: décideur d''une autre entreprise';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "hrp_changement_dossier_meme_entreprise"
    BEFORE INSERT OR UPDATE ON "employee_change_request"
    FOR EACH ROW EXECUTE FUNCTION hrp_changement_dossier_meme_entreprise();

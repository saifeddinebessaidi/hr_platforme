-- HRP-127 — délégation de la validation des congés.

-- CreateEnum
CREATE TYPE "delegation_domaine" AS ENUM ('CONGES');

CREATE TABLE "delegation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "domain" "delegation_domaine" NOT NULL DEFAULT 'CONGES',
    "delegator_user_id" UUID NOT NULL,
    "delegate_user_id" UUID NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" UUID,
    "effect_notified_at" TIMESTAMP(3),

    CONSTRAINT "delegation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delegation_tenant_id_delegator_user_id_domain_idx" ON "delegation"("tenant_id", "delegator_user_id", "domain");

-- CreateIndex
CREATE INDEX "delegation_tenant_id_delegate_user_id_domain_idx" ON "delegation"("tenant_id", "delegate_user_id", "domain");

-- AddForeignKey
ALTER TABLE "delegation" ADD CONSTRAINT "delegation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation" ADD CONSTRAINT "delegation_delegator_user_id_fkey" FOREIGN KEY ("delegator_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation" ADD CONSTRAINT "delegation_delegate_user_id_fkey" FOREIGN KEY ("delegate_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation" ADD CONSTRAINT "delegation_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegation" ADD CONSTRAINT "delegation_revoked_by_user_id_fkey" FOREIGN KEY ("revoked_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey

-- ---------------------------------------------------------------------------
-- Ce que le service dit déjà, tenu en base (`HRP-035`, `HRP-106`).
-- ---------------------------------------------------------------------------

ALTER TABLE "delegation"
  ADD CONSTRAINT "delegation_pas_soi_meme" CHECK ("delegator_user_id" <> "delegate_user_id"),
  ADD CONSTRAINT "delegation_dates" CHECK ("starts_on" <= "ends_on"),
  -- `DUREE_DELEGATION_MAX_JOURS` (180), bornes incluses.
  ADD CONSTRAINT "delegation_duree_max" CHECK ("ends_on" - "starts_on" < 180);

/*
 * Règles d'une délégation.
 *
 *  • Entreprise : délégant et délégataire sont des comptes **de l'entreprise**
 *    — la clé étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`).
 *  • Contenu figé : une délégation ne se réécrit pas, elle se révoque et se
 *    recrée. Seuls passent la révocation (une fois) et la réservation de
 *    prise d'effet.
 *  • Une seule profondeur (`CA-7`) et un seul remplaçant à la fois, sous un
 *    verrou consultatif par entreprise : deux créations simultanées A → B et
 *    B → C liraient sinon chacune une table où l'autre n'existe pas encore.
 */
CREATE OR REPLACE FUNCTION hrp_delegation_regles() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
       OR NEW."domain" IS DISTINCT FROM OLD."domain"
       OR NEW."delegator_user_id" IS DISTINCT FROM OLD."delegator_user_id"
       OR NEW."delegate_user_id" IS DISTINCT FROM OLD."delegate_user_id"
       OR NEW."starts_on" IS DISTINCT FROM OLD."starts_on"
       OR NEW."ends_on" IS DISTINCT FROM OLD."ends_on"
       OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
      RAISE EXCEPTION 'une délégation ne se réécrit pas : révoquez-la et créez-en une autre'
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."revoked_at" IS NOT NULL AND NEW."revoked_at" IS DISTINCT FROM OLD."revoked_at" THEN
      RAISE EXCEPTION 'une délégation révoquée ne se rouvre pas'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."delegator_user_id" AND u."tenant_id" = NEW."tenant_id")
     OR NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."delegate_user_id" AND u."tenant_id" = NEW."tenant_id") THEN
    RAISE EXCEPTION 'délégant et délégataire doivent appartenir à l''entreprise de la délégation'
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('hrp_delegation:' || NEW."tenant_id"::text, 0));

  IF EXISTS (
    SELECT 1 FROM "delegation" d
    WHERE d."tenant_id" = NEW."tenant_id"
      AND d."domain" = NEW."domain"
      AND d."id" <> NEW."id"
      AND d."revoked_at" IS NULL
      AND d."starts_on" <= NEW."ends_on"
      AND NEW."starts_on" <= d."ends_on"
      AND (d."delegate_user_id" = NEW."delegator_user_id"
           OR d."delegator_user_id" = NEW."delegate_user_id")
  ) THEN
    RAISE EXCEPTION 'délégation en chaîne refusée : une seule profondeur'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "delegation" d
    WHERE d."tenant_id" = NEW."tenant_id"
      AND d."domain" = NEW."domain"
      AND d."id" <> NEW."id"
      AND d."revoked_at" IS NULL
      AND d."starts_on" <= NEW."ends_on"
      AND NEW."starts_on" <= d."ends_on"
      AND d."delegator_user_id" = NEW."delegator_user_id"
  ) THEN
    RAISE EXCEPTION 'le délégant a déjà un remplaçant sur cette période'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "hrp_delegation_regles"
  BEFORE INSERT OR UPDATE ON "delegation"
  FOR EACH ROW EXECUTE FUNCTION hrp_delegation_regles();

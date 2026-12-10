-- HRP-129 — rapports planifiés par courriel (EXI-REP-04).

-- CreateEnum
CREATE TYPE "rapport_periodicite" AS ENUM ('HEBDOMADAIRE', 'MENSUELLE', 'TRIMESTRIELLE');

-- CreateEnum
CREATE TYPE "rapport_format_envoi" AS ENUM ('LIEN', 'CSV');

-- CreateEnum
CREATE TYPE "rapport_envoi_statut" AS ENUM ('EN_ATTENTE', 'ENVOYE', 'ECARTE', 'ECHEC');

-- AlterTable
ALTER TABLE "email_message" ADD COLUMN     "attachment_name" VARCHAR(255),
ADD COLUMN     "attachment_sealed" TEXT,
ADD COLUMN     "attachment_type" VARCHAR(100);

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "scheduled_report_attachments" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "rapport_planifie" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "indicator_code" VARCHAR(64) NOT NULL,
    "periodicity" "rapport_periodicite" NOT NULL,
    "run_day" SMALLINT NOT NULL,
    "department_id" UUID,
    "site_id" UUID,
    "format" "rapport_format_envoi" NOT NULL DEFAULT 'LIEN',
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "starts_on" DATE NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "suspended_at" TIMESTAMP(3),
    "suspension_reason" VARCHAR(32),

    CONSTRAINT "rapport_planifie_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rapport_planifie_destinataire" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "rapport_planifie_destinataire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rapport_passage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rapport_passage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rapport_envoi" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "status" "rapport_envoi_statut" NOT NULL DEFAULT 'EN_ATTENTE',
    "gate" VARCHAR(16),
    "exclusion_reason" VARCHAR(32),
    "population" INTEGER,
    "attachment" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "last_error" VARCHAR(500),
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rapport_envoi_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rapport_planifie_tenant_id_active_idx" ON "rapport_planifie"("tenant_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "rapport_planifie_destinataire_tenant_id_schedule_id_user_id_key" ON "rapport_planifie_destinataire"("tenant_id", "schedule_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "rapport_passage_tenant_id_schedule_id_due_on_key" ON "rapport_passage"("tenant_id", "schedule_id", "due_on");

-- CreateIndex
CREATE INDEX "rapport_envoi_status_next_attempt_at_idx" ON "rapport_envoi"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "rapport_envoi_tenant_id_run_id_recipient_user_id_key" ON "rapport_envoi"("tenant_id", "run_id", "recipient_user_id");

-- AddForeignKey
ALTER TABLE "rapport_planifie" ADD CONSTRAINT "rapport_planifie_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie" ADD CONSTRAINT "rapport_planifie_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie" ADD CONSTRAINT "rapport_planifie_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie" ADD CONSTRAINT "rapport_planifie_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie_destinataire" ADD CONSTRAINT "rapport_planifie_destinataire_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie_destinataire" ADD CONSTRAINT "rapport_planifie_destinataire_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "rapport_planifie"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_planifie_destinataire" ADD CONSTRAINT "rapport_planifie_destinataire_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_passage" ADD CONSTRAINT "rapport_passage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_passage" ADD CONSTRAINT "rapport_passage_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "rapport_planifie"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_envoi" ADD CONSTRAINT "rapport_envoi_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_envoi" ADD CONSTRAINT "rapport_envoi_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "rapport_passage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rapport_envoi" ADD CONSTRAINT "rapport_envoi_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Ce que le service dit déjà, tenu en base (`HRP-035`, `HRP-106`).
-- ---------------------------------------------------------------------------

ALTER TABLE "rapport_planifie"
  -- Hebdomadaire : 1 (lundi) à 7 (dimanche) ; sinon 1 à 28, que tous les mois ont.
  ADD CONSTRAINT "rapport_planifie_jour" CHECK (
    "run_day" >= 1
    AND "run_day" <= CASE WHEN "periodicity" = 'HEBDOMADAIRE' THEN 7 ELSE 28 END
  ),
  ADD CONSTRAINT "rapport_planifie_indicateur" CHECK ("indicator_code" ~ '^[a-z][a-z0-9_]*$'),
  -- `CA-6` — une suspension a toujours sa cause, et une planification
  -- suspendue n'est jamais active.
  ADD CONSTRAINT "rapport_planifie_suspension" CHECK (
    ("suspended_at" IS NULL AND "suspension_reason" IS NULL)
    OR ("suspended_at" IS NOT NULL AND "suspension_reason" IN ('CREATEUR_PARTI') AND NOT "active")
  );

ALTER TABLE "rapport_envoi"
  ADD CONSTRAINT "rapport_envoi_porte" CHECK ("gate" IS NULL OR "gate" IN ('RH', 'EQUIPE')),
  -- `CA-3` — un écart a toujours son motif, et seul un écart en porte un.
  ADD CONSTRAINT "rapport_envoi_ecart" CHECK (
    ("status" = 'ECARTE') = ("exclusion_reason" IS NOT NULL)
    AND ("exclusion_reason" IS NULL OR "exclusion_reason" IN ('PERMISSION', 'COMPTE_INACTIF'))
  ),
  -- `CA-7` — une nouvelle tentative, une seule.
  ADD CONSTRAINT "rapport_envoi_tentatives" CHECK ("attempts" BETWEEN 0 AND 2),
  ADD CONSTRAINT "rapport_envoi_envoye" CHECK (("status" = 'ENVOYE') = ("sent_at" IS NOT NULL)),
  -- `CA-5` — une pièce jointe ne part que par la porte RH, la seule qui exporte.
  ADD CONSTRAINT "rapport_envoi_piece_jointe" CHECK (NOT "attachment" OR "gate" = 'RH');

ALTER TABLE "rapport_passage"
  ADD CONSTRAINT "rapport_passage_periode" CHECK ("period_start" <= "period_end" AND "period_end" < "due_on");

-- Une pièce jointe a un nom et un type ; le contenu scellé, lui, s'efface
-- à l'envoi ou à l'abandon et peut donc manquer seul.
ALTER TABLE "email_message"
  ADD CONSTRAINT "email_message_piece_jointe" CHECK (
    ("attachment_name" IS NULL) = ("attachment_type" IS NULL)
    AND ("attachment_sealed" IS NULL OR "attachment_name" IS NOT NULL)
  );

/*
 * La clé étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`) :
 * créateur, destinataires, département et site appartiennent à l'entreprise
 * de la planification, et un envoi à celle de son passage.
 */
CREATE OR REPLACE FUNCTION hrp_rapport_planifie_entreprise() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'rapport_planifie' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."created_by_user_id" AND u."tenant_id" = NEW."tenant_id")
       OR (NEW."department_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "department" d WHERE d."id" = NEW."department_id" AND d."tenant_id" = NEW."tenant_id"))
       OR (NEW."site_id" IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM "site" s WHERE s."id" = NEW."site_id" AND s."tenant_id" = NEW."tenant_id")) THEN
      RAISE EXCEPTION 'une planification ne cite que des lignes de son entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'rapport_planifie_destinataire' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."user_id" AND u."tenant_id" = NEW."tenant_id")
       OR NOT EXISTS (SELECT 1 FROM "rapport_planifie" p WHERE p."id" = NEW."schedule_id" AND p."tenant_id" = NEW."tenant_id") THEN
      RAISE EXCEPTION 'un destinataire est un compte de l''entreprise de la planification (CA-4)'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'rapport_envoi' THEN
    IF NOT EXISTS (SELECT 1 FROM "app_user" u WHERE u."id" = NEW."recipient_user_id" AND u."tenant_id" = NEW."tenant_id")
       OR NOT EXISTS (SELECT 1 FROM "rapport_passage" r WHERE r."id" = NEW."run_id" AND r."tenant_id" = NEW."tenant_id") THEN
      RAISE EXCEPTION 'un envoi part vers un compte de l''entreprise de son passage'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "rapport_planifie_entreprise"
  BEFORE INSERT OR UPDATE ON "rapport_planifie"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_planifie_entreprise();

CREATE TRIGGER "rapport_planifie_destinataire_entreprise"
  BEFORE INSERT OR UPDATE ON "rapport_planifie_destinataire"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_planifie_entreprise();

CREATE TRIGGER "rapport_envoi_entreprise"
  BEFORE INSERT ON "rapport_envoi"
  FOR EACH ROW EXECUTE FUNCTION hrp_rapport_planifie_entreprise();

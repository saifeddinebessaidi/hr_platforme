-- HRP-131 — synthèses de rapports : activation par entreprise, désactivée par défaut (CA-7).
-- Aucune table de synthèse : une synthèse se régénère à la demande et sa trace
-- est l'entrée d'audit (CA-8) — un texte stocké se périmerait au premier
-- recalcul des indicateurs qu'il cite (HRP-129, même refus).

ALTER TABLE "tenant" ADD COLUMN     "report_summary_accepted_at" TIMESTAMP(3),
ADD COLUMN     "report_summary_accepted_by_user_id" UUID,
ADD COLUMN     "report_summary_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "report_summary_provider" VARCHAR(40);

ALTER TABLE "tenant" ADD CONSTRAINT "tenant_report_summary_accepted_by_user_id_fkey" FOREIGN KEY ("report_summary_accepted_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Activée ⇒ un fournisseur nommé et une acceptation datée (HRP-130, même règle).
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_report_summary_conditions_check"
  CHECK (NOT "report_summary_enabled"
         OR ("report_summary_provider" IS NOT NULL AND "report_summary_accepted_at" IS NOT NULL));

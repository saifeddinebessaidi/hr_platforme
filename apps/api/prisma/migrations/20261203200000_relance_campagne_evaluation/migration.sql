-- Relance manuelle d'un évaluateur (HRP-092, `PERF-OVR-001`, `EXI-PER-08`).
--
-- **L'idempotence vient de la base** (`CA-4`), comme les rappels
-- d'expiration (`HRP-046`) et ceux du circuit de congés (`HRP-066`) : la clé
-- unique `(entreprise, campagne, évaluateur, jour)` est ce qui empêche la
-- seconde relance du même jour. Le service **réserve d'abord, envoie
-- ensuite** — l'ordre inverse laisserait deux clics simultanés passer entre
-- les mailles.
--
-- **Aucune colonne de nature**, à l'inverse de `leave_request_reminder` :
-- les rappels automatiques de `HRP-093` s'écriront ici et se dédupliqueront
-- contre les relances manuelles, parce que la règle est « **une** relance
-- par jour, d'où qu'elle vienne ». Un `kind` aurait autorisé deux courriels
-- le même matin.
--
-- `reminded_on` est une **date civile** : c'est le jour qui ferme la
-- journée, et tronquer `sent_at` à la lecture aurait fait dépendre la clé du
-- fuseau de la session.
CREATE TABLE "evaluation_reminder" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "evaluator_id" UUID NOT NULL,
    "reminded_on" DATE NOT NULL,
    "sent_by_user_id" UUID,
    "pending" INTEGER NOT NULL,
    "overdue" INTEGER NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evaluation_reminder_pkey" PRIMARY KEY ("id")
);

-- La clé de `CA-4`.
CREATE UNIQUE INDEX "evaluation_reminder_unique_idx"
  ON "evaluation_reminder" ("tenant_id", "campaign_id", "evaluator_id", "reminded_on");

CREATE INDEX "evaluation_reminder_tenant_id_campaign_id_idx"
  ON "evaluation_reminder" ("tenant_id", "campaign_id");

ALTER TABLE "evaluation_reminder"
  ADD CONSTRAINT "evaluation_reminder_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "evaluation_reminder"
  ADD CONSTRAINT "evaluation_reminder_campaign_id_fkey"
  FOREIGN KEY ("campaign_id") REFERENCES "evaluation_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "evaluation_reminder"
  ADD CONSTRAINT "evaluation_reminder_evaluator_id_fkey"
  FOREIGN KEY ("evaluator_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Les compteurs recopiés décrivent un état observé : ils ne peuvent pas être
-- négatifs, et le retard est une part de ce qui reste à rendre.
ALTER TABLE "evaluation_reminder"
  ADD CONSTRAINT "evaluation_reminder_counts_check"
  CHECK ("pending" >= 0 AND "overdue" >= 0 AND "overdue" <= "pending");

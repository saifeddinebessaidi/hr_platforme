-- Rappels d'expiration des documents (HRP-046).
--
-- La table ne sert qu'à **ne pas prévenir deux fois**. L'unicité
-- `(document, échéance)` est ce qui rend la tâche quotidienne idempotente
-- (`CA-2`) : une seconde passe retombe sur la même ligne et n'écrit rien.
--
-- Une ligne par échéance plutôt qu'un drapeau sur le document : les échéances
-- sont plusieurs — 60, 30, 7 jours —, et un drapeau ne saurait dire laquelle
-- est déjà passée.
CREATE TABLE "document_reminder" (
  "id"          uuid NOT NULL,
  "tenant_id"   uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "days_before" integer NOT NULL,
  "sent_at"     timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "document_reminder_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "document_reminder"
  ADD CONSTRAINT "document_reminder_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CASCADE` : le rappel d'un document supprimé n'a plus d'objet.
ALTER TABLE "document_reminder"
  ADD CONSTRAINT "document_reminder_document_id_fkey"
  FOREIGN KEY ("document_id") REFERENCES "employee_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "document_reminder_document_id_days_before_key"
  ON "document_reminder" ("document_id", "days_before");
CREATE INDEX "document_reminder_tenant_id_sent_at_idx"
  ON "document_reminder" ("tenant_id", "sent_at");

-- Une échéance négative n'a pas de sens : on prévient **avant**.
ALTER TABLE "document_reminder" ADD CONSTRAINT "document_reminder_days_positive"
  CHECK ("days_before" >= 0);

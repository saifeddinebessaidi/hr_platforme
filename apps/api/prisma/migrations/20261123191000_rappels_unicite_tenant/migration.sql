-- Unicité des rappels préfixée par le tenant (HRP-046, convention `HRP-011`).
--
-- `(document, échéance)` suffisait : l'identifiant du document implique déjà
-- son entreprise. Mais la convention d'isolation veut `tenant_id` en tête de
-- toute unicité, et le garde-fou de `schema-conformance` la vérifie
-- mécaniquement. Une convention qui souffre des exceptions cesse d'être
-- vérifiable — et c'est elle, pas l'exception, qui protège.
DROP INDEX "document_reminder_document_id_days_before_key";

CREATE UNIQUE INDEX "document_reminder_tenant_id_document_id_days_before_key"
  ON "document_reminder" ("tenant_id", "document_id", "days_before");

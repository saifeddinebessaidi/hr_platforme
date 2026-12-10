-- HRP-133 — l'index des tentatives commence par l'entreprise, comme tout
-- index d'une table cloisonnée (`schema-conformance.spec.ts`) : la purge
-- des tentatives échues se fait sous la portée de l'entreprise qui démarre.
DROP INDEX "sso_tentative_expires_at_idx";
CREATE INDEX "sso_tentative_tenant_id_expires_at_idx" ON "sso_tentative"("tenant_id", "expires_at");

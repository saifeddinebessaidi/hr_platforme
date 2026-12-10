-- Unicité de l'adresse des comptes opérateur plateforme (HRP-012, HRP-022).
--
-- `@@unique([tenant_id, email])` ne couvre pas ces comptes : leur `tenant_id`
-- est nul, et en SQL deux NULL sont distincts. Sans index partiel, deux
-- opérateurs pourraient partager la même adresse — et la connexion deviendrait
-- ambiguë.

CREATE UNIQUE INDEX "app_user_operator_email_key"
  ON "app_user" ("email")
  WHERE "tenant_id" IS NULL;

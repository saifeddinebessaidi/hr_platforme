-- Identifiant d'URL de l'entreprise (HRP-013).
--
-- La connexion doit savoir **quelle** entreprise est visée avant de vérifier
-- le moindre identifiant : la même adresse électronique peut exister dans deux
-- entreprises (`HRP-012`). Le slug porte cette résolution — sous-domaine en
-- production, champ explicite en développement local.
--
-- Ajout en trois temps : colonne nullable, garnissage des lignes existantes
-- depuis la raison sociale, puis contrainte. Une colonne `NOT NULL` posée
-- d'emblée échouerait sur une base déjà garnie.

ALTER TABLE "tenant" ADD COLUMN "slug" VARCHAR(63);

UPDATE "tenant"
SET "slug" = left(
  trim(both '-' from regexp_replace(lower(unaccent("name")), '[^a-z0-9]+', '-', 'g')),
  63
)
WHERE "slug" IS NULL;

-- Garde-fou : si deux raisons sociales se réduisaient au même slug, on
-- désambiguïse par les huit premiers caractères de l'identifiant.
UPDATE "tenant" t
SET "slug" = left(t."slug", 54) || '-' || left(t."id"::text, 8)
WHERE EXISTS (
  SELECT 1 FROM "tenant" autre
  WHERE autre."slug" = t."slug" AND autre."id" <> t."id"
);

ALTER TABLE "tenant" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "tenant_slug_key" ON "tenant"("slug");

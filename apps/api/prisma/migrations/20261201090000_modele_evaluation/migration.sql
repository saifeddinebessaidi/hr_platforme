-- Modèles d'évaluation versionnés (HRP-075, `EXI-PER-01`, `RG-EVA-03`,
-- `RG-EVA-05`).
--
-- Le versionnement est une exigence métier : une évaluation faite avec une
-- grille à quatre critères pondérés 40/25/20/15 doit rester lisible et
-- recalculable dix-huit mois plus tard, alors que l'entreprise en est à sa
-- troisième grille.

CREATE TYPE "EvaluationTemplateStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "EvaluationScaleStep" AS ENUM ('UNIT', 'HALF');

CREATE TABLE "evaluation_template" (
  "id"           uuid PRIMARY KEY,
  "tenant_id"    uuid NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "name"         varchar(160) NOT NULL,
  "description"  varchar(1000),
  "status"       "EvaluationTemplateStatus" NOT NULL DEFAULT 'DRAFT',
  "version"      integer NOT NULL DEFAULT 1,
  "parent_id"    uuid REFERENCES "evaluation_template"("id") ON DELETE RESTRICT,
  "scale_min"    integer NOT NULL,
  "scale_max"    integer NOT NULL,
  "scale_step"   "EvaluationScaleStep" NOT NULL,
  "scale_labels" jsonb NOT NULL DEFAULT '{}',
  "created_at"   timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   timestamp(3) NOT NULL
);

CREATE TABLE "evaluation_criterion" (
  "id"          uuid PRIMARY KEY,
  "tenant_id"   uuid NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "template_id" uuid NOT NULL REFERENCES "evaluation_template"("id") ON DELETE CASCADE,
  "label"       varchar(160) NOT NULL,
  "guidance"    varchar(1000),
  "weight"      integer NOT NULL,
  "position"    integer NOT NULL,
  "required"    boolean NOT NULL DEFAULT true
);

-- ---------------------------------------------------------------------------
-- Unicité et lecture
-- ---------------------------------------------------------------------------
--
-- Les index commencent par `tenant_id` : c'est la convention du schéma, que
-- `schema-conformance.spec.ts` vérifie.

CREATE UNIQUE INDEX "evaluation_template_version_unique"
  ON "evaluation_template" ("tenant_id", "parent_id", "version");
CREATE INDEX "evaluation_template_statut_idx"
  ON "evaluation_template" ("tenant_id", "status", "created_at" DESC);

CREATE UNIQUE INDEX "evaluation_criterion_position_unique"
  ON "evaluation_criterion" ("tenant_id", "template_id", "position");
CREATE INDEX "evaluation_criterion_modele_idx"
  ON "evaluation_criterion" ("tenant_id", "template_id");

-- ---------------------------------------------------------------------------
-- Ce que la base tient d'elle-même
-- ---------------------------------------------------------------------------
--
-- Le service dit déjà tout cela ; la base le répète parce que l'écran n'est
-- pas le seul chemin d'écriture — import, migration, main sur la base.

-- Une échelle va du bas vers le haut, et compte au moins deux échelons.
ALTER TABLE "evaluation_template"
  ADD CONSTRAINT "evaluation_template_echelle_check"
  CHECK ("scale_min" >= 0 AND "scale_max" > "scale_min" AND "scale_max" <= 100);

-- Le rang d'une version part de 1 ; une première version n'a pas de parent,
-- et réciproquement — « version 1 » et « dérivée de » disent la même chose.
ALTER TABLE "evaluation_template"
  ADD CONSTRAINT "evaluation_template_version_check"
  CHECK ("version" >= 1 AND ("parent_id" IS NULL) = ("version" = 1));

-- Une pondération va de 0,01 % à 100 %, en centièmes de pour cent.
ALTER TABLE "evaluation_criterion"
  ADD CONSTRAINT "evaluation_criterion_ponderation_check"
  CHECK ("weight" BETWEEN 1 AND 10000);

ALTER TABLE "evaluation_criterion"
  ADD CONSTRAINT "evaluation_criterion_position_check"
  CHECK ("position" >= 0);

-- ---------------------------------------------------------------------------
-- Immuabilité conditionnelle — CA-1, CA-4
-- ---------------------------------------------------------------------------
--
-- À la différence de `workflow` (`HRP-067`) et de `leave_accrual_rule`
-- (`HRP-056`), qui ne se modifient **jamais**, un modèle d'évaluation en
-- brouillon se modifie librement : une grille se construit à plusieurs mains
-- avant d'être publiée, et exiger une version à chaque virgule corrigée
-- aurait noyé les vraies versions — celles qui marquent un changement de
-- politique — dans le bruit des brouillons.
--
-- Ce qui fige n'est donc pas la publication mais **l'usage** : à partir du
-- moment où une campagne lancée s'en sert, une évaluation peut exister, et
-- elle doit rester interprétable.
--
-- La table des campagnes arrive avec `HRP-078`. Elle est **décrite ici avant
-- d'exister**, comme `SourcesCitantes` décrivait `employee` avant `HRP-036` :
-- `to_regclass` rend `NULL` tant qu'elle n'est pas là, et le jour où elle
-- arrivera la règle s'appliquera sans qu'une ligne de ce fichier change.
CREATE OR REPLACE FUNCTION "hrp_modele_evaluation_utilise"(modele uuid) RETURNS boolean AS $$
DECLARE
  utilise boolean := false;
BEGIN
  IF to_regclass('public.evaluation_campaign') IS NULL THEN
    RETURN false;
  END IF;

  EXECUTE
    'SELECT EXISTS (SELECT 1 FROM "evaluation_campaign"
                     WHERE "template_id" = $1 AND "status" <> ''DRAFT'')'
    INTO utilise
    USING modele;

  RETURN utilise;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "hrp_evaluation_template_immuable"() RETURNS trigger AS $$
BEGIN
  -- L'archivage reste possible sur un modèle utilisé : retirer une grille du
  -- service ne réécrit aucune évaluation passée, et l'interdire enfermerait
  -- l'entreprise dans sa première grille.
  IF TG_OP = 'UPDATE'
     AND NEW."status" = 'ARCHIVED'
     AND OLD."status" <> 'ARCHIVED'
     AND ROW(NEW."name", NEW."description", NEW."scale_min", NEW."scale_max",
             NEW."scale_step", NEW."scale_labels", NEW."version", NEW."parent_id")
       = ROW(OLD."name", OLD."description", OLD."scale_min", OLD."scale_max",
             OLD."scale_step", OLD."scale_labels", OLD."version", OLD."parent_id")
  THEN
    RETURN NEW;
  END IF;

  IF "hrp_modele_evaluation_utilise"(COALESCE(NEW."id", OLD."id")) THEN
    RAISE EXCEPTION
      'modele-utilise : ce modèle sert une campagne lancée, créer une nouvelle version'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_template_immuable"
  BEFORE UPDATE OR DELETE ON "evaluation_template"
  FOR EACH ROW EXECUTE FUNCTION "hrp_evaluation_template_immuable"();

-- Les critères suivent leur modèle : les laisser libres aurait permis de
-- changer une pondération sous une évaluation déjà notée, ce qui est
-- exactement ce que `RG-EVA-03` refuse.
CREATE OR REPLACE FUNCTION "hrp_evaluation_criterion_immuable"() RETURNS trigger AS $$
DECLARE
  modele uuid := COALESCE(NEW."template_id", OLD."template_id");
BEGIN
  IF "hrp_modele_evaluation_utilise"(modele) THEN
    RAISE EXCEPTION
      'modele-utilise : les critères d''un modèle en service ne se modifient plus'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_criterion_immuable"
  BEFORE INSERT OR UPDATE OR DELETE ON "evaluation_criterion"
  FOR EACH ROW EXECUTE FUNCTION "hrp_evaluation_criterion_immuable"();

-- Campagnes d'évaluation et génération des évaluations (HRP-078,
-- `EXI-PER-02`, `RG-EVA-01`, `CA-EVA-05`, `TST-017`).
--
-- `RG-EVA-01` est sans ambiguïté : l'évaluateur d'un employé est
-- **exclusivement son manager direct à la date de lancement**. Le lien est
-- donc figé sur la ligne, et la base vérifie ce qu'elle peut en vérifier.
--
-- La table `evaluation_campaign` et la valeur `DRAFT` de son statut sont
-- celles que le déclencheur d'immuabilité de `HRP-075` attendait avant même
-- qu'elle existe : il la décrivait par `to_regclass`, et s'applique
-- désormais pour de bon, sans qu'une ligne de ce fichier-là change.

CREATE TYPE "EvaluationCampaignStatus" AS ENUM ('DRAFT', 'LAUNCHED', 'CLOSED');
CREATE TYPE "EvaluationStatus" AS ENUM ('TODO', 'DRAFT', 'SUBMITTED', 'FINALIZED');

CREATE TABLE "evaluation_campaign" (
  "id"           uuid PRIMARY KEY,
  "tenant_id"    uuid NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "name"         varchar(160) NOT NULL,
  "description"  varchar(1000),
  "status"       "EvaluationCampaignStatus" NOT NULL DEFAULT 'DRAFT',
  "template_id"  uuid NOT NULL REFERENCES "evaluation_template"("id") ON DELETE RESTRICT,
  "period_start" date NOT NULL,
  "period_end"   date NOT NULL,
  "opens_on"     date NOT NULL,
  "closes_on"    date NOT NULL,
  "eligibility"  jsonb NOT NULL DEFAULT '{}',
  "launched_at"  timestamp(3),
  "closed_at"    timestamp(3),
  "created_at"   timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   timestamp(3) NOT NULL
);

CREATE TABLE "evaluation" (
  "id"               uuid PRIMARY KEY,
  "tenant_id"        uuid NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "campaign_id"      uuid NOT NULL REFERENCES "evaluation_campaign"("id") ON DELETE CASCADE,
  "employee_id"      uuid NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
  "evaluator_id"     uuid NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
  "template_id"      uuid NOT NULL REFERENCES "evaluation_template"("id") ON DELETE RESTRICT,
  "status"           "EvaluationStatus" NOT NULL DEFAULT 'TODO',
  "score_hundredths" integer,
  "submitted_at"     timestamp(3),
  "finalized_at"     timestamp(3),
  "created_at"       timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       timestamp(3) NOT NULL
);

-- ---------------------------------------------------------------------------
-- Unicité et lecture
-- ---------------------------------------------------------------------------
--
-- `CA-3` — **une** évaluation par couple (campagne, évalué). C'est cet index
-- qui rend le lancement idempotent : relancer n'écrit rien de plus, et
-- aucun drapeau n'a à être tenu à jour pour le garantir.

CREATE UNIQUE INDEX "evaluation_campagne_employe_unique"
  ON "evaluation" ("tenant_id", "campaign_id", "employee_id");

CREATE INDEX "evaluation_campagne_statut_idx"
  ON "evaluation_campaign" ("tenant_id", "status", "created_at" DESC);
-- « Qu'ai-je à évaluer ? » — la file du manager (`HRP-081`).
CREATE INDEX "evaluation_evaluateur_idx"
  ON "evaluation" ("tenant_id", "evaluator_id", "status");
CREATE INDEX "evaluation_evalue_idx"
  ON "evaluation" ("tenant_id", "employee_id");

-- ---------------------------------------------------------------------------
-- Ce que la base tient d'elle-même
-- ---------------------------------------------------------------------------

-- Une période se termine après avoir commencé ; une fenêtre de saisie aussi.
ALTER TABLE "evaluation_campaign"
  ADD CONSTRAINT "evaluation_campaign_periode_check"
  CHECK ("period_end" >= "period_start" AND "closes_on" >= "opens_on");

-- Une campagne lancée porte sa date de lancement, et réciproquement : c'est
-- **la** date de référence de `RG-EVA-01`, et une campagne lancée qui ne
-- saurait pas dire quand ne saurait pas dire pourquoi tel manager évalue.
ALTER TABLE "evaluation_campaign"
  ADD CONSTRAINT "evaluation_campaign_lancement_check"
  CHECK (("status" = 'DRAFT') = ("launched_at" IS NULL));

ALTER TABLE "evaluation_campaign"
  ADD CONSTRAINT "evaluation_campaign_cloture_check"
  CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL));

-- `RG-EVA-02` — **personne ne s'évalue soi-même.** Posé en base et non
-- seulement au lancement : une séparation des rôles qui ne tient que dans
-- une couche applicative n'en est pas une (`HRP-063`, même argument).
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_pas_soi_meme"
  CHECK ("evaluator_id" <> "employee_id");

-- Un score existe à partir de la soumission, et pas avant : un score sur une
-- évaluation `TODO` serait un chiffre que personne n'a calculé.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_score_check"
  CHECK ("score_hundredths" IS NULL OR "status" IN ('SUBMITTED', 'FINALIZED'));

-- ---------------------------------------------------------------------------
-- Le périmètre d'une campagne lancée ne bouge plus — CA-8
-- ---------------------------------------------------------------------------
--
-- Les évaluations existent : déplacer la grille ou le périmètre sous elles
-- rendrait illisible ce que chacun a rempli. Seules les **échéances**
-- restent modifiables — une campagne se prolonge souvent d'une semaine, et
-- l'interdire ferait recréer la campagne, donc perdre les saisies.
--
-- La clôture est permise, puisque c'est le geste suivant.
CREATE OR REPLACE FUNCTION "hrp_campagne_perimetre_fige"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'DRAFT' THEN
    RETURN NEW;
  END IF;

  IF ROW(NEW."template_id", NEW."period_start", NEW."period_end", NEW."eligibility")
     IS DISTINCT FROM
     ROW(OLD."template_id", OLD."period_start", OLD."period_end", OLD."eligibility")
  THEN
    RAISE EXCEPTION
      'campagne-lancee : le périmètre d''une campagne lancée ne se modifie plus'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "campagne_perimetre_fige"
  BEFORE UPDATE ON "evaluation_campaign"
  FOR EACH ROW EXECUTE FUNCTION "hrp_campagne_perimetre_fige"();

-- ---------------------------------------------------------------------------
-- L'évaluateur est bien le manager direct, et de la même entreprise
-- ---------------------------------------------------------------------------
--
-- La clé étrangère ne dit rien du `tenant_id` de la ligne visée : le même
-- trou que `HRP-036` avait bouché pour le lien manager, rebouché ici.
CREATE OR REPLACE FUNCTION "hrp_evaluation_meme_entreprise"() RETURNS trigger AS $$
DECLARE
  tenant_evalue uuid;
  tenant_evaluateur uuid;
BEGIN
  SELECT "tenant_id" INTO tenant_evalue FROM "employee" WHERE "id" = NEW."employee_id";
  SELECT "tenant_id" INTO tenant_evaluateur FROM "employee" WHERE "id" = NEW."evaluator_id";

  IF tenant_evalue IS DISTINCT FROM NEW."tenant_id"
     OR tenant_evaluateur IS DISTINCT FROM NEW."tenant_id"
  THEN
    RAISE EXCEPTION 'evaluation : évalué et évaluateur appartiennent à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_meme_entreprise"
  BEFORE INSERT OR UPDATE OF "employee_id", "evaluator_id" ON "evaluation"
  FOR EACH ROW EXECUTE FUNCTION "hrp_evaluation_meme_entreprise"();

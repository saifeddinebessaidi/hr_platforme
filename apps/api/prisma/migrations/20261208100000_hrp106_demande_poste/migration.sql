-- Demande de poste et son circuit de validation (HRP-106, `EXI-POS-01`,
-- `RG-POS-01`).
--
-- Ce que la base tient, et pourquoi elle le tient **en plus** du service :
-- l'écran n'est jamais le seul chemin d'écriture (`HRP-035`, `HRP-063`,
-- `HRP-084`, `HRP-091`). Trois règles sont ici reposées :
--
--   • `RG-POS-01` — la machine à états, recopiée en déclencheur. Un poste ne
--     s'ouvre que depuis « validée » ou « ouverte en interne », et aucun
--     appel direct ne contourne cela.
--   • `CA-4` — les champs structurants sont figés dès la soumission, y
--     compris les exigences de compétence, qui vivent dans une autre table.
--   • `CA-5` — ni le demandeur ni le manager recruteur ne tranchent une
--     étape. Une séparation des tâches qui ne tient que dans une couche
--     applicative n'en est pas une (`HRP-063`, même phrase).

-- CreateEnum
CREATE TYPE "job_request_status" AS ENUM ('BROUILLON', 'EN_VALIDATION', 'VALIDEE', 'OUVERTE_INTERNE', 'OUVERTE_EXTERNE', 'POURVUE', 'CLOSE');

-- CreateEnum
CREATE TYPE "job_request_reason" AS ENUM ('CREATION', 'REMPLACEMENT', 'SURCROIT');

-- CreateEnum
CREATE TYPE "contract_type" AS ENUM ('CDI', 'CDD', 'STAGE', 'ALTERNANCE', 'INTERIM', 'PRESTATION');

-- CreateEnum
CREATE TYPE "skill_requirement" AS ENUM ('REQUISE', 'SOUHAITEE');

-- CreateEnum
CREATE TYPE "job_approval_decision" AS ENUM ('APPROUVEE', 'REFUSEE');

-- CreateTable
CREATE TABLE "demande_poste" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "department_id" UUID NOT NULL,
    "hiring_manager_id" UUID NOT NULL,
    "contract_type" "contract_type" NOT NULL,
    "reason" "job_request_reason" NOT NULL,
    "desired_start_date" DATE,
    "min_experience_years" SMALLINT,
    "budget_min" DECIMAL(14,2),
    "budget_max" DECIMAL(14,2),
    "currency" CHAR(3) NOT NULL,
    "status" "job_request_status" NOT NULL DEFAULT 'BROUILLON',
    "workflow_id" UUID,
    "current_step_position" SMALLINT,
    "requested_by_user_id" UUID,
    "submitted_at" TIMESTAMP(3),
    "validated_at" TIMESTAMP(3),
    "opened_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "demande_poste_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competence_poste" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "job_request_id" UUID NOT NULL,
    "skill_id" UUID NOT NULL,
    "requirement" "skill_requirement" NOT NULL,
    "min_level" SMALLINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competence_poste_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "validation_demande_poste" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "job_request_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "decision" "job_approval_decision" NOT NULL,
    "reason" VARCHAR(1000),
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "validation_demande_poste_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "demande_poste_tenant_id_status_created_at_idx" ON "demande_poste"("tenant_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "demande_poste_tenant_id_hiring_manager_id_idx" ON "demande_poste"("tenant_id", "hiring_manager_id");

-- CreateIndex
CREATE INDEX "demande_poste_tenant_id_department_id_idx" ON "demande_poste"("tenant_id", "department_id");

-- CreateIndex
CREATE INDEX "competence_poste_tenant_id_skill_id_idx" ON "competence_poste"("tenant_id", "skill_id");

-- CreateIndex
CREATE UNIQUE INDEX "competence_poste_tenant_id_job_request_id_skill_id_key" ON "competence_poste"("tenant_id", "job_request_id", "skill_id");

-- CreateIndex
CREATE INDEX "validation_demande_poste_tenant_id_job_request_id_decided_a_idx" ON "validation_demande_poste"("tenant_id", "job_request_id", "decided_at");

-- AddForeignKey
ALTER TABLE "demande_poste" ADD CONSTRAINT "demande_poste_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demande_poste" ADD CONSTRAINT "demande_poste_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demande_poste" ADD CONSTRAINT "demande_poste_hiring_manager_id_fkey" FOREIGN KEY ("hiring_manager_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demande_poste" ADD CONSTRAINT "demande_poste_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demande_poste" ADD CONSTRAINT "demande_poste_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competence_poste" ADD CONSTRAINT "competence_poste_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competence_poste" ADD CONSTRAINT "competence_poste_job_request_id_fkey" FOREIGN KEY ("job_request_id") REFERENCES "demande_poste"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competence_poste" ADD CONSTRAINT "competence_poste_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_demande_poste" ADD CONSTRAINT "validation_demande_poste_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_demande_poste" ADD CONSTRAINT "validation_demande_poste_job_request_id_fkey" FOREIGN KEY ("job_request_id") REFERENCES "demande_poste"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_demande_poste" ADD CONSTRAINT "validation_demande_poste_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Contraintes de forme
-- ---------------------------------------------------------------------------

ALTER TABLE "demande_poste"
  ADD CONSTRAINT "demande_poste_titre_non_vide" CHECK (btrim("title") <> ''),
  -- Un budget négatif n'est pas une fourchette basse, c'est une erreur de
  -- saisie qui traverserait les conditions d'étape sans rien dire.
  ADD CONSTRAINT "demande_poste_budget_positif"
    CHECK (("budget_min" IS NULL OR "budget_min" >= 0) AND ("budget_max" IS NULL OR "budget_max" >= 0)),
  ADD CONSTRAINT "demande_poste_budget_coherent"
    CHECK ("budget_min" IS NULL OR "budget_max" IS NULL OR "budget_min" <= "budget_max"),
  -- `CA-2` — « le statut reflète l'étape en cours » : hors validation il n'y
  -- a pas d'étape, et en validation il y en a toujours une. Une équivalence
  -- et non deux contrôles, pour qu'aucun des deux cas ne s'oublie.
  ADD CONSTRAINT "demande_poste_etape_coherente"
    CHECK (("status" = 'EN_VALIDATION') = ("current_step_position" IS NOT NULL)),
  ADD CONSTRAINT "demande_poste_experience_bornee"
    CHECK ("min_experience_years" IS NULL OR ("min_experience_years" >= 0 AND "min_experience_years" <= 50));

ALTER TABLE "competence_poste"
  ADD CONSTRAINT "competence_poste_niveau_minimal" CHECK ("min_level" >= 1);

ALTER TABLE "validation_demande_poste"
  -- `CA-3` — un refus sans motif n'est pas un refus. Dix caractères, comme
  -- le refus d'un congé (`HRP-062`) : la décision est du même ordre, elle se
  -- notifie à quelqu'un qui devra corriger.
  ADD CONSTRAINT "validation_demande_poste_motif_au_refus"
    CHECK ("decision" <> 'REFUSEE' OR (("reason" IS NOT NULL) AND length(btrim("reason")) >= 10)),
  ADD CONSTRAINT "validation_demande_poste_position_positive" CHECK ("position" >= 1);

-- ---------------------------------------------------------------------------
-- `RG-POS-01` — la machine à états, posée en base
-- ---------------------------------------------------------------------------

-- Les couples autorisés, **énumérés** et non déduits d'une négation
-- (`HRP-080`, `HRP-088`) : un statut ajouté demain n'ouvre rien tant que
-- personne n'a écrit sa ligne ici. C'est exactement `TRANSITIONS_DEMANDE_POSTE`,
-- et un test d'intégration tient les deux face à face.
CREATE OR REPLACE FUNCTION hrp_demande_poste_transition() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'BROUILLON' THEN
      RAISE EXCEPTION 'HRP-106 : une demande de poste naît en brouillon (reçu %)', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'BROUILLON'       AND NEW.status IN ('EN_VALIDATION', 'CLOSE'))
    OR (OLD.status = 'EN_VALIDATION'   AND NEW.status IN ('VALIDEE', 'BROUILLON', 'CLOSE'))
    OR (OLD.status = 'VALIDEE'         AND NEW.status IN ('OUVERTE_INTERNE', 'OUVERTE_EXTERNE', 'CLOSE'))
    OR (OLD.status = 'OUVERTE_INTERNE' AND NEW.status IN ('OUVERTE_EXTERNE', 'POURVUE', 'CLOSE'))
    OR (OLD.status = 'OUVERTE_EXTERNE' AND NEW.status IN ('POURVUE', 'CLOSE'))
  ) THEN
    RAISE EXCEPTION 'HRP-106 (RG-POS-01) : transition % -> % refusée', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER demande_poste_transition
  BEFORE INSERT OR UPDATE ON "demande_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_demande_poste_transition();

-- ---------------------------------------------------------------------------
-- `CA-4` — ce qui est soumis ne se réécrit plus
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_demande_poste_figee() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'BROUILLON' THEN
    RETURN NEW;
  END IF;

  IF (
    NEW.title, NEW.department_id, NEW.hiring_manager_id, NEW.contract_type, NEW.reason,
    NEW.desired_start_date, NEW.min_experience_years, NEW.budget_min, NEW.budget_max, NEW.currency
  ) IS DISTINCT FROM (
    OLD.title, OLD.department_id, OLD.hiring_manager_id, OLD.contract_type, OLD.reason,
    OLD.desired_start_date, OLD.min_experience_years, OLD.budget_min, OLD.budget_max, OLD.currency
  ) THEN
    RAISE EXCEPTION 'HRP-106 (CA-4) : budget et périmètre sont figés hors brouillon (statut %)', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER demande_poste_figee
  BEFORE UPDATE ON "demande_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_demande_poste_figee();

-- Les exigences vivent dans une autre table, et `CA-4` les couvre : un poste
-- approuvé sur trois compétences ne doit pas s'ouvrir sur cinq.
--
-- Le `DELETE` interroge la demande **parente** : pendant une suppression en
-- cascade elle a déjà disparu, et le ménage passe donc sans qu'une porte de
-- purge ait à être ouverte (`HRP-088`, qui avait dû en déclarer une).
CREATE OR REPLACE FUNCTION hrp_competence_poste_figee() RETURNS trigger AS $$
DECLARE
  statut job_request_status;
BEGIN
  SELECT d.status INTO statut
    FROM "demande_poste" d
   WHERE d.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.job_request_id ELSE NEW.job_request_id END;

  IF NOT FOUND THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF statut <> 'BROUILLON' THEN
    RAISE EXCEPTION 'HRP-106 (CA-4) : les exigences sont figées hors brouillon (statut %)', statut
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER competence_poste_figee
  BEFORE INSERT OR UPDATE OR DELETE ON "competence_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_competence_poste_figee();

-- ---------------------------------------------------------------------------
-- `CA-5` — ni le demandeur ni le manager recruteur ne tranchent
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_validation_poste_separation() RETURNS trigger AS $$
DECLARE
  demandeur uuid;
  recruteur uuid;
  entreprise uuid;
BEGIN
  SELECT d.requested_by_user_id, e.user_id, d.tenant_id
    INTO demandeur, recruteur, entreprise
    FROM "demande_poste" d
    JOIN "employee" e ON e.id = d.hiring_manager_id
   WHERE d.id = NEW.job_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HRP-106 : décision sur une demande de poste inconnue'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF entreprise IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'HRP-106 : décision rattachée à une autre entreprise que sa demande'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.decided_by_user_id IS NOT NULL
     AND NEW.decided_by_user_id IN (demandeur, recruteur) THEN
    RAISE EXCEPTION 'HRP-106 (CA-5) : le demandeur et le manager recruteur ne valident pas leur propre demande'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER validation_poste_separation
  BEFORE INSERT ON "validation_demande_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_validation_poste_separation();

-- L'historique du circuit est en **ajout seul** (`HRP-026`, `HRP-043`) : il
-- est ce qu'on vient relire pour savoir qui a tranché quoi et quand, et une
-- décision réécrite après coup ne vaudrait rien. La suppression ne passe que
-- par la disparition de la demande qui la porte.
CREATE OR REPLACE FUNCTION hrp_validation_poste_ajout_seul() RETURNS trigger AS $$
DECLARE
  existe boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'HRP-106 : une décision de circuit ne se modifie pas'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT TRUE INTO existe FROM "demande_poste" d WHERE d.id = OLD.job_request_id;
  IF FOUND THEN
    RAISE EXCEPTION 'HRP-106 : une décision de circuit ne se supprime pas'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER validation_poste_ajout_seul
  BEFORE UPDATE OR DELETE ON "validation_demande_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_validation_poste_ajout_seul();

-- ---------------------------------------------------------------------------
-- Cohérence d'entreprise — une clé étrangère ne dit rien du `tenant_id`
-- ---------------------------------------------------------------------------

-- `HRP-036` l'avait appris sur le lien manager : la clé étrangère garantit que
-- la ligne visée existe, jamais qu'elle appartient à la même entreprise.
CREATE OR REPLACE FUNCTION hrp_demande_poste_meme_tenant() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "department" d WHERE d.id = NEW.department_id AND d.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : département d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "employee" e WHERE e.id = NEW.hiring_manager_id AND e.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : manager recruteur d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.workflow_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "workflow" w WHERE w.id = NEW.workflow_id AND w.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : circuit d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER demande_poste_meme_tenant
  BEFORE INSERT OR UPDATE ON "demande_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_demande_poste_meme_tenant();

-- Même règle pour une exigence, et le **niveau** y est borné par l'échelle de
-- l'entreprise : un `CHECK` ne peut pas porter de sous-requête (`HRP-093` l'a
-- appris à ses dépens), d'où un déclencheur.
CREATE OR REPLACE FUNCTION hrp_competence_poste_coherente() RETURNS trigger AS $$
DECLARE
  plafond smallint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "demande_poste" d WHERE d.id = NEW.job_request_id AND d.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : exigence rattachée à une demande d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "skill" s WHERE s.id = NEW.skill_id AND s.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : compétence d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  SELECT t.skill_level_max INTO plafond FROM "tenant" t WHERE t.id = NEW.tenant_id;
  IF plafond IS NOT NULL AND NEW.min_level > plafond THEN
    RAISE EXCEPTION 'HRP-106 : niveau % hors de l''échelle de l''entreprise (max %)', NEW.min_level, plafond
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER competence_poste_coherente
  BEFORE INSERT OR UPDATE ON "competence_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_competence_poste_coherente();

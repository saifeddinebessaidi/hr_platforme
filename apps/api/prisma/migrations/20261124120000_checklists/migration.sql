-- Checklists d'intégration et de départ (HRP-055, EXI-EMP-05, PRO-01, PRO-07).
--
-- Un modèle par type et par entreprise, et une checklist **instanciée** depuis
-- ce modèle quand la date de référence est connue. L'instanciation est une
-- copie : un modèle corrigé en mars ne doit pas réécrire ce qu'on a demandé à
-- quelqu'un en janvier, ni déplacer une échéance déjà passée.

CREATE TYPE "checklist_type" AS ENUM ('INTEGRATION', 'DEPART');
CREATE TYPE "checklist_status" AS ENUM ('EN_COURS', 'TERMINEE');
CREATE TYPE "checklist_task_status" AS ENUM ('A_FAIRE', 'FAITE');

-- ---------------------------------------------------------------------------
-- Modèle
-- ---------------------------------------------------------------------------

CREATE TABLE "checklist_template" (
  "id"         uuid NOT NULL,
  "tenant_id"  uuid NOT NULL,
  "type"       "checklist_type" NOT NULL,
  "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" timestamp(3) NOT NULL,

  CONSTRAINT "checklist_template_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "checklist_template"
  ADD CONSTRAINT "checklist_template_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deux modèles par entreprise, pas davantage : autoriser plusieurs modèles du
-- même type poserait aussitôt la question de savoir lequel s'applique, à
-- laquelle aucun critère ne répond.
CREATE UNIQUE INDEX "checklist_template_tenant_id_type_key"
  ON "checklist_template" ("tenant_id", "type");

CREATE TABLE "checklist_template_task" (
  "id"          uuid NOT NULL,
  "tenant_id"   uuid NOT NULL,
  "template_id" uuid NOT NULL,
  "label"       varchar(200) NOT NULL,
  "role"        varchar(40),
  "assignee_id" uuid,
  "offset_days" integer NOT NULL,
  "position"    integer NOT NULL,
  "created_at"  timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "checklist_template_task_pkey" PRIMARY KEY ("id"),

  -- Un rôle **ou** une personne, jamais les deux et jamais aucun des deux :
  -- une tâche sans responsable n'est la tâche de personne, et c'est ainsi
  -- qu'une checklist se termine sans que rien n'ait été fait. Posé en base
  -- parce que l'écran n'est pas le seul chemin d'écriture.
  CONSTRAINT "checklist_template_task_responsable_check"
    CHECK (("role" IS NULL) <> ("assignee_id" IS NULL))
);

ALTER TABLE "checklist_template_task"
  ADD CONSTRAINT "checklist_template_task_template_id_fkey"
  FOREIGN KEY ("template_id") REFERENCES "checklist_template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "checklist_template_task"
  ADD CONSTRAINT "checklist_template_task_assignee_id_fkey"
  FOREIGN KEY ("assignee_id") REFERENCES "employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "checklist_template_task_tenant_id_template_id_idx"
  ON "checklist_template_task" ("tenant_id", "template_id");

-- ---------------------------------------------------------------------------
-- Instance
-- ---------------------------------------------------------------------------

CREATE TABLE "checklist" (
  "id"             uuid NOT NULL,
  "tenant_id"      uuid NOT NULL,
  "employee_id"    uuid NOT NULL,
  "type"           "checklist_type" NOT NULL,
  "status"         "checklist_status" NOT NULL DEFAULT 'EN_COURS',
  "reference_date" date NOT NULL,
  "completed_at"   timestamp(3),
  "created_at"     timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     timestamp(3) NOT NULL,

  CONSTRAINT "checklist_pkey" PRIMARY KEY ("id"),

  -- Une checklist terminée porte sa date, une checklist en cours n'en porte
  -- pas : sans cela, « quand l'intégration s'est-elle achevée ? » aurait deux
  -- réponses possibles pour la même ligne.
  CONSTRAINT "checklist_terminee_datee_check"
    CHECK (("status" = 'TERMINEE') = ("completed_at" IS NOT NULL))
);

ALTER TABLE "checklist"
  ADD CONSTRAINT "checklist_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "checklist"
  ADD CONSTRAINT "checklist_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- L'idempotence de l'instanciation (CA-1, CA-4) est portée **ici** et non par
-- une lecture préalable : deux enregistrements simultanés de la même fiche
-- passeraient entre les mailles d'un « vérifier puis insérer ».
CREATE UNIQUE INDEX "checklist_tenant_id_employee_id_type_key"
  ON "checklist" ("tenant_id", "employee_id", "type");

CREATE INDEX "checklist_tenant_id_status_idx" ON "checklist" ("tenant_id", "status");

CREATE TABLE "checklist_task" (
  "id"              uuid NOT NULL,
  "tenant_id"       uuid NOT NULL,
  "checklist_id"    uuid NOT NULL,
  "label"           varchar(200) NOT NULL,
  "role_origin"     varchar(40),
  "assignee_id"     uuid,
  "due_date"        date NOT NULL,
  "status"          "checklist_task_status" NOT NULL DEFAULT 'A_FAIRE',
  "completed_at"    timestamp(3),
  "completed_by_id" uuid,
  "automatic"       boolean NOT NULL DEFAULT false,
  "position"        integer NOT NULL,
  "created_at"      timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      timestamp(3) NOT NULL,

  CONSTRAINT "checklist_task_pkey" PRIMARY KEY ("id"),

  -- Même raison que ci-dessus : une tâche faite porte sa date, une tâche à
  -- faire n'en porte pas.
  CONSTRAINT "checklist_task_faite_datee_check"
    CHECK (("status" = 'FAITE') = ("completed_at" IS NOT NULL))
);

ALTER TABLE "checklist_task"
  ADD CONSTRAINT "checklist_task_checklist_id_fkey"
  FOREIGN KEY ("checklist_id") REFERENCES "checklist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "checklist_task"
  ADD CONSTRAINT "checklist_task_assignee_id_fkey"
  FOREIGN KEY ("assignee_id") REFERENCES "employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "checklist_task"
  ADD CONSTRAINT "checklist_task_completed_by_id_fkey"
  FOREIGN KEY ("completed_by_id") REFERENCES "employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "checklist_task_tenant_id_checklist_id_idx"
  ON "checklist_task" ("tenant_id", "checklist_id");

-- La sélection de la tâche quotidienne (CA-3) : échue et pas faite.
CREATE INDEX "checklist_task_tenant_id_status_due_date_idx"
  ON "checklist_task" ("tenant_id", "status", "due_date");

-- « Mes tâches » (`/moi/taches`).
CREATE INDEX "checklist_task_tenant_id_assignee_id_status_idx"
  ON "checklist_task" ("tenant_id", "assignee_id", "status");

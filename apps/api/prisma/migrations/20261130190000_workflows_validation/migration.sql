-- HRP-067 — Circuits de validation configurables (`CFG-WFL-001`, `EXI-CON-01`).
--
-- Un circuit est une suite d'étapes séquentielles, et rien de plus : pas de
-- branche, pas de parallèle, pas d'expression libre. Un moteur généraliste
-- répondrait à des besoins que personne n'a exprimés et coûterait un langage
-- à apprendre, à documenter et à déboguer.
--
-- **Un circuit ne se modifie pas, il se versionne** (`CA-5`) : enregistrer
-- ajoute une version, et une demande garde celle de sa soumission. C'est la
-- décision de `HRP-056` pour les règles d'acquisition, et pour la même
-- raison — changer le circuit en septembre ne doit pas réécrire le chemin
-- qu'a suivi une demande de mars.

CREATE TYPE "workflow_domain" AS ENUM ('CONGES', 'POSTES', 'PRIMES');

-- `RH` est une **population**, jamais un nom tiré au sort (`HRP-063`).
CREATE TYPE "workflow_approver_type" AS ENUM
  ('MANAGER', 'MANAGER_N2', 'ROLE', 'PERSONNE', 'RH');

CREATE TABLE "workflow" (
  "id"                  uuid NOT NULL,
  "tenant_id"           uuid NOT NULL,
  "domain"              "workflow_domain" NOT NULL,
  "version"             integer NOT NULL,
  "created_at"          timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by_user_id"  uuid,

  CONSTRAINT "workflow_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workflow"
  ADD CONSTRAINT "workflow_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "workflow"
  ADD CONSTRAINT "workflow_created_by_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL;

-- Une version par domaine et par numéro : c'est la clé qui fait qu'une
-- version ne se réécrit pas, et que deux enregistrements simultanés ne
-- produisent pas deux circuits portant le même numéro.
CREATE UNIQUE INDEX "workflow_version_unique_idx"
  ON "workflow" ("tenant_id", "domain", "version");

-- « Quelle version s'applique ? » : la plus haute du domaine.
CREATE INDEX "workflow_en_vigueur_idx"
  ON "workflow" ("tenant_id", "domain", "version" DESC);

CREATE TABLE "workflow_step" (
  "id"            uuid NOT NULL,
  "tenant_id"     uuid NOT NULL,
  "workflow_id"   uuid NOT NULL,
  "position"      integer NOT NULL,
  "approver_type" "workflow_approver_type" NOT NULL,
  "approver_ref"  uuid,
  "condition"     jsonb,
  "sla_days"      integer,

  CONSTRAINT "workflow_step_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workflow_step"
  ADD CONSTRAINT "workflow_step_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CASCADE` : une étape n'existe pas sans son circuit.
ALTER TABLE "workflow_step"
  ADD CONSTRAINT "workflow_step_workflow_id_fkey"
  FOREIGN KEY ("workflow_id") REFERENCES "workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "workflow_step_position_unique_idx"
  ON "workflow_step" ("workflow_id", "position");

-- Le contrat du type de valideur, en base parce que l'écran n'est pas le seul
-- chemin d'écriture : un rôle sans référence ne désigne personne, et un
-- « manager direct » avec une référence laisse croire qu'elle compte.
ALTER TABLE "workflow_step"
  ADD CONSTRAINT "workflow_step_reference_check" CHECK (
    ("approver_type" IN ('ROLE', 'PERSONNE')) = ("approver_ref" IS NOT NULL)
  );

ALTER TABLE "workflow_step"
  ADD CONSTRAINT "workflow_step_position_check" CHECK ("position" >= 1);

ALTER TABLE "workflow_step"
  ADD CONSTRAINT "workflow_step_sla_check" CHECK (
    "sla_days" IS NULL OR ("sla_days" >= 1 AND "sla_days" <= 90)
  );

-- ---------------------------------------------------------------------------
-- Une version ne se réécrit pas
-- ---------------------------------------------------------------------------
--
-- Même doctrine que les règles d'acquisition (`HRP-056`) : corriger un circuit
-- consiste à en enregistrer une version de plus, jamais à repeindre celle
-- qu'ont suivie les demandes de l'an dernier. `CA-5` ne tient pas autrement —
-- une demande garde l'identifiant de sa version, encore faut-il que cette
-- version dise toujours la même chose.
CREATE OR REPLACE FUNCTION "hrp_workflow_immuable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'workflow est versionné : enregistrer une nouvelle version, jamais modifier'
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "workflow_immuable"
  BEFORE UPDATE ON "workflow"
  FOR EACH ROW EXECUTE FUNCTION "hrp_workflow_immuable"();

CREATE TRIGGER "workflow_step_immuable"
  BEFORE UPDATE ON "workflow_step"
  FOR EACH ROW EXECUTE FUNCTION "hrp_workflow_immuable"();

-- ---------------------------------------------------------------------------
-- La demande garde son circuit
-- ---------------------------------------------------------------------------
--
-- `RESTRICT` : une version suivie par une demande ne se supprime pas. Le
-- circuit d'une demande en cours doit rester lisible jusqu'à sa décision, et
-- au-delà — « pourquoi cette demande est-elle passée par les RH ? » se pose
-- des mois plus tard.
ALTER TABLE "leave_request"
  ADD COLUMN "workflow_id"   uuid,
  ADD COLUMN "workflow_step" integer;

ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_workflow_fkey"
  FOREIGN KEY ("workflow_id") REFERENCES "workflow"("id") ON DELETE RESTRICT;

-- Les deux colonnes vont ensemble : une demande suit un circuit à une étape
-- donnée, ou n'en suit aucun. L'absence de circuit est la cascade de
-- `HRP-063`, et c'est le défaut (`CA-1`).
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_workflow_check" CHECK (
    ("workflow_id" IS NULL) = ("workflow_step" IS NULL)
  );

-- Entretien et plan de développement (HRP-091, `PERF-MTG-001`, `EXI-PER-07`).
--
-- Trois décisions tiennent en base.
--
-- **Aucune colonne de notes privées.** La table n'en a pas, donc il
-- n'existe nulle part où en écrire : l'asymétrie que le module exclut par
-- cadrage est écartée par la **structure** et non par une consigne — même
-- forme que `RG-CON-05` chez `HRP-072` et que le gabarit unique de
-- `HRP-066`.
--
-- **Un entretien par évaluation**, par un index unique : deux lignes
-- auraient posé la question de laquelle fait foi (`HRP-038`, même
-- arbitrage).
--
-- **`CA-7` est posée deux fois**, service et déclencheur : un entretien ne
-- se consigne que sur une évaluation **finalisée**, et l'écran n'est pas le
-- seul chemin d'écriture (`HRP-035`, `HRP-063`, `HRP-084`, même règle).
CREATE TYPE "DevelopmentActionStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'DONE', 'ABANDONED');

CREATE TABLE "evaluation_meeting" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evaluation_id" UUID NOT NULL,
    "held_on" DATE NOT NULL,
    "notes" VARCHAR(8000) NOT NULL,
    "conducted_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "evaluation_meeting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "development_action" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "meeting_id" UUID NOT NULL,
    "label" VARCHAR(300) NOT NULL,
    "owner_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "status" "DevelopmentActionStatus" NOT NULL DEFAULT 'TODO',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "development_action_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "evaluation_meeting_evaluation_id_key"
  ON "evaluation_meeting" ("evaluation_id");

CREATE INDEX "evaluation_meeting_tenant_id_evaluation_id_idx"
  ON "evaluation_meeting" ("tenant_id", "evaluation_id");

CREATE INDEX "development_action_tenant_id_owner_id_status_due_on_idx"
  ON "development_action" ("tenant_id", "owner_id", "status", "due_on");

CREATE INDEX "development_action_tenant_id_meeting_id_idx"
  ON "development_action" ("tenant_id", "meeting_id");

ALTER TABLE "evaluation_meeting"
  ADD CONSTRAINT "evaluation_meeting_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "evaluation_meeting"
  ADD CONSTRAINT "evaluation_meeting_evaluation_id_fkey"
  FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "evaluation_meeting"
  ADD CONSTRAINT "evaluation_meeting_conducted_by_id_fkey"
  FOREIGN KEY ("conducted_by_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "development_action"
  ADD CONSTRAINT "development_action_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "development_action"
  ADD CONSTRAINT "development_action_meeting_id_fkey"
  FOREIGN KEY ("meeting_id") REFERENCES "evaluation_meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "development_action"
  ADD CONSTRAINT "development_action_owner_id_fkey"
  FOREIGN KEY ("owner_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CA-7` en base — l'entretien suppose une évaluation arrêtée.
--
-- Le déclencheur regarde aussi l'**entreprise** des deux dossiers cités :
-- une clé étrangère ne dit rien du `tenant_id` de la ligne visée, et c'est
-- le même trou que `HRP-036` avait bouché pour le lien manager et `HRP-078`
-- pour l'évaluateur.
CREATE OR REPLACE FUNCTION "hrp_entretien_evaluation_finalisee"() RETURNS trigger AS $$
DECLARE
  statut text;
  tenant_conducteur uuid;
BEGIN
  SELECT e."status"::text INTO statut FROM "evaluation" e WHERE e."id" = NEW."evaluation_id";

  IF statut IS DISTINCT FROM 'FINALIZED' THEN
    RAISE EXCEPTION 'evaluation_meeting : l''évaluation % n''est pas finalisée (%)',
      NEW."evaluation_id", COALESCE(statut, 'inconnue')
      USING ERRCODE = '23514';
  END IF;

  SELECT "tenant_id" INTO tenant_conducteur FROM "employee" WHERE "id" = NEW."conducted_by_id";

  IF tenant_conducteur IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'evaluation_meeting : le conducteur appartient à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_meeting_finalisee"
  BEFORE INSERT OR UPDATE ON "evaluation_meeting"
  FOR EACH ROW EXECUTE FUNCTION "hrp_entretien_evaluation_finalisee"();

-- `CA-3` en base — le responsable d'une action est l'un des deux de la
-- pièce : l'évalué ou le conducteur de l'entretien.
--
-- Une action convenue à deux n'engage pas un tiers qui n'y était pas, et
-- « on en a parlé entre nous » est exactement ce qu'une contestation vient
-- vérifier. La règle est posée au service **et** ici, parce que l'écran
-- n'est pas le seul chemin d'écriture.
CREATE OR REPLACE FUNCTION "hrp_action_responsable_de_la_piece"() RETURNS trigger AS $$
DECLARE
  evalue uuid;
  conducteur uuid;
  tenant_entretien uuid;
BEGIN
  SELECT e."employee_id", m."conducted_by_id", m."tenant_id"
    INTO evalue, conducteur, tenant_entretien
    FROM "evaluation_meeting" m
    JOIN "evaluation" e ON e."id" = m."evaluation_id"
   WHERE m."id" = NEW."meeting_id";

  IF tenant_entretien IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'development_action : l''entretien appartient à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."owner_id" IS DISTINCT FROM evalue AND NEW."owner_id" IS DISTINCT FROM conducteur THEN
    RAISE EXCEPTION 'development_action : le responsable % n''est ni l''évalué ni le conducteur',
      NEW."owner_id"
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "development_action_responsable"
  BEFORE INSERT OR UPDATE ON "development_action"
  FOR EACH ROW EXECUTE FUNCTION "hrp_action_responsable_de_la_piece"();

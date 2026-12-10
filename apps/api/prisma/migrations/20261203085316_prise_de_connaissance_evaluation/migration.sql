-- Prise de connaissance et commentaire de l'évalué (HRP-090, `RG-EVA-08`).
--
-- Deux tables, et deux décisions.
--
-- **Le cycle de finalisation est l'horodatage de finalisation lui-même.**
-- `HRP-087` a posé que rouvrir **efface** `evaluation.finalized_at` ; une
-- nouvelle finalisation en pose une nouvelle, et la prise de connaissance
-- précédente cesse d'être celle du cycle courant sans qu'aucun compteur
-- n'ait à être tenu ni remis à zéro (`CA-7`). L'unicité porte sur le couple
-- (évaluation, cycle) : **l'idempotence vient de la base** (`HRP-046`,
-- `HRP-055`, `HRP-078`), jamais d'un contrôle d'état côté service.
--
-- **Une table distincte de `evaluation_note`.** Celle-ci porte un `CHECK`
-- qui refuse l'évalué comme auteur (`RG-EVA-02`, `HRP-085`) : y faire entrer
-- sa parole aurait obligé à desserrer précisément la contrainte qui garantit
-- qu'il n'évalue pas.
CREATE TABLE "evaluation_acknowledgement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evaluation_id" UUID NOT NULL,
    "finalized_for_at" TIMESTAMP(3) NOT NULL,
    "acknowledged_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evaluation_acknowledgement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "evaluation_employee_comment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "evaluation_id" UUID NOT NULL,
    "finalized_for_at" TIMESTAMP(3) NOT NULL,
    "content" VARCHAR(4000) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evaluation_employee_comment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "evaluation_acknowledgement_tenant_id_evaluation_id_idx"
  ON "evaluation_acknowledgement" ("tenant_id", "evaluation_id");

CREATE UNIQUE INDEX "evaluation_acknowledgement_tenant_id_evaluation_id_finalize_key"
  ON "evaluation_acknowledgement" ("tenant_id", "evaluation_id", "finalized_for_at");

CREATE INDEX "evaluation_employee_comment_tenant_id_evaluation_id_created_idx"
  ON "evaluation_employee_comment" ("tenant_id", "evaluation_id", "created_at");

ALTER TABLE "evaluation_acknowledgement"
  ADD CONSTRAINT "evaluation_acknowledgement_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "evaluation_acknowledgement"
  ADD CONSTRAINT "evaluation_acknowledgement_evaluation_id_fkey"
  FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "evaluation_employee_comment"
  ADD CONSTRAINT "evaluation_employee_comment_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "evaluation_employee_comment"
  ADD CONSTRAINT "evaluation_employee_comment_evaluation_id_fkey"
  FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Ajout seul, avec la porte de purge déjà déclarée pour les évaluations.
--
-- Même règle que le journal d'audit (`HRP-026`), l'historique professionnel
-- (`HRP-043`) et la note complémentaire (`HRP-088`) : `UPDATE` est refusé
-- **sans condition** — un accusé de lecture qu'on peut retirer n'en est pas
-- un, et un désaccord réécrit après coup ne vaut rien devant qui vient le
-- relire. `DELETE` n'est permis que si la transaction a posé
-- `hrp.evaluation_purge`, qui est la porte par laquelle une entreprise
-- s'efface et par laquelle passera la purge de rétention (`HRP-099`).
--
-- La porte est **celle des évaluations** et non une quatrième : ces lignes
-- tombent en cascade avec l'évaluation, et leur ouvrir une porte à part
-- aurait obligé à en poser deux pour effacer la même évaluation.
CREATE OR REPLACE FUNCTION hrp_acte_evalue_en_ajout_seul()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('hrp.evaluation_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION
    '% is append-only: % is refused', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "evaluation_acknowledgement_ajout_seul"
  BEFORE UPDATE OR DELETE ON "evaluation_acknowledgement"
  FOR EACH ROW EXECUTE FUNCTION hrp_acte_evalue_en_ajout_seul();

CREATE TRIGGER "evaluation_employee_comment_ajout_seul"
  BEFORE UPDATE OR DELETE ON "evaluation_employee_comment"
  FOR EACH ROW EXECUTE FUNCTION hrp_acte_evalue_en_ajout_seul();

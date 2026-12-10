-- HRP-067 — L'unicité d'une étape commence par l'entreprise.
--
-- `(workflow_id, position)` suffisait en pratique : un circuit n'appartient
-- qu'à une entreprise, et sa clé primaire est déjà cloisonnée. Mais la
-- convention d'isolation (`HRP-011`) veut que **toute** contrainte d'unicité
-- commence par `tenant_id`, et le test de conformité du schéma le vérifie —
-- précisément pour qu'on n'ait pas à refaire ce raisonnement table par table,
-- et pour qu'il ne soit pas faux le jour où un circuit se partagerait.
DROP INDEX "workflow_step_position_unique_idx";

CREATE UNIQUE INDEX "workflow_step_position_unique_idx"
  ON "workflow_step" ("tenant_id", "workflow_id", "position");

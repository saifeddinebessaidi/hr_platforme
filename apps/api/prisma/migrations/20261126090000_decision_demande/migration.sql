-- HRP-062 — Décision sur une demande de congé (écran `LEA-REQ-002`).
--
-- `decided_at` existait déjà (HRP-060) : il dit *quand*. Manquaient *qui* et
-- *pourquoi*, que `CA-4` et `EXI-CON-04` exigent tous deux — le second
-- valideur doit apprendre qui a tranché, et l'employé lire le motif du refus.

ALTER TABLE "leave_request"
  ADD COLUMN "decided_by_user_id" UUID,
  ADD COLUMN "decision_reason"    VARCHAR(500);

ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_decided_by_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL;

-- `EXI-CON-04`, `TST-011` — **un refus sans motif n'existe pas**, et la règle
-- tient en base parce que l'écran n'est pas le seul chemin d'écriture : un
-- refus muet posté à la main serait exactement le litige que la règle existe
-- pour éviter. Dix caractères au moins, comme tout motif qui défait une
-- décision sur cette plateforme (`HRP-021`).
--
-- L'annulation suit la même règle côté service, mais pas ici : `HRP-064`
-- ouvrira une annulation par l'employé d'une demande **en attente**, qu'il
-- n'a rien à justifier — une contrainte posée aujourd'hui sur `CANCELLED`
-- aurait à être défaite demain.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_motif_refus_check" CHECK (
    "status" <> 'REJECTED'
    OR length(btrim(COALESCE("decision_reason", ''))) >= 10
  );

-- Une décision a un instant *et* un auteur. Le seul cas sans auteur serait
-- une décision automatique, et il n'en existe aucune sur ce circuit : refuser
-- vaut mieux que laisser une ligne dont personne ne répond.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_decideur_check" CHECK (
    ("decided_at" IS NOT NULL) = ("decided_by_user_id" IS NOT NULL)
  );

-- La file du valideur se lit déjà par `(tenant_id, approver_user_id, status)`.
-- Ce qui manquait est « qu'ai-je tranché, et quand ? », posée par l'historique
-- de l'écran et par les rappels de `HRP-066`.
CREATE INDEX "leave_request_decideur_idx"
  ON "leave_request" ("tenant_id", "decided_by_user_id", "decided_at" DESC);

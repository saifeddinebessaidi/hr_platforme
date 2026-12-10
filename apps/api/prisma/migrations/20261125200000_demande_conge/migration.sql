-- HRP-060 — Demande de congé (`LEA-REQ-001`).
--
-- Le décompte est **figé** sur la ligne (`half_days`) : un calcul refait à la
-- lecture changerait de résultat le jour où l'entreprise ajoute un jour férié
-- ou corrige un rythme de travail. Ce qui a été demandé et retenu ne se
-- réécrit pas après coup.

CREATE TYPE "LeaveRequestStatus" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "LeaveHalfDay" AS ENUM ('MORNING', 'AFTERNOON');

CREATE TABLE "leave_request" (
  "id"               UUID PRIMARY KEY,
  "tenant_id"        UUID NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "employee_id"      UUID NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT,
  "leave_type_id"    UUID NOT NULL REFERENCES "leave_type"("id") ON DELETE RESTRICT,
  "start_date"       DATE NOT NULL,
  "end_date"         DATE NOT NULL,
  "start_half"       "LeaveHalfDay" NOT NULL DEFAULT 'MORNING',
  "end_half"         "LeaveHalfDay" NOT NULL DEFAULT 'AFTERNOON',
  "half_days"        INTEGER NOT NULL,
  "status"           "LeaveRequestStatus" NOT NULL DEFAULT 'PENDING',
  "reason"           VARCHAR(500),
  "proof_file_id"    UUID UNIQUE REFERENCES "file"("id") ON DELETE SET NULL,
  "approver_user_id" UUID REFERENCES "app_user"("id") ON DELETE SET NULL,
  "submitted_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_at"       TIMESTAMP(3),
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       TIMESTAMP(3) NOT NULL
);

-- Ce que le service dit déjà, répété en base : l'écran n'est pas le seul
-- chemin d'écriture, et une correction SQL faite à la main n'a pas à pouvoir
-- inscrire une absence qui finit avant de commencer.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_periode_check" CHECK ("end_date" >= "start_date");

-- Une demande qui ne décompte rien n'est pas une demande. Le congé **sans
-- solde** existe (`deducts_balance = false`), mais il décompte quand même des
-- jours : ce qu'il ne fait pas, c'est entamer un solde.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_half_days_check" CHECK ("half_days" > 0);

-- Une demande du même jour ne peut pas commencer l'après-midi pour finir le
-- matin. Hors de ce cas, l'ordre des demi-journées n'a pas de sens à vérifier.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_demi_journees_check" CHECK (
    "start_date" <> "end_date"
    OR NOT ("start_half" = 'AFTERNOON' AND "end_half" = 'MORNING')
  );

-- Une décision porte une date, et une demande sans décision n'en porte pas :
-- un `decided_at` sur une demande en attente laisserait croire à un geste qui
-- n'a pas eu lieu.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_decision_check" CHECK (
    ("status" IN ('APPROVED', 'REJECTED', 'CANCELLED')) = ("decided_at" IS NOT NULL)
  );

CREATE INDEX "leave_request_employe_statut_idx"
  ON "leave_request" ("tenant_id", "employee_id", "status", "start_date");
CREATE INDEX "leave_request_valideur_idx"
  ON "leave_request" ("tenant_id", "approver_user_id", "status");

-- La colonne existait depuis `HRP-058`, en attente de sa table — comme
-- `department.manager_employee_id` a attendu `HRP-036`.
--
-- `RESTRICT` : une demande qui a retenu du solde ne se supprime pas. Elle
-- s'annule (`HRP-064`), ce qui écrit une libération, et la table des
-- mouvements étant en ajout seul, l'histoire reste lisible.
ALTER TABLE "leave_balance_movement"
  ADD CONSTRAINT "leave_balance_movement_request_id_fkey"
  FOREIGN KEY ("request_id") REFERENCES "leave_request"("id") ON DELETE RESTRICT;

CREATE INDEX "leave_balance_movement_request_idx"
  ON "leave_balance_movement" ("tenant_id", "request_id");

-- HRP-061 — Réglages de politique que les contrôles serveur consultent.
--
-- Trois **indicateurs de comportement** sur le type, et non un comportement
-- déduit de son code (`HRP-056`) : `if (type.code === 'MALADIE')` serait la
-- première ligne d'un fork par client.
--
-- Les trois défauts décrivent le type le plus courant — aucun préavis, pas de
-- dérogation, pas de régularisation —, si bien que les types déjà créés ne
-- changent pas de comportement en migrant.

ALTER TABLE "leave_type"
  ADD COLUMN "notice_days"      INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "allows_waiver"    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "allows_backdated" BOOLEAN NOT NULL DEFAULT false;

-- Un préavis négatif n'a pas de sens, et au-delà d'un an c'est une faute de
-- saisie. Ce que le schéma dit déjà, répété là où l'écran n'est pas le seul
-- chemin d'écriture.
ALTER TABLE "leave_type"
  ADD CONSTRAINT "leave_type_notice_days_check"
  CHECK ("notice_days" >= 0 AND "notice_days" <= 365);

-- Une dérogation ne lève que ce qui existe : l'autoriser sans préavis
-- laisserait un réglage sans effet, que personne ne saurait relire.
ALTER TABLE "leave_type"
  ADD CONSTRAINT "leave_type_waiver_check"
  CHECK (NOT "allows_waiver" OR "notice_days" > 0);

-- Motif de dérogation au préavis, porté par la demande qui l'invoque
-- (`HRP-061`, CA-3). Dix caractères au moins, comme tout motif qui lève une
-- règle sur cette plateforme (`HRP-021`).
ALTER TABLE "leave_request"
  ADD COLUMN "waiver_reason" VARCHAR(500);

ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_waiver_reason_check"
  CHECK ("waiver_reason" IS NULL OR length(btrim("waiver_reason")) >= 10);

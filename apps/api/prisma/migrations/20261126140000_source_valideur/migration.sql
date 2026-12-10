-- HRP-063 — Désignation du valideur (`RG-CON-04`, `TST-012`).
--
-- Deux ajouts. La **source** du valideur, figée à la soumission (`CA-6`) :
-- une demande partie aux RH faute de manager ne doit pas retomber sur le
-- manager nommé la semaine suivante. Et le **refus de l'auto-validation**,
-- posé en base parce que l'écran n'est pas le seul chemin d'écriture.

CREATE TYPE "leave_approver_source" AS ENUM ('MANAGER', 'DELEGATE', 'HR');

-- Les RH sont une **population** : la source dit « RH » et aucun compte n'est
-- nommé. Désigner l'un des quatre au hasard chargerait quelqu'un sans qu'il
-- l'ait su et dédouanerait les trois autres (`HRP-055` a tranché la même
-- question dans le même sens).
ALTER TABLE "leave_request"
  ADD COLUMN "approver_source" "leave_approver_source";

-- Reprise de l'existant : une demande déjà pourvue d'un valideur nommé vient
-- du manager direct, c'est le seul chemin que `HRP-060` connaissait.
UPDATE "leave_request"
  SET "approver_source" = CASE
    WHEN "approver_user_id" IS NOT NULL THEN 'MANAGER'::"leave_approver_source"
    ELSE 'HR'::"leave_approver_source"
  END;

ALTER TABLE "leave_request"
  ALTER COLUMN "approver_source" SET NOT NULL,
  ALTER COLUMN "approver_source" SET DEFAULT 'HR';

-- Le contrat de la colonne, en une ligne : un nom pour un manager ou un
-- délégué, aucun pour les RH. Sans elle, « sans valideur » et « confié aux
-- RH » seraient le même `NULL`, et la file des RH ne saurait pas lesquels
-- lui reviennent.
ALTER TABLE "leave_request"
  ADD CONSTRAINT "leave_request_source_valideur_check" CHECK (
    ("approver_source" = 'HR') = ("approver_user_id" IS NULL)
  );

-- La file des RH : « ce qui attend une décision et n'est confié à personne ».
CREATE INDEX "leave_request_file_rh_idx"
  ON "leave_request" ("tenant_id", "approver_source", "status");

-- -------------------------------------------------------------------------
-- `RG-CON-04`, `TST-012` — nul ne valide sa propre demande
-- -------------------------------------------------------------------------
--
-- En base et non seulement au service : la règle est une séparation des
-- rôles, et une séparation qui ne tient que dans une couche applicative n'en
-- est pas une. Une clé étrangère ne saurait pas l'exprimer — la comparaison
-- passe par le dossier du demandeur, donc par une jointure.
CREATE OR REPLACE FUNCTION hrp_leave_request_pas_soi_meme()
RETURNS TRIGGER AS $$
DECLARE
  compte_demandeur UUID;
BEGIN
  SELECT e."user_id" INTO compte_demandeur
    FROM "employee" e
   WHERE e."id" = NEW."employee_id";

  IF compte_demandeur IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."approver_user_id" = compte_demandeur THEN
    RAISE EXCEPTION 'un employé ne peut pas être le valideur de sa propre demande'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."decided_by_user_id" = compte_demandeur THEN
    RAISE EXCEPTION 'un employé ne peut pas décider de sa propre demande'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "leave_request_pas_soi_meme"
  BEFORE INSERT OR UPDATE ON "leave_request"
  FOR EACH ROW EXECUTE FUNCTION hrp_leave_request_pas_soi_meme();

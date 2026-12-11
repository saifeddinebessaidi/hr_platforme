-- HRP-126 — correctif de `hrp_objectif_regles` (`CA-5`, `CA-8`).
--
-- La garde de la proposition de compétence comparait `NEW."skill_proposal"`
-- par `=` et `IN` : quand la nouvelle valeur est `NULL`, ces comparaisons
-- rendent `NULL`, la condition entière vaut `NULL`, et `IF NULL` ne lève
-- rien — le pas `PROPOSEE → NULL` passait donc, effaçant une proposition
-- en attente sur un objectif clos (`HRP-075`, leçon déjà payée). Les
-- comparaisons portent désormais sur des valeurs non nulles. Le reste de la
-- fonction est recopié à l'identique de `20261221100000_hrp126_objectifs`.

CREATE OR REPLACE FUNCTION hrp_objectif_regles() RETURNS trigger AS $$
DECLARE
  tenant_cite uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" <> 'EN_COURS'
     AND ROW(NEW."employee_id", NEW."title", NEW."description", NEW."success_criterion",
             NEW."due_on", NEW."weight_hundredths", NEW."status", NEW."closed_at",
             NEW."meeting_id", NEW."target_skill_id", NEW."target_skill_level")
         IS DISTINCT FROM
         ROW(OLD."employee_id", OLD."title", OLD."description", OLD."success_criterion",
             OLD."due_on", OLD."weight_hundredths", OLD."status", OLD."closed_at",
             OLD."meeting_id", OLD."target_skill_id", OLD."target_skill_level")
  THEN
    RAISE EXCEPTION 'HRP-126 (CA-8) : un objectif clos ne se modifie plus (statut %)', OLD."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."skill_proposal" IS DISTINCT FROM NEW."skill_proposal"
     AND NOT (OLD."skill_proposal" IS NULL
              AND NEW."skill_proposal" IS NOT DISTINCT FROM 'PROPOSEE')
     AND NOT (OLD."skill_proposal" IS NOT DISTINCT FROM 'PROPOSEE'
              AND NEW."skill_proposal" IS NOT NULL
              AND NEW."skill_proposal" IN ('CONFIRMEE', 'ECARTEE'))
  THEN
    RAISE EXCEPTION 'HRP-126 (CA-5) : proposition de compétence % -> % refusée',
      OLD."skill_proposal", NEW."skill_proposal" USING ERRCODE = 'check_violation';
  END IF;

  SELECT "tenant_id" INTO tenant_cite FROM "employee" WHERE "id" = NEW."employee_id";
  IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'HRP-126 : le dossier cité n''appartient pas à cette entreprise'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."target_skill_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_cite FROM "skill" WHERE "id" = NEW."target_skill_id";
    IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'HRP-126 : la compétence citée n''appartient pas à cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."meeting_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_cite FROM "evaluation_meeting" WHERE "id" = NEW."meeting_id";
    IF tenant_cite IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'HRP-126 : l''entretien cité n''appartient pas à cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

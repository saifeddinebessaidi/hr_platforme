-- HRP-133 — correctif du déclencheur `hrp_sso_entreprise`.
--
-- La fonction est partagée par trois tables, et sa seconde condition lisait
-- `NEW."configuration_id"` derrière un `TG_TABLE_NAME = 'sso_compte_secours'
-- AND …` : PL/pgSQL n'évalue pas un `AND` en court-circuit au moment de
-- préparer l'expression, si bien que toute insertion dans `identite_sso` et
-- `sso_tentative` — qui n'ont pas cette colonne — échouait (« record "new"
-- has no field "configuration_id" »). Aucune connexion SSO ne pouvait donc
-- démarrer. La condition est désormais imbriquée : le champ n'est lu que sur
-- la table qui le porte. La règle elle-même ne change pas.
CREATE OR REPLACE FUNCTION hrp_sso_entreprise() RETURNS trigger AS $$
BEGIN
  IF NEW."user_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "app_user" u WHERE u."id" = NEW."user_id" AND u."tenant_id" = NEW."tenant_id"
  ) THEN
    RAISE EXCEPTION 'hrp_sso_entreprise: compte d''une autre entreprise' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'sso_compte_secours' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "configuration_sso" c
      WHERE c."id" = NEW."configuration_id" AND c."tenant_id" = NEW."tenant_id"
    ) THEN
      RAISE EXCEPTION 'hrp_sso_entreprise: configuration d''une autre entreprise' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

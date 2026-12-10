-- ---------------------------------------------------------------------------
-- Cloisonnement plateforme / entreprise — HRP-022, CA-2
--
-- Une permission d'un domaine **réservé au tenant** ne peut pas être portée
-- par un rôle de portée `PLATEFORME`, et une permission d'exploitation du SaaS
-- ne peut pas être portée par un rôle d'entreprise.
--
-- La règle existe aussi en TypeScript (`verifierPermissionsDuRole`), où elle
-- sait dire *pourquoi* à l'écran de `HRP-098`. Elle est **ici** parce que
-- l'écran n'est pas le seul chemin d'écriture : une migration de données, une
-- correction en console `psql` ou un futur import de matrice passeraient à
-- côté. Le seul endroit par lequel toutes les écritures passent est la table.
--
-- Le domaine n'est pas redéduit du code : la table `permission` le porte déjà
-- (`permission.domain`), alimentée par le catalogue à chaque amorçage.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION role_permission_cloisonnement() RETURNS trigger AS $$
DECLARE
  portee_plateforme boolean;
  domaine text;
BEGIN
  SELECT 'PLATEFORME' = ANY(r.allowed_scopes)
    INTO portee_plateforme
    FROM "role" r
   WHERE r.id = NEW.role_id;

  SELECT p.domain INTO domaine
    FROM "permission" p
   WHERE p.code = NEW.permission_code;

  IF portee_plateforme AND domaine IS DISTINCT FROM 'plateforme' THEN
    RAISE EXCEPTION
      'permission "%" du domaine "%", réservé aux entreprises, sur un rôle de portée plateforme (HRP-022, CA-2)',
      NEW.permission_code, domaine
      USING ERRCODE = '42501';
  END IF;

  IF NOT portee_plateforme AND domaine = 'plateforme' THEN
    RAISE EXCEPTION
      'permission "%" d''exploitation de la plateforme sur un rôle d''entreprise (HRP-022, CA-2)',
      NEW.permission_code
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER role_permission_cloisonnement_ligne
  BEFORE INSERT OR UPDATE ON "role_permission"
  FOR EACH ROW EXECUTE FUNCTION role_permission_cloisonnement();

-- ---------------------------------------------------------------------------
-- Un rôle de portée plateforme ne peut admettre **que** cette portée.
--
-- Sans cette contrainte, un rôle attribuable des deux côtés n'aurait besoin
-- d'aucune permission interdite pour rouvrir la brèche : il suffirait de
-- l'attribuer deux fois, une fois hors entreprise et une fois dedans.
-- ---------------------------------------------------------------------------

ALTER TABLE "role"
  ADD CONSTRAINT "role_portee_plateforme_exclusive"
  CHECK (
    NOT ('PLATEFORME' = ANY(allowed_scopes))
    OR array_length(allowed_scopes, 1) = 1
  );

-- Archivage d'un modèle en service (HRP-075).
--
-- Le déclencheur posé par `20261201090000_modele_evaluation` comparait les
-- colonnes par `ROW(...) = ROW(...)`. Un `NULL` — une description absente,
-- un parent absent — rend cette comparaison **nulle** et non vraie : la
-- dérogation d'archivage ne s'appliquait donc jamais dès qu'une colonne
-- facultative était vide, c'est-à-dire presque toujours.
--
-- `IS NOT DISTINCT FROM` compare les `NULL` entre eux comme des valeurs
-- égales, ce qui est exactement ce qu'on veut dire ici : « rien d'autre n'a
-- bougé ».
CREATE OR REPLACE FUNCTION "hrp_evaluation_template_immuable"() RETURNS trigger AS $$
BEGIN
  -- L'archivage reste possible sur un modèle utilisé : retirer une grille du
  -- service ne réécrit aucune évaluation passée, et l'interdire enfermerait
  -- l'entreprise dans sa première grille.
  IF TG_OP = 'UPDATE'
     AND NEW."status" = 'ARCHIVED'
     AND OLD."status" <> 'ARCHIVED'
     AND ROW(NEW."name", NEW."description", NEW."scale_min", NEW."scale_max",
             NEW."scale_step", NEW."scale_labels", NEW."version", NEW."parent_id")
       IS NOT DISTINCT FROM
         ROW(OLD."name", OLD."description", OLD."scale_min", OLD."scale_max",
             OLD."scale_step", OLD."scale_labels", OLD."version", OLD."parent_id")
  THEN
    RETURN NEW;
  END IF;

  IF "hrp_modele_evaluation_utilise"(COALESCE(NEW."id", OLD."id")) THEN
    RAISE EXCEPTION
      'modele-utilise : ce modèle sert une campagne lancée, créer une nouvelle version'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

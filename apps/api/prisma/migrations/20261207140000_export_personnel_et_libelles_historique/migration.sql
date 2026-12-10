-- Export personnel et libellés d'historique (HRP-099, `CA-2`, `CA-3`).
--
-- Deux ajouts, et le second est le plus important.
--
-- **Un domaine de fichier pour l'export personnel.** Le domaine entre dans la
-- clé de stockage et décide de la permission qui ouvre le fichier
-- (`HRP-044`) : l'export d'une personne ne pouvait pas se ranger sous
-- `employe_document`, dont la lecture s'accorde à tout rôle RH, alors que ce
-- fichier porte en plus les coordonnées personnelles et les évaluations.
--
-- **La porte des libellés de l'historique professionnel.** `employee_history`
-- recopie des libellés et non des identifiants (`HRP-043`), ce qui est
-- exactement ce qu'il faut pour relire un parcours des années plus tard — et
-- exactement ce qui laisse le **nom** d'une personne sur le dossier de ceux
-- qu'elle a managés. Anonymiser son dossier sans toucher à ces lignes aurait
-- été une anonymisation annoncée et non faite : `CA-3` dit « les données
-- identifiantes sont remplacées », pas « celles de sa propre ligne ».
--
-- La table reste en ajout seul. Un `UPDATE` ordinaire continue de refuser
-- toute modification de `value_before` et `value_after` — un parcours ne se
-- réécrit pas. Sous `hrp.history_purge`, et sous elle seule, les deux
-- colonnes de **libellé** deviennent modifiables ; tout le reste de la ligne,
-- y compris le dossier, le type de changement, la référence, la date d'effet
-- et l'acteur, reste figé même alors. C'est la porte que `HRP-043` avait
-- nommément réservée à `HRP-099` : elle ne s'ouvre pas par distraction, il
-- faut l'écrire, et elle retombe d'elle-même à la fin de la transaction.

ALTER TYPE "file_domain" ADD VALUE IF NOT EXISTS 'export_personnel';

CREATE OR REPLACE FUNCTION hrp_employee_history_ajout_seul() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  purge_ouverte BOOLEAN := current_setting('hrp.history_purge', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT purge_ouverte THEN
      RAISE EXCEPTION
        'employee_history est en ajout seul : une entrée se corrige, elle ne se supprime pas';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id"
    OR NEW."change_type" IS DISTINCT FROM OLD."change_type"
    OR NEW."value_after_ref" IS DISTINCT FROM OLD."value_after_ref"
    OR NEW."effective_date" IS DISTINCT FROM OLD."effective_date"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
  THEN
    RAISE EXCEPTION
      'employee_history : seules l''application et la correction sont modifiables';
  END IF;

  -- Les libellés : figés, sauf sous la porte de rétention (`HRP-099`).
  IF NOT purge_ouverte
    AND (NEW."value_before" IS DISTINCT FROM OLD."value_before"
      OR NEW."value_after" IS DISTINCT FROM OLD."value_after")
  THEN
    RAISE EXCEPTION
      'employee_history : seules l''application et la correction sont modifiables';
  END IF;

  IF OLD."corrected_at" IS NOT NULL
    AND (NEW."corrected_at" IS DISTINCT FROM OLD."corrected_at"
      OR NEW."correction_reason" IS DISTINCT FROM OLD."correction_reason")
  THEN
    RAISE EXCEPTION 'employee_history : une entrée corrigée ne se corrige pas deux fois';
  END IF;

  RETURN NEW;
END;
$$;

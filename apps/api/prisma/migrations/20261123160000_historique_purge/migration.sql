-- Porte de purge de l'historique professionnel (HRP-043).
--
-- La table est en ajout seul, et c'est voulu : un parcours ne se réécrit pas.
-- Mais « jamais » n'est pas tenable pour une table qui vit des décennies —
-- une purge de rétention devra pouvoir l'alléger, comme `HRP-099` le fait du
-- journal d'audit.
--
-- La porte est donc **la même** : une suppression n'est permise que si la
-- transaction a posé `hrp.history_purge`. Elle ne s'ouvre pas par distraction
-- — il faut l'écrire —, et la suite de tests emprunte exactement ce chemin,
-- parce qu'il n'y en a pas d'autre.
CREATE OR REPLACE FUNCTION hrp_employee_history_ajout_seul() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('hrp.history_purge', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION
        'employee_history est en ajout seul : une entrée se corrige, elle ne se supprime pas';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."tenant_id" IS DISTINCT FROM OLD."tenant_id"
    OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id"
    OR NEW."change_type" IS DISTINCT FROM OLD."change_type"
    OR NEW."value_before" IS DISTINCT FROM OLD."value_before"
    OR NEW."value_after" IS DISTINCT FROM OLD."value_after"
    OR NEW."value_after_ref" IS DISTINCT FROM OLD."value_after_ref"
    OR NEW."effective_date" IS DISTINCT FROM OLD."effective_date"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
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

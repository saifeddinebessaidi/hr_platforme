-- Valeur applicable d'une entrée d'historique (HRP-043, CA-2).
--
-- L'historique stocke des **libellés** : il se relit des années plus tard,
-- quand un département a pu être renommé ou archivé, et résoudre les noms à la
-- lecture raconterait l'organisation d'aujourd'hui plutôt que celle du jour du
-- changement.
--
-- Mais un libellé ne s'applique pas : la tâche quotidienne qui porte un effet
-- différé sur la fiche a besoin de l'identifiant. D'où cette seconde colonne —
-- ce qui se lit et ce qui s'applique ne sont pas la même chose, et faire porter
-- les deux rôles à une seule colonne obligerait à deviner lequel on tient.
ALTER TABLE "employee_history" ADD COLUMN "value_after_ref" varchar(64);

-- Elle entre dans la liste des colonnes figées : une entrée ne se réécrit pas.
CREATE OR REPLACE FUNCTION hrp_employee_history_ajout_seul() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'employee_history est en ajout seul : une entrée se corrige, elle ne se supprime pas';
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

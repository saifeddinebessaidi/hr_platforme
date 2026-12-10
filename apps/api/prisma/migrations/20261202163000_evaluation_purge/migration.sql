-- Porte de purge des réponses d'évaluation (HRP-088).
--
-- `HRP-086` a fermé l'écriture des réponses d'une évaluation arrêtée, et
-- `HRP-088` a rangé l'annulation parmi les statuts arrêtés. Le déclencheur
-- refuse donc aussi leur **suppression**, y compris en cascade — ce qui
-- était vrai depuis `HRP-086` et ne s'était pas encore vu, aucun statut
-- arrêté n'étant alors définitif : on pouvait toujours rouvrir d'un cran
-- (`HRP-087`) avant d'effacer. L'annulation, elle, ne se rouvre pas.
--
-- Conséquence : plus rien ne pouvait supprimer une évaluation annulée, donc
-- ni la suppression d'une entreprise, ni une purge de rétention
-- (`HRP-099`), ni le réamorçage d'une suite de tests.
--
-- La porte est **celle du journal d'audit** (`HRP-026`), de l'historique
-- professionnel (`HRP-043`) et des notes complémentaires : une suppression
-- n'est permise que si la transaction a posé `hrp.evaluation_purge`. Elle ne
-- s'ouvre pas par distraction, et l'**écriture** reste refusée sans
-- condition — c'est elle que `RG-EVA-06` protège, et aucune purge n'a jamais
-- besoin de modifier une note.
CREATE OR REPLACE FUNCTION hrp_reponse_evaluation_verrouillee()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cible uuid;
  statut text;
BEGIN
  cible := COALESCE(NEW.evaluation_id, OLD.evaluation_id);

  SELECT e.status::text INTO statut FROM "evaluation" e WHERE e.id = cible;

  IF statut IN ('FINALIZED', 'NOT_COMPLETED', 'CANCELLED') THEN
    IF TG_OP = 'DELETE' AND current_setting('hrp.evaluation_purge', true) = 'on' THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION
      'evaluation % is locked (%): its answers may not be written',
      cible, statut
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

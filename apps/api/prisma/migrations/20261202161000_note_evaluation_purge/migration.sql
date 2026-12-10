-- Porte de purge des notes complémentaires (HRP-088).
--
-- La table est en ajout seul, et c'est voulu : un avis daté et signé ne se
-- réécrit pas. Mais « jamais » ferme aussi une porte qu'on ne voulait pas
-- fermer — la **suppression en cascade** d'une évaluation, que le
-- déclencheur refusait au même titre qu'une réécriture, et qui est le
-- chemin par lequel une entreprise entière s'efface.
--
-- La porte est donc exactement celle du journal d'audit (`HRP-026`,
-- `HRP-099`) et de l'historique professionnel (`HRP-043`) : une suppression
-- n'est permise que si la transaction a posé `hrp.note_purge`. Elle ne
-- s'ouvre pas par distraction — il faut l'écrire —, et la suite de tests
-- emprunte exactement ce chemin, parce qu'il n'y en a pas d'autre.
--
-- La **réécriture**, elle, reste refusée sans condition : c'est elle que
-- `CA-6` protège, et aucune purge n'a jamais besoin de modifier une ligne.
CREATE OR REPLACE FUNCTION hrp_note_evaluation_ajout_seul()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('hrp.note_purge', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION
        'evaluation_note est en ajout seul : une note ne se supprime pas';
    END IF;
    RETURN OLD;
  END IF;

  RAISE EXCEPTION
    'evaluation_note est en ajout seul : une note ne se réécrit pas';
END;
$$;

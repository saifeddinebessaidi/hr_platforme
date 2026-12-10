-- HRP-087 — Réouverture d'une évaluation arrêtée
-- (`RG-EVA-06`, `CA-EVA-04`, `TST-016`).

-- ---------------------------------------------------------------------------
-- Où mène la porte — CA-3
-- ---------------------------------------------------------------------------
--
-- `HRP-086` avait posé le verrou et laissé **une** porte ouverte : le
-- changement de statut. Elle était alors sans destination — « seule une
-- réouverture peut la changer » disait le message, sans que personne ait
-- encore décidé vers quoi. N'importe quel statut passait donc, y compris
-- `FINALIZED → DRAFT`, qui aurait renvoyé une évaluation arrêtée à la saisie
-- en sautant la soumission, ou `NOT_COMPLETED → FINALIZED`, qui aurait
-- finalisé une évaluation que personne n'a rendue.
--
-- `HRP-087` décide, et la base le dit : la destination est celle du **pas en
-- arrière** (`REOUVERTURES`, fonction pure partagée par l'écran, le service
-- et ce déclencheur). La règle est donc posée deux fois, comme l'immuabilité
-- d'une grille en service (`HRP-075`, `HRP-080`) et la séparation du
-- demandeur et du valideur (`HRP-063`) : au service, qui refuse en 409 et dit
-- pourquoi, et **ici**, parce que l'écran n'est pas le seul chemin d'écriture
-- et que « sans exception de rôle » ne veut rien dire si la seule garde est
-- une couche applicative.
--
-- Ce que la base ne peut pas tenir : le **motif**. Il ne vit sur aucune
-- colonne de `evaluation` — c'est le journal d'audit qui le porte, et il
-- l'est dans la **transaction** de la réouverture (`HRP-026`), si bien
-- qu'une réouverture sans trace n'existe pas. Lui donner une colonne ici
-- aurait créé une seconde vérité à côté du journal, qui est l'endroit où une
-- contestation vient la lire.
CREATE OR REPLACE FUNCTION hrp_evaluation_arretee_verrouillee()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('FINALIZED', 'NOT_COMPLETED') THEN
    IF NEW.status = OLD.status THEN
      RAISE EXCEPTION
        'evaluation % is locked (%): only a reopening may change it',
        OLD.id, OLD.status
        USING ERRCODE = 'restrict_violation';
    END IF;

    IF NOT (
      (OLD.status = 'FINALIZED' AND NEW.status = 'SUBMITTED')
      OR (OLD.status = 'NOT_COMPLETED' AND NEW.status = 'TODO')
    ) THEN
      RAISE EXCEPTION
        'evaluation % may only be reopened one step back, not from % to %',
        OLD.id, OLD.status, NEW.status
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

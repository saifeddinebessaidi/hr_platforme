-- HRP-064 — Annulation d'une demande et restitution du solde (`EXI-ESP-06`).
--
-- Rien à ajouter au schéma : l'annulation est un statut qui existe déjà, et
-- la restitution est un mouvement de solde, pas une colonne. Ce que ce ticket
-- change est une **règle**, et elle est en base parce que l'écran n'est pas
-- le seul chemin d'écriture.
--
-- `HRP-063` avait posé « nul ne décide de sa propre demande » sans distinguer
-- les gestes, le seul alors ouvert au demandeur étant de n'en faire aucun.
-- `EXI-ESP-06` en ouvre un : **retirer sa demande**. Ce n'est pas décider de
-- son propre sort — personne ne s'accorde rien, l'absence disparaît et les
-- jours reviennent — et le confondre avec une auto-validation aurait fermé
-- un droit explicite de l'employé.
--
-- En échange, la même fonction porte l'obligation que `CA-6` demande : annuler
-- la demande **d'un autre** se justifie, toujours. Elle tient ici plutôt que
-- dans un `CHECK` de table parce qu'elle compare le décideur au demandeur,
-- donc traverse une jointure — ce qu'un `CHECK` ne sait pas faire.

CREATE OR REPLACE FUNCTION hrp_leave_request_pas_soi_meme()
RETURNS TRIGGER AS $$
DECLARE
  compte_demandeur UUID;
  annulation_par_un_tiers BOOLEAN;
BEGIN
  SELECT e."user_id" INTO compte_demandeur
    FROM "employee" e
   WHERE e."id" = NEW."employee_id";

  IF compte_demandeur IS NULL THEN
    RETURN NEW;
  END IF;

  -- Désigner le demandeur comme valideur reste interdit sans exception : la
  -- cascade de `HRP-063` le filtre à chaque échelon, et une demande qui
  -- s'attendrait elle-même n'irait nulle part.
  IF NEW."approver_user_id" = compte_demandeur THEN
    RAISE EXCEPTION 'un employé ne peut pas être le valideur de sa propre demande'
      USING ERRCODE = '23514';
  END IF;

  -- Valider ou refuser sa propre demande, jamais (`RG-CON-04`, `TST-012`) ;
  -- la retirer, oui (`EXI-ESP-06`). Le statut d'arrivée suffit à les
  -- distinguer, et il est le seul fait qui ne dépende d'aucune couche.
  IF NEW."decided_by_user_id" = compte_demandeur AND NEW."status" <> 'CANCELLED' THEN
    RAISE EXCEPTION 'un employé ne peut pas décider de sa propre demande'
      USING ERRCODE = '23514';
  END IF;

  -- `HRP-064`, `CA-6` — l'annulation par un tiers porte son motif, comme le
  -- refus (`HRP-062`). Celle du demandeur n'a rien à justifier : il ne retire
  -- rien à personne.
  --
  -- `IS NOT NULL` et non `IS DISTINCT FROM` : une ligne annulée sans décideur
  -- n'a été annulée par personne — `leave_request_decideur_check` l'autorise,
  -- et exiger d'elle un motif reviendrait à demander à quelqu'un de justifier
  -- un geste qu'il n'a pas fait.
  annulation_par_un_tiers :=
    NEW."status" = 'CANCELLED'
    AND NEW."decided_by_user_id" IS NOT NULL
    AND NEW."decided_by_user_id" <> compte_demandeur;

  IF annulation_par_un_tiers
     AND length(btrim(COALESCE(NEW."decision_reason", ''))) < 10 THEN
    RAISE EXCEPTION 'une annulation décidée par un tiers exige un motif'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

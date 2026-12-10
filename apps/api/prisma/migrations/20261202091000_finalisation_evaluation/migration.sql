-- HRP-086 — Finalisation et verrouillage d'une évaluation
-- (`RG-EVA-06`, `RG-EVA-08`, `EXI-PER-06`, `CA-EVA-04`).

-- ---------------------------------------------------------------------------
-- La politique de campagne — CA-4, CA-5
-- ---------------------------------------------------------------------------
--
-- Deux drapeaux et non un : « la clôture finalise » et « l'évalué voit » sont
-- deux décisions distinctes — une entreprise peut arrêter les évaluations
-- sans les partager, le temps d'une campagne d'essai.
--
-- Vrais par défaut, y compris sur les campagnes déjà créées : une campagne
-- close dont les évaluations restent soumises attend un geste que personne
-- ne s'attribue.
ALTER TABLE "evaluation_campaign"
  ADD COLUMN "auto_finalize_on_close" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "results_visible_to_employee" BOOLEAN NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- Le verrou — RG-EVA-06, CA-2
-- ---------------------------------------------------------------------------
--
-- La règle est posée **deux fois**, comme l'immuabilité d'une grille en
-- service (`HRP-075`, `HRP-080`) et la séparation du demandeur et du valideur
-- (`HRP-063`) : au service, pour que le refus s'explique en 409, et **ici**
-- parce que l'écran n'est pas le seul chemin d'écriture. Le ticket dit
-- « sans exception de rôle » — une exception de rôle est précisément ce
-- qu'une couche applicative finit par se ménager.
--
-- Ce que le déclencheur laisse passer : **le seul changement de statut**.
-- C'est par là que passe la réouverture des RH (`HRP-087`), qui est la seule
-- porte que `RG-EVA-06` laisse ouverte. Tout le reste — notes, synthèses,
-- score, horodatages — est figé tant que le statut ne change pas.
CREATE OR REPLACE FUNCTION hrp_evaluation_arretee_verrouillee()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('FINALIZED', 'NOT_COMPLETED') AND NEW.status = OLD.status THEN
    RAISE EXCEPTION
      'evaluation % is locked (%): only a reopening may change it',
      OLD.id, OLD.status
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER evaluation_arretee_verrouillee
  BEFORE UPDATE ON "evaluation"
  FOR EACH ROW
  EXECUTE FUNCTION hrp_evaluation_arretee_verrouillee();

-- Les notes vivent dans leur propre table : sans ce second déclencheur, le
-- verrou posé sur l'évaluation n'aurait fermé que l'en-tête, et `CA-2` parle
-- d'abord de « modifier une note ou un commentaire ».
--
-- `DELETE` y est refusé comme `UPDATE` : effacer une note change le score
-- tout autant que la changer.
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

  IF statut IN ('FINALIZED', 'NOT_COMPLETED') THEN
    RAISE EXCEPTION
      'evaluation % is locked (%): its answers may not be written',
      cible, statut
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER reponse_evaluation_verrouillee
  BEFORE INSERT OR UPDATE OR DELETE ON "evaluation_answer"
  FOR EACH ROW
  EXECUTE FUNCTION hrp_reponse_evaluation_verrouillee();

-- ---------------------------------------------------------------------------
-- Cohérence des horodatages — CA-1
-- ---------------------------------------------------------------------------
--
-- Une évaluation finalisée porte sa date de finalisation, et elle seule :
-- une ligne `FINALIZED` sans `finalized_at` rendrait « quand a-t-elle été
-- arrêtée ? » sans réponse, et une date posée sur une évaluation non
-- réalisée affirmerait un geste qui n'a pas eu lieu (`HRP-039`).
--
-- Conséquence pour `HRP-087` : rouvrir efface `finalized_at`. La colonne dit
-- « finalisée depuis », pas « l'a été un jour » — ce dernier fait vit au
-- journal d'audit, qui est fait pour ça.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_finalisee_datee_check"
  CHECK (("status" = 'FINALIZED') = ("finalized_at" IS NOT NULL));

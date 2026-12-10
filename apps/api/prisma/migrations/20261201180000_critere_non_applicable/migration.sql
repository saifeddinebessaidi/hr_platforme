-- Critère « non applicable » et redistribution des poids (HRP-084,
-- `RG-EVA-04`).
--
-- Le cas réel : « encadrement d'équipe » n'a pas de sens pour un
-- contributeur individuel. Le noter 1 le pénaliserait, le noter 5 fausserait
-- son score — il faut pouvoir le sortir du calcul.

-- ---------------------------------------------------------------------------
-- Le garde-fou est sur le modèle, pas sur l'évaluation
-- ---------------------------------------------------------------------------
--
-- **Faux par défaut** : « qualité du travail » a un sens pour tout le monde,
-- et ouvrir l'exclusion partout reviendrait à laisser chaque manager composer
-- sa propre grille — deux évaluations ne se compareraient plus. C'est une
-- décision de politique RH, prise une fois sur la grille, et non une
-- appréciation prise au cas par cas sur l'évaluation.
ALTER TABLE "evaluation_criterion"
  ADD COLUMN "exclusion_allowed" boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- L'exclusion, sur la réponse
-- ---------------------------------------------------------------------------

ALTER TABLE "evaluation_answer" ADD COLUMN "not_applicable" boolean NOT NULL DEFAULT false;
ALTER TABLE "evaluation_answer" ADD COLUMN "justification" varchar(2000);

-- `CA-2` — écarter un critère **se justifie**, et la base le vérifie : c'est
-- cette phrase qu'on relit à l'entretien, et l'écran n'est pas le seul chemin
-- d'écriture (`HRP-035`, `HRP-062`, même raisonnement). Dix caractères au
-- moins : « n/a » n'explique rien.
ALTER TABLE "evaluation_answer"
  ADD CONSTRAINT "evaluation_answer_justification_check"
  CHECK (NOT "not_applicable" OR length(btrim(coalesce("justification", ''))) >= 10);

-- Un critère écarté **n'a pas de note**. L'autoriser laisserait une note sans
-- effet sur le score, qu'un lecteur prendrait pour une appréciation.
ALTER TABLE "evaluation_answer"
  ADD CONSTRAINT "evaluation_answer_exclusion_sans_note"
  CHECK (NOT "not_applicable" OR "rating_half_points" IS NULL);

-- ---------------------------------------------------------------------------
-- Un critère ne s'écarte que si la grille le permet — CA-3
-- ---------------------------------------------------------------------------
--
-- Posé en base et non seulement au service : une liste de critères excluables
-- qui ne tiendrait que dans une couche applicative n'est pas un garde-fou
-- (`HRP-035`, `HRP-063`, même argument).
CREATE OR REPLACE FUNCTION "hrp_exclusion_autorisee"() RETURNS trigger AS $$
DECLARE
  autorisee boolean;
BEGIN
  IF NOT NEW."not_applicable" THEN
    RETURN NEW;
  END IF;

  SELECT "exclusion_allowed" INTO autorisee
    FROM "evaluation_criterion" WHERE "id" = NEW."criterion_id";

  IF NOT coalesce(autorisee, false) THEN
    RAISE EXCEPTION
      'evaluation-exclusion-non-autorisee : la grille n''autorise pas d''écarter ce critère'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_answer_exclusion_autorisee"
  BEFORE INSERT OR UPDATE OF "not_applicable", "criterion_id" ON "evaluation_answer"
  FOR EACH ROW EXECUTE FUNCTION "hrp_exclusion_autorisee"();

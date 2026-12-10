-- Moteur de score pondéré et traçabilité du calcul (HRP-083, `RG-EVA-04`,
-- `EXI-PER-04`, `CA-EVA-02`, `TST-014`).
--
-- Le récit du ticket tient en une phrase : « justifier une note lors d'une
-- contestation, **même deux ans après** ». Ce fichier n'ajoute donc pas un
-- champ `score` — il existait déjà — mais ce qui permet de le **relire** :
-- les notes critère par critère, et le détail figé du calcul qui en a été
-- tiré.

-- ---------------------------------------------------------------------------
-- Les notes
-- ---------------------------------------------------------------------------
--
-- **Une ligne par critère, et non un JSON de notes sur l'évaluation.** Une
-- contestation porte presque toujours sur *un* critère ; il faut pouvoir
-- dire quand cette note-là a été posée, sans relire un document.
--
-- La note vit en **demi-points entiers**, comme partout (`HRP-075`) : une
-- échelle de 1 à 5 va de `2` à `10`. C'est le moteur de score qui la traduit
-- en centièmes de point, unité du résultat.

CREATE TABLE "evaluation_answer" (
  "id"                 uuid PRIMARY KEY,
  "tenant_id"          uuid NOT NULL REFERENCES "tenant"("id") ON DELETE RESTRICT,
  "evaluation_id"      uuid NOT NULL REFERENCES "evaluation"("id") ON DELETE CASCADE,
  -- `RESTRICT` : un critère noté ne s'efface pas sous l'évaluation qui le
  -- cite. La grille d'une campagne lancée est de toute façon verrouillée
  -- (`HRP-080`) — la contrainte le dit une seconde fois, en base, parce que
  -- l'écran n'est pas le seul chemin d'écriture.
  "criterion_id"       uuid NOT NULL REFERENCES "evaluation_criterion"("id") ON DELETE RESTRICT,
  "rating_half_points" integer,
  "created_at"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         timestamp(3) NOT NULL
);

-- Un critère n'est noté qu'une fois dans une évaluation.
CREATE UNIQUE INDEX "evaluation_answer_critere_unique"
  ON "evaluation_answer" ("tenant_id", "evaluation_id", "criterion_id");

CREATE INDEX "evaluation_answer_evaluation_idx"
  ON "evaluation_answer" ("tenant_id", "evaluation_id");

-- Une note négative n'existe sur aucune échelle. L'appartenance à l'échelle
-- configurée, elle, dépend du modèle et se vérifie au service (`RG-EVA-05`).
ALTER TABLE "evaluation_answer"
  ADD CONSTRAINT "evaluation_answer_note_check"
  CHECK ("rating_half_points" IS NULL OR "rating_half_points" >= 0);

-- ---------------------------------------------------------------------------
-- La traçabilité du calcul
-- ---------------------------------------------------------------------------
--
-- Le détail **recopie** libellés et pondérations plutôt que de les désigner :
-- c'est ce document qu'on relit des années plus tard, et il doit
-- s'interpréter sans jointure — même raison que l'historique professionnel
-- qui stocke des libellés (`HRP-043`) et que la grille répétée sur
-- l'évaluation (`HRP-078`).
--
-- La **version du modèle** n'a rien à ajouter ici : `evaluation.template_id`
-- la porte depuis `HRP-078`, et une grille en service ne se modifie plus
-- (`HRP-080`). C'est ce qui rend `CA-3` mécanique plutôt que vigilant.

ALTER TABLE "evaluation" ADD COLUMN "score_detail" jsonb;
ALTER TABLE "evaluation" ADD COLUMN "score_computed_at" timestamp(3);

-- Un détail sans date de calcul, ou l'inverse, serait un document dont on ne
-- sait pas s'il décrit le score affiché.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_detail_calcul_check"
  CHECK (("score_detail" IS NULL) = ("score_computed_at" IS NULL));

-- ---------------------------------------------------------------------------
-- Une note porte sur un critère de la grille de son évaluation
-- ---------------------------------------------------------------------------
--
-- Sans cela, une note posée sur le critère d'une autre grille entrerait dans
-- la somme avec sa pondération à elle : le score serait faux sans qu'aucune
-- ligne ait l'air fautive. La clé étrangère ne dit ni le `tenant_id` de la
-- ligne visée, ni son modèle — le même trou que `HRP-036` avait bouché pour
-- le lien manager, rebouché ici.
CREATE OR REPLACE FUNCTION "hrp_reponse_meme_grille"() RETURNS trigger AS $$
DECLARE
  tenant_evaluation uuid;
  modele_evaluation uuid;
  tenant_critere uuid;
  modele_critere uuid;
BEGIN
  SELECT "tenant_id", "template_id" INTO tenant_evaluation, modele_evaluation
    FROM "evaluation" WHERE "id" = NEW."evaluation_id";
  SELECT "tenant_id", "template_id" INTO tenant_critere, modele_critere
    FROM "evaluation_criterion" WHERE "id" = NEW."criterion_id";

  IF tenant_evaluation IS DISTINCT FROM NEW."tenant_id"
     OR tenant_critere IS DISTINCT FROM NEW."tenant_id"
  THEN
    RAISE EXCEPTION
      'evaluation-answer : évaluation et critère appartiennent à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  IF modele_critere IS DISTINCT FROM modele_evaluation THEN
    RAISE EXCEPTION
      'evaluation-answer : le critère n''appartient pas à la grille de cette évaluation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "evaluation_answer_meme_grille"
  BEFORE INSERT OR UPDATE OF "evaluation_id", "criterion_id" ON "evaluation_answer"
  FOR EACH ROW EXECUTE FUNCTION "hrp_reponse_meme_grille"();

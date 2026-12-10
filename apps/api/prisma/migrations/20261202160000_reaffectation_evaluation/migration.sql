-- HRP-088 — Réaffectation des évaluations en cas de changement de manager
-- (`RG-EVA-07`, `TST-018`).

-- ---------------------------------------------------------------------------
-- L'évaluation sans évaluateur — CA-5
-- ---------------------------------------------------------------------------
--
-- `evaluator_id` devient nullable. Ce n'est pas un relâchement : c'est la
-- seule façon de dire « cette évaluation n'a plus de porteur » sans mentir.
-- Les deux autres possibilités étaient pires — supprimer la ligne effacerait
-- un brouillon déjà écrit, et désigner d'office un responsable RH chargerait
-- quelqu'un sans qu'il l'ait su tout en dédouanant les autres (`HRP-063`,
-- même arbitrage sur une demande de congé sans valideur ; `HRP-060` laisse
-- `approver_user_id` nul pour la même raison).
--
-- Une campagne ne crée jamais une évaluation ainsi : `HRP-078` écarte
-- explicitement les employés sans manager, et en fait une anomalie
-- **bloquante** (`HRP-079`). Le cas naît donc uniquement d'un manager retiré
-- en cours de campagne.
ALTER TABLE "evaluation" ALTER COLUMN "evaluator_id" DROP NOT NULL;

-- La contrainte de `HRP-085` reste telle quelle : `NULL <> x` vaut `NULL`,
-- qu'un `CHECK` laisse passer. Une évaluation sans évaluateur n'est pas une
-- auto-évaluation, et il n'y a rien à refuser.
--
-- Le déclencheur d'entreprise de `HRP-078`, lui, doit être repris : il est
-- l'objet de la migration suivante.

-- ---------------------------------------------------------------------------
-- L'auteur du brouillon — CA-3
-- ---------------------------------------------------------------------------
--
-- `CA-3` demande que le brouillon repris soit attribué à son auteur. Le
-- déduire au moment de la réaffectation — « c'était l'évaluateur sortant » —
-- aurait menti dès la deuxième mutation : A rédige, l'évaluation passe à B
-- qui n'y touche pas, puis à C, et c'est B qu'on aurait nommé.
--
-- La saisie inscrit donc qui écrit, à **chaque** enregistrement. La
-- réaffectation n'a plus rien à décider, et la colonne reste vraie quel que
-- soit le nombre de mutations.
ALTER TABLE "evaluation" ADD COLUMN "last_editor_id" UUID;

ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_last_editor_id_fkey"
  FOREIGN KEY ("last_editor_id") REFERENCES "employee"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- L'évaluation annulée — CA-7
-- ---------------------------------------------------------------------------
--
-- Un statut de plus, et non `NOT_COMPLETED` : les deux décrivent une
-- évaluation qui n'aboutira pas, mais l'une dit « personne ne l'a faite » —
-- un reproche adressé au manager — et l'autre « elle n'avait plus d'objet ».
ALTER TYPE "EvaluationStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- ---------------------------------------------------------------------------
-- La note complémentaire — CA-2, CA-6
-- ---------------------------------------------------------------------------
CREATE TABLE "evaluation_note" (
  "id"            UUID         NOT NULL,
  "tenant_id"     UUID         NOT NULL,
  "evaluation_id" UUID         NOT NULL,
  "author_id"     UUID         NOT NULL,
  "content"       VARCHAR(4000) NOT NULL,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "evaluation_note_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "evaluation_note"
  ADD CONSTRAINT "evaluation_note_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "evaluation_note_evaluation_id_fkey"
  FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "evaluation_note_author_id_fkey"
  FOREIGN KEY ("author_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CA-6` — les plus anciennes d'abord : une note complémentaire est une
-- chronologie, pas un sac.
CREATE INDEX "evaluation_note_tenant_id_evaluation_id_created_at_idx"
  ON "evaluation_note"("tenant_id", "evaluation_id", "created_at");

-- `RG-EVA-02` posée une troisième fois (`HRP-085` l'a posée en fonction pure
-- et en `CHECK` sur l'évaluateur) : personne ne signe un avis sur sa propre
-- évaluation. Un déclencheur et non un `CHECK`, parce que la condition
-- regarde une **autre** ligne — l'évalué vit sur `evaluation`.
CREATE OR REPLACE FUNCTION hrp_note_evaluation_pas_auto()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  evalue uuid;
BEGIN
  SELECT e.employee_id INTO evalue FROM "evaluation" e WHERE e.id = NEW.evaluation_id;

  IF evalue = NEW.author_id THEN
    RAISE EXCEPTION
      'employee % may not comment on their own evaluation %',
      NEW.author_id, NEW.evaluation_id
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER note_evaluation_pas_auto
  BEFORE INSERT ON "evaluation_note"
  FOR EACH ROW
  EXECUTE FUNCTION hrp_note_evaluation_pas_auto();

-- **En ajout seul**, comme le journal d'audit (`HRP-026`) et l'historique
-- professionnel (`HRP-043`). Une note complémentaire est un avis daté et
-- signé, écrit par quelqu'un qui n'a pas rédigé l'évaluation et que les RH
-- liront pour finaliser ; pouvoir la réécrire après coup lui retirerait
-- toute valeur. Il n'existe donc aucun endpoint de modification, et la base
-- le dit une seconde fois — l'API n'est pas le seul chemin d'écriture.
CREATE OR REPLACE FUNCTION hrp_note_evaluation_ajout_seul()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'evaluation_note is append-only: % refused',
    TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER note_evaluation_ajout_seul
  BEFORE UPDATE OR DELETE ON "evaluation_note"
  FOR EACH ROW
  EXECUTE FUNCTION hrp_note_evaluation_ajout_seul();

-- ---------------------------------------------------------------------------
-- Le verrou, étendu à l'annulation — CA-4, CA-7
-- ---------------------------------------------------------------------------
--
-- `HRP-086` avait posé le verrou, `HRP-087` lui avait donné sa seule porte.
-- `CANCELLED` entre dans la liste des statuts arrêtés, **sans porte** : un
-- départ est un fait, pas une décision qu'on défait, et une réembauche est
-- un nouveau dossier (`HRP-036`), donc une nouvelle évaluation.
--
-- La liste est **déclarée et non une négation** (`HRP-080`) : c'est elle que
-- `STATUTS_VERROUILLES` répète côté TypeScript, statut par statut.
--
-- `CA-4` tient ici autant qu'au service : une évaluation finalisée ne bouge
-- pas quand le manager change, et la base refuserait l'écriture même si le
-- service l'avait tentée.
CREATE OR REPLACE FUNCTION hrp_evaluation_arretee_verrouillee()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('FINALIZED', 'NOT_COMPLETED', 'CANCELLED') THEN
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

-- Les réponses d'une évaluation annulée se ferment comme celles d'une
-- évaluation arrêtée : le brouillon reste lisible, il ne se modifie plus.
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
    RAISE EXCEPTION
      'evaluation % is locked (%): its answers may not be written',
      cible, statut
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

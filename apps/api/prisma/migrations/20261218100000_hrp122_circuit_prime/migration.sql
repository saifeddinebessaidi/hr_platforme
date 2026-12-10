-- HRP-122 — circuit RH → Finance → autorisation des primes (`EXI-PRI-04`).
--
-- **Le moteur est celui de `HRP-067`** : la prime porte la version de circuit
-- qu'elle a commencée et l'étape où elle attend, exactement comme une demande
-- de congé ou de poste. Ce qui est propre aux primes tient en trois choses :
--
--  • la **position voyage sur la prime**, pas sur la campagne — `CA-6` renvoie
--    une ligne seule, qui repart du début pendant que ses voisines sont déjà
--    en Finance ;
--  • l'**historique est une table en ajout seul** (`CA-7`, `HRP-106`, même
--    partage) — il se montre au manager, qui n'ouvre pas le journal d'audit ;
--  • une **prime sortie de la main du manager ne change plus de contenu**
--    (`CA-8`) — `HRP-120` le disait au service, la base le dit maintenant.

-- ---------------------------------------------------------------------------
-- La prime porte son circuit
-- ---------------------------------------------------------------------------

CREATE TYPE "bonus_circuit_action" AS ENUM (
  'SOUMISE',
  'ACCORDEE',
  'RENVOYEE_LOT',
  'RENVOYEE_LIGNE'
);

ALTER TABLE "bonus_recommendation"
    ADD COLUMN "workflow_id" UUID,
    ADD COLUMN "current_step_position" SMALLINT,
    ADD COLUMN "authorized_at" TIMESTAMP(3);

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_workflow_id_fkey"
    FOREIGN KEY ("workflow_id") REFERENCES "workflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Le lot se lit « campagne × département × étape » : c'est l'index qui le sert.
CREATE INDEX "bonus_recommendation_lot_idx"
    ON "bonus_recommendation" ("tenant_id", "campaign_id", "department_id", "current_step_position");

-- Les primes déjà recommandées par `HRP-121` attendent la première étape :
-- c'est l'état que le circuit leur aurait donné, et sans cette reprise la
-- contrainte qui suit refuserait la migration.
UPDATE "bonus_recommendation"
   SET "current_step_position" = 1
 WHERE "status" IN ('RECOMMANDEE', 'VALIDEE_RH');

-- Une étape **si et seulement si** la prime est en circuit : une position
-- restée sur une prime autorisée la ferait compter dans un lot qui n'attend
-- plus rien, et une prime en circuit sans position n'apparaîtrait dans aucun.
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_etape_en_circuit"
    CHECK (("status" IN ('RECOMMANDEE', 'VALIDEE_RH')) = ("current_step_position" IS NOT NULL));

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_etape_positive"
    CHECK ("current_step_position" IS NULL OR "current_step_position" >= 1);

-- `CA-3` — l'autorisation est datée, et seulement elle.
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_autorisation_datee"
    CHECK (("status" IN ('AUTORISEE', 'VERSEE')) = ("authorized_at" IS NOT NULL));

-- ---------------------------------------------------------------------------
-- `CA-8` et la machine à états, posées **en base**
-- ---------------------------------------------------------------------------
--
-- Deux règles, et l'écran n'est pas le seul chemin d'écriture (`HRP-035`,
-- `HRP-106`) :
--
--  • **hors brouillon, le contenu est figé** — montant, suggestion,
--    justification, détail, politique, dossier, département, auteur. La liste
--    est **nommée** (`HRP-080`, `HRP-109`) : une colonne ajoutée hors d'elle
--    deviendrait modifiable d'office. `evaluation_id` n'y figure pas — il
--    passe à `NULL` par la clé étrangère quand une campagne s'efface, et le
--    score est de toute façon recopié dans le détail (`HRP-083`) ;
--  • **les statuts ne bougent que par les pas déclarés** — une table et non
--    « tout sauf », qui aurait ouvert d'office tout statut ajouté demain.
--    `AUTORISEE` ne mène qu'à `VERSEE`, la confirmation manuelle d'un
--    versement fait ailleurs (`EXI-PRI-05`) ; `APPROUVEE` reste au
--    vocabulaire et ne se franchit pas.
CREATE OR REPLACE FUNCTION hrp_recommandation_prime_circuit() RETURNS trigger AS $$
DECLARE
  tenant_circuit uuid;
  domaine_circuit text;
BEGIN
  IF OLD."status" <> 'BROUILLON'
     AND ROW(NEW."campaign_id", NEW."employee_id", NEW."policy_id", NEW."department_id",
             NEW."recommender_user_id", NEW."suggested_amount_cents", NEW."amount_cents",
             NEW."justification", NEW."calculation_detail")
         IS DISTINCT FROM
         ROW(OLD."campaign_id", OLD."employee_id", OLD."policy_id", OLD."department_id",
             OLD."recommender_user_id", OLD."suggested_amount_cents", OLD."amount_cents",
             OLD."justification", OLD."calculation_detail")
  THEN
    RAISE EXCEPTION 'HRP-122 (CA-8) : une prime sortie du brouillon ne se modifie plus (statut %)', OLD."status"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'BROUILLON'   AND NEW."status" = 'RECOMMANDEE')
    OR (OLD."status" = 'RECOMMANDEE' AND NEW."status" IN ('VALIDEE_RH', 'AUTORISEE', 'BROUILLON'))
    OR (OLD."status" = 'VALIDEE_RH'  AND NEW."status" IN ('RECOMMANDEE', 'AUTORISEE', 'BROUILLON'))
    OR (OLD."status" = 'AUTORISEE'   AND NEW."status" = 'VERSEE')
  ) THEN
    RAISE EXCEPTION 'HRP-122 : transition de prime % -> % refusée', OLD."status", NEW."status"
      USING ERRCODE = 'check_violation';
  END IF;

  -- La clé étrangère ne dit rien du `tenant_id` du circuit visé (`HRP-036`),
  -- ni de son domaine : une prime qui suivrait un circuit de congés serait
  -- validée par ceux qui approuvent les absences.
  IF NEW."workflow_id" IS NOT NULL
     AND NEW."workflow_id" IS DISTINCT FROM OLD."workflow_id" THEN
    SELECT "tenant_id", "domain"::text INTO tenant_circuit, domaine_circuit
      FROM "workflow" WHERE "id" = NEW."workflow_id";
    IF tenant_circuit IS DISTINCT FROM NEW."tenant_id" OR domaine_circuit IS DISTINCT FROM 'PRIMES' THEN
      RAISE EXCEPTION 'HRP-122 : le circuit cité n''est pas un circuit de primes de cette entreprise'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER recommandation_prime_circuit
  BEFORE UPDATE ON "bonus_recommendation"
  FOR EACH ROW EXECUTE FUNCTION hrp_recommandation_prime_circuit();

-- Une prime **naît** en brouillon, hors circuit : c'est la soumission qui l'y
-- fait entrer, et elle seule écrit la première ligne d'historique.
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_hors_circuit_sans_version"
    CHECK ("status" IN ('RECOMMANDEE', 'VALIDEE_RH', 'AUTORISEE', 'VERSEE', 'APPROUVEE') OR "workflow_id" IS NULL);

-- ---------------------------------------------------------------------------
-- `CA-7` — l'historique du circuit
-- ---------------------------------------------------------------------------

CREATE TABLE "circuit_prime" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "recommendation_id" UUID NOT NULL,
    "action" "bonus_circuit_action" NOT NULL,
    "position" SMALLINT,
    "from_status" "bonus_recommendation_status" NOT NULL,
    "to_status" "bonus_recommendation_status" NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "reason" VARCHAR(1000),
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "circuit_prime_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_recommendation_id_fkey"
    FOREIGN KEY ("recommendation_id") REFERENCES "bonus_recommendation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "circuit_prime_tenant_id_recommendation_id_created_at_idx"
    ON "circuit_prime" ("tenant_id", "recommendation_id", "created_at");

-- `CA-4` — un renvoi sans motif est la première source de litige (`HRP-062`,
-- `HRP-106`, même longueur que les refus de poste).
ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_renvoi_motive"
    CHECK (
      "action" NOT IN ('RENVOYEE_LOT', 'RENVOYEE_LIGNE')
      OR ("reason" IS NOT NULL AND length(btrim("reason")) >= 10)
    );

ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_position_positive"
    CHECK ("position" IS NULL OR "position" >= 1);

ALTER TABLE "circuit_prime"
    ADD CONSTRAINT "circuit_prime_montant_positif"
    CHECK ("amount_cents" >= 0);

-- `RG-PRI-03` — **nul ne valide ni n'approuve sa propre prime**, et la ligne
-- d'historique est l'endroit où un geste a un acteur. Posé en base parce
-- qu'une séparation des tâches qui ne tient que dans une couche applicative
-- n'en est pas une (`HRP-063`, `HRP-106`, `HRP-120`). La seconde moitié de la
-- règle — un même compte ne cumule pas deux étapes — est `HRP-123`.
CREATE OR REPLACE FUNCTION hrp_circuit_prime_separation() RETURNS trigger AS $$
DECLARE
  entreprise uuid;
  titulaire uuid;
BEGIN
  SELECT r."tenant_id", e."user_id"
    INTO entreprise, titulaire
    FROM "bonus_recommendation" r
    JOIN "employee" e ON e."id" = r."employee_id"
   WHERE r."id" = NEW."recommendation_id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HRP-122 : geste de circuit sur une prime inconnue'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF entreprise IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'HRP-122 : geste de circuit rattaché à une autre entreprise que sa prime'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."actor_user_id" IS NOT NULL AND titulaire IS NOT NULL
     AND NEW."actor_user_id" = titulaire THEN
    RAISE EXCEPTION 'HRP-122 (RG-PRI-03) : nul ne traite sa propre prime'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER circuit_prime_separation
  BEFORE INSERT ON "circuit_prime"
  FOR EACH ROW EXECUTE FUNCTION hrp_circuit_prime_separation();

-- En **ajout seul** (`HRP-026`, `HRP-043`, `HRP-106`) : une décision réécrite
-- après coup ne vaudrait rien. La suppression ne passe que par la
-- disparition de la prime qui la porte — la cascade arrive quand la ligne
-- parente n'existe déjà plus.
CREATE OR REPLACE FUNCTION hrp_circuit_prime_ajout_seul() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'HRP-122 : un geste de circuit ne se modifie pas'
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM 1 FROM "bonus_recommendation" r WHERE r."id" = OLD."recommendation_id";
  IF FOUND THEN
    RAISE EXCEPTION 'HRP-122 : un geste de circuit ne se supprime pas'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER circuit_prime_ajout_seul
  BEFORE UPDATE OR DELETE ON "circuit_prime"
  FOR EACH ROW EXECUTE FUNCTION hrp_circuit_prime_ajout_seul();

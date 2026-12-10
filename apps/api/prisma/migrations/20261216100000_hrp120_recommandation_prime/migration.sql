-- HRP-120 — la recommandation de prime (`RG-PRI-01`, `EXI-PRI-03`).
--
-- **Le résultat est une recommandation, jamais un paiement** : aucune
-- colonne d'ici ne dit « paiement », « versement » ni « payroll ». Le statut
-- `VERSEE` est une **confirmation manuelle** d'un versement qui a eu lieu
-- ailleurs (`EXI-PRI-05`) — la plateforme en prend acte, elle ne le déclenche
-- pas.
--
-- **Le détail est figé avec le chiffre** (`HRP-083`, même engagement) :
-- `calculation_detail` recopie le nom et la version de la politique, le taux
-- et la tranche appliquée, si bien qu'une contestation de 2029 se relit sans
-- jointure sur un barème qui aura été versionné trois fois.
--
-- **Le département est figé** (`HRP-119` l'avait déclaré avant que la table
-- existe) : une campagne de primes court sur plusieurs semaines, et une
-- mobilité en cours de route ferait changer d'enveloppe une prime déjà
-- approuvée — c'est-à-dire un budget qui se dépasse tout seul.

CREATE TYPE "bonus_recommendation_status" AS ENUM (
  'BROUILLON',
  'RECOMMANDEE',
  'VALIDEE_RH',
  'APPROUVEE',
  'AUTORISEE',
  'REJETEE',
  'ANNULEE',
  'VERSEE'
);

CREATE TABLE "bonus_recommendation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    -- `CA-5` — nul quand aucune évaluation finalisée n'existe : la prime se
    -- saisit alors à la main, avec justification.
    "evaluation_id" UUID,
    -- La **version** de politique appliquée. Nulle quand aucune ne couvrait
    -- le dossier : le motif voyage dans le détail de la réponse, pas ici.
    "policy_id" UUID,
    "department_id" UUID NOT NULL,
    "recommender_user_id" UUID NOT NULL,
    -- Ce que la politique a calculé. Nul sous `CA-5`.
    "suggested_amount_cents" INTEGER,
    -- Ce que le manager retient. Nul tant qu'il n'a rien arrêté.
    "amount_cents" INTEGER,
    "justification" VARCHAR(2000),
    "status" "bonus_recommendation_status" NOT NULL DEFAULT 'BROUILLON',
    "calculation_detail" JSONB,
    "recommended_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bonus_recommendation_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_campaign_id_fkey"
    FOREIGN KEY ("campaign_id") REFERENCES "evaluation_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_evaluation_id_fkey"
    FOREIGN KEY ("evaluation_id") REFERENCES "evaluation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_policy_id_fkey"
    FOREIGN KEY ("policy_id") REFERENCES "politique_prime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_recommender_user_id_fkey"
    FOREIGN KEY ("recommender_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- `CA-7` — l'idempotence vient de la base
-- ---------------------------------------------------------------------------
--
-- Une recommandation par dossier et par campagne (`HRP-046`, `HRP-078`,
-- `HRP-112`, même technique) : relancer le geste ne crée pas une seconde
-- ligne, et le déterminisme ne tient pas à ce que personne n'appuie deux fois.
CREATE UNIQUE INDEX "bonus_recommendation_tenant_campaign_employee_key"
    ON "bonus_recommendation" ("tenant_id", "campaign_id", "employee_id");

-- L'index que `HRP-119` a demandé en le livrant : le suivi budgétaire somme
-- par département et par statut, à chaque lecture et à chaque contrôle.
CREATE INDEX "bonus_recommendation_tenant_department_status_idx"
    ON "bonus_recommendation" ("tenant_id", "department_id", "status");

CREATE INDEX "bonus_recommendation_tenant_campaign_idx"
    ON "bonus_recommendation" ("tenant_id", "campaign_id");

-- `tenant_id` en tête, comme partout : un index qui ne commence pas par lui
-- ne sert pas les requêtes filtrées par entreprise (`HRP-011`), et
-- `schema-conformance.spec.ts` le refuse.
CREATE INDEX "bonus_recommendation_tenant_evaluation_idx"
    ON "bonus_recommendation" ("tenant_id", "evaluation_id");

-- ---------------------------------------------------------------------------
-- Les montants sont des entiers positifs (ADR 0001)
-- ---------------------------------------------------------------------------
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_montants_positifs"
    CHECK (
      ("suggested_amount_cents" IS NULL OR "suggested_amount_cents" >= 0)
      AND ("amount_cents" IS NULL OR "amount_cents" >= 0)
    );

-- ---------------------------------------------------------------------------
-- `CA-5` — tout écart avec la suggestion se justifie
-- ---------------------------------------------------------------------------
--
-- Et **l'absence de suggestion est le cas limite de l'écart** : une seule
-- règle, pas deux. La comparaison passe par `IS NOT DISTINCT FROM` et non par
-- `=` — une égalité portant un `NULL` rend `NULL`, et une contrainte `CHECK`
-- qui vaut `NULL` **passe** : la règle n'aurait jamais joué sur le cas
-- qu'elle existe pour tenir (`HRP-075`, leçon déjà payée sur la dérogation
-- d'immuabilité).
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_ecart_justifie"
    CHECK (
      "amount_cents" IS NULL
      OR "amount_cents" IS NOT DISTINCT FROM "suggested_amount_cents"
      OR length(btrim(COALESCE("justification", ''))) >= 20
    );

-- ---------------------------------------------------------------------------
-- On ne recommande pas un montant qui n'a pas été arrêté
-- ---------------------------------------------------------------------------
--
-- `BROUILLON` est le seul statut où le montant peut manquer : le manager
-- écrit encore. Dès que la recommandation sort de sa main, elle porte un
-- chiffre — sans quoi le budget sommerait des lignes vides (`HRP-119`).
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_montant_arrete"
    CHECK ("status" = 'BROUILLON' OR "amount_cents" IS NOT NULL);

-- Un calcul produit **ensemble** un montant suggéré et son détail : l'un sans
-- l'autre est un chiffre qu'on ne peut plus expliquer (`CA-3`).
ALTER TABLE "bonus_recommendation"
    ADD CONSTRAINT "bonus_recommendation_detail_avec_suggestion"
    CHECK (
      ("suggested_amount_cents" IS NULL) = ("calculation_detail" IS NULL)
      AND ("suggested_amount_cents" IS NULL) = ("policy_id" IS NULL)
    );

-- ---------------------------------------------------------------------------
-- `RG-PRI-03` et la cohérence de l'entreprise, posées **en base**
-- ---------------------------------------------------------------------------
--
-- Trois faits qu'une clé étrangère ne dit pas :
--
--  • **nul ne recommande sa propre prime.** C'est la moitié de `RG-PRI-03`
--    qui se décide ici ; l'autre moitié — « un même utilisateur ne cumule pas
--    deux étapes » — est le circuit de `HRP-122`. Une séparation des tâches
--    qui ne tient que dans une couche applicative n'en est pas une
--    (`HRP-063`, `HRP-106`, même argument) ;
--  • **l'évaluation citée est bien celle de l'évalué.** Sans cela, le score
--    d'un autre dossier entrerait dans le calcul et la prime serait fausse
--    sans qu'aucune ligne ait l'air fautive (`HRP-083`, déclencheur jumeau
--    sur les notes) ;
--  • **dossier, politique et département sont de la même entreprise.** La
--    clé étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`,
--    `HRP-078`, même trou rebouché).
CREATE OR REPLACE FUNCTION "hrp_recommandation_prime_coherente"() RETURNS trigger AS $$
DECLARE
  tenant_dossier uuid;
  compte_dossier uuid;
  tenant_politique uuid;
  tenant_departement uuid;
  dossier_evaluation uuid;
BEGIN
  SELECT "tenant_id", "user_id" INTO tenant_dossier, compte_dossier
    FROM "employee" WHERE "id" = NEW."employee_id";

  IF tenant_dossier IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'recommandation-prime : le dossier appartient à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  IF compte_dossier IS NOT NULL AND compte_dossier = NEW."recommender_user_id" THEN
    RAISE EXCEPTION
      'recommandation-prime : nul ne recommande sa propre prime (RG-PRI-03)'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."evaluation_id" IS NOT NULL THEN
    SELECT "employee_id" INTO dossier_evaluation
      FROM "evaluation" WHERE "id" = NEW."evaluation_id";
    IF dossier_evaluation IS DISTINCT FROM NEW."employee_id" THEN
      RAISE EXCEPTION
        'recommandation-prime : l''évaluation citée est celle d''un autre dossier'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."policy_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_politique
      FROM "politique_prime" WHERE "id" = NEW."policy_id";
    IF tenant_politique IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'recommandation-prime : la politique appartient à une autre entreprise'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT "tenant_id" INTO tenant_departement
    FROM "department" WHERE "id" = NEW."department_id";
  IF tenant_departement IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'recommandation-prime : le département appartient à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "recommandation_prime_coherente"
  BEFORE INSERT OR UPDATE ON "bonus_recommendation"
  FOR EACH ROW EXECUTE FUNCTION "hrp_recommandation_prime_coherente"();

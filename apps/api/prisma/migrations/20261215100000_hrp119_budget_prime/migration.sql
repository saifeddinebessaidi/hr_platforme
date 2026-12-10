-- HRP-119 — budget de primes par département (`EXI-PRI-02`, `RG-PRI-02`).
--
-- **Seul le montant alloué est une donnée.** Le recommandé et l'approuvé
-- sont des sommes relues depuis `bonus_recommendation` à chaque lecture,
-- jamais des compteurs tenus ici (`HRP-058`, même refus) : un compteur
-- dérive au premier incident et ne sait pas dire pourquoi il vaut ce qu'il
-- vaut. C'est aussi ce qui donne `CA-8` sans une ligne — une approbation
-- retirée cesse de compter d'elle-même.
--
-- **L'exception relève le plafond, elle ne réécrit pas le budget** : le
-- montant voté reste lisible, et l'écart entre les deux est exactement ce
-- qu'un contrôle vient relire.

CREATE TYPE "bonus_budget_consolidation" AS ENUM ('PROPRE', 'CONSOLIDE');
CREATE TYPE "bonus_budget_exception_status" AS ENUM ('DEMANDEE', 'ACCORDEE', 'REFUSEE');

CREATE TABLE "budget_prime" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "fiscal_year" SMALLINT NOT NULL,
    "allocated_cents" INTEGER NOT NULL,
    "consolidation" "bonus_budget_consolidation" NOT NULL DEFAULT 'PROPRE',
    "version" SMALLINT NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budget_prime_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "exception_budget" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "recommendation_id" UUID,
    "amount_cents" INTEGER NOT NULL,
    "justification" VARCHAR(2000) NOT NULL,
    "status" "bonus_budget_exception_status" NOT NULL DEFAULT 'DEMANDEE',
    "requested_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exception_budget_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "budget_prime"
    ADD CONSTRAINT "budget_prime_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "budget_prime"
    ADD CONSTRAINT "budget_prime_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "budget_prime"
    ADD CONSTRAINT "budget_prime_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_budget_id_fkey"
    FOREIGN KEY ("budget_id") REFERENCES "budget_prime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_requested_by_user_id_fkey"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_decided_by_user_id_fkey"
    FOREIGN KEY ("decided_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Un budget par département et par exercice : l'idempotence de l'allocation
-- vient de la base et non d'un contrôle applicatif (`HRP-046`, `HRP-078`).
CREATE UNIQUE INDEX "budget_prime_tenant_id_department_id_fiscal_year_key"
    ON "budget_prime"("tenant_id", "department_id", "fiscal_year");
CREATE INDEX "budget_prime_tenant_id_fiscal_year_idx"
    ON "budget_prime"("tenant_id", "fiscal_year");
CREATE INDEX "exception_budget_tenant_id_budget_id_status_idx"
    ON "exception_budget"("tenant_id", "budget_id", "status");

-- ---------------------------------------------------------------------------
-- Ce que le service dit déjà, redit en base : l'écran n'est pas le seul
-- chemin d'écriture (`HRP-035`, `HRP-084`, `HRP-106`, `HRP-109`, `HRP-117`).
-- ---------------------------------------------------------------------------

ALTER TABLE "budget_prime"
    ADD CONSTRAINT "budget_prime_montant_positif"
    CHECK ("allocated_cents" >= 0);

ALTER TABLE "budget_prime"
    ADD CONSTRAINT "budget_prime_exercice_plausible"
    CHECK ("fiscal_year" BETWEEN 2000 AND 2100);

-- `CA-4` — vingt caractères au moins. Le double d'un refus de congé
-- (`HRP-062`), comme la réouverture d'une évaluation (`HRP-087`) et la
-- publication anticipée d'un poste (`HRP-113`) : on défait ici une règle que
-- l'entreprise s'est donnée, et un montant est engagé au bout.
ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_justification_longueur"
    CHECK (length(btrim("justification")) >= 20);

-- Une exception qui ne relève rien n'est pas une exception.
ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_montant_positif"
    CHECK ("amount_cents" > 0);

-- `CA-4` — **nul n'accorde l'exception qu'il a demandée.** Une séparation
-- des rôles qui ne tient que dans une couche applicative n'en est pas une
-- (`HRP-063`, `HRP-106`, même engagement) : c'est précisément ce qu'une
-- contestation vient vérifier, des mois plus tard.
ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_separation_des_taches"
    CHECK ("decided_by_user_id" IS NULL OR "decided_by_user_id" <> "requested_by_user_id");

-- Une exception tranchée porte son auteur et sa date ; une exception en
-- attente n'en porte aucun. Les deux ensemble, jamais l'un sans l'autre.
ALTER TABLE "exception_budget"
    ADD CONSTRAINT "exception_budget_decision_complete"
    CHECK (
      ("status" = 'DEMANDEE' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL)
      OR ("status" <> 'DEMANDEE' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    );

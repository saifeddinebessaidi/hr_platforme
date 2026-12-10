-- HRP-117 — politique de primes (`EXI-PRI-01`, `RG-PRI-01`).
--
-- **Immuabilité conditionnelle à l'usage** (`HRP-075`, même forme) : une
-- politique que personne n'a utilisée se modifie librement, une politique
-- citée par une recommandation se fige et l'on en tire une version — une
-- recommandation de mars doit rester interprétable après une modification de
-- juin (`CA-4`).
--
-- L'usage se **compte, il ne se stocke pas**, et le comptage décrit
-- `recommandation_prime` **avant que la table existe** (`to_regclass`, comme
-- `SourcesCitantes` décrivait `employee` et `HRP-075` `evaluation_campaign`) :
-- `HRP-120` n'aura pas une ligne à changer ici.

CREATE TYPE "bonus_base" AS ENUM ('SALAIRE_ELIGIBLE', 'MONTANT_FIXE');
CREATE TYPE "bonus_cap_kind" AS ENUM ('MONTANT', 'POURCENTAGE_BASE');
CREATE TYPE "bonus_policy_status" AS ENUM ('BROUILLON', 'ACTIVE', 'ARCHIVEE');

CREATE TABLE "politique_prime" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lineage_id" UUID NOT NULL,
    "version" SMALLINT NOT NULL DEFAULT 1,
    "name" VARCHAR(120) NOT NULL,
    "status" "bonus_policy_status" NOT NULL DEFAULT 'BROUILLON',
    "eligible_department_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "eligible_grade_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "eligible_site_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "min_tenure_months" SMALLINT NOT NULL DEFAULT 0,
    "eligible_statuses" "employee_status"[] NOT NULL DEFAULT ARRAY[]::"employee_status"[],
    "base" "bonus_base" NOT NULL,
    "fixed_amount_cents" INTEGER,
    "target_rate_hundredths" SMALLINT NOT NULL,
    "cap_kind" "bonus_cap_kind" NOT NULL,
    "cap_value" INTEGER NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "politique_prime_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tranche_multiplicateur" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "score_min_hundredths" INTEGER NOT NULL,
    "score_max_hundredths" INTEGER NOT NULL,
    "multiplier_thousandths" INTEGER NOT NULL,

    CONSTRAINT "tranche_multiplicateur_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "politique_prime"
    ADD CONSTRAINT "politique_prime_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "politique_prime"
    ADD CONSTRAINT "politique_prime_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "tranche_multiplicateur"
    ADD CONSTRAINT "tranche_multiplicateur_policy_id_fkey"
    FOREIGN KEY ("policy_id") REFERENCES "politique_prime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "politique_prime_tenant_id_lineage_id_version_key"
    ON "politique_prime" ("tenant_id", "lineage_id", "version");
CREATE INDEX "politique_prime_tenant_id_lineage_id_version_idx"
    ON "politique_prime" ("tenant_id", "lineage_id", "version" DESC);
CREATE INDEX "politique_prime_tenant_id_status_idx"
    ON "politique_prime" ("tenant_id", "status");

CREATE UNIQUE INDEX "tranche_multiplicateur_policy_id_score_min_hundredths_key"
    ON "tranche_multiplicateur" ("policy_id", "score_min_hundredths");
CREATE INDEX "tranche_multiplicateur_tenant_id_policy_id_idx"
    ON "tranche_multiplicateur" ("tenant_id", "policy_id");

-- ---------------------------------------------------------------------------
-- Les bornes, posées **deux fois** : schéma Zod et base (`HRP-035`,
-- `HRP-076`, `HRP-106`, `HRP-110`, `HRP-113`) — l'écran n'est pas le seul
-- chemin d'écriture.
-- ---------------------------------------------------------------------------

ALTER TABLE "politique_prime"
    ADD CONSTRAINT "hrp_politique_prime_bornes" CHECK (
        "version" >= 1
        AND "min_tenure_months" BETWEEN 0 AND 600
        AND "target_rate_hundredths" BETWEEN 0 AND 10000
        AND "cap_value" >= 0
        AND ("fixed_amount_cents" IS NULL OR "fixed_amount_cents" >= 0)
    );

-- `CA-1` — la base et sa valeur ne voyagent pas l'une sans l'autre : un
-- forfait absent ferait une prime de zéro sans que la politique le dise, et
-- un forfait posé sous `SALAIRE_ELIGIBLE` serait un chiffre que rien ne lit,
-- celui qu'on viendrait corriger en vain.
ALTER TABLE "politique_prime"
    ADD CONSTRAINT "hrp_politique_prime_base" CHECK (
        ("base" = 'MONTANT_FIXE' AND "fixed_amount_cents" IS NOT NULL)
        OR ("base" = 'SALAIRE_ELIGIBLE' AND "fixed_amount_cents" IS NULL)
    );

-- `CA-6` — un plafond en pourcentage est un pourcentage : au-delà de 100 %
-- il ne plafonne plus rien, et un nombre qui ne borne rien sous un nom qui
-- promet une borne est pire que pas de plafond du tout.
ALTER TABLE "politique_prime"
    ADD CONSTRAINT "hrp_politique_prime_plafond" CHECK (
        "cap_kind" <> 'POURCENTAGE_BASE' OR "cap_value" BETWEEN 0 AND 10000
    );

-- `CA-2`, `CA-3` — une tranche renversée ou vide n'est ni un recouvrement ni
-- un trou : elle n'est pas une tranche. Le dire ici évite de la faire
-- remonter comme l'un des deux, ce qui enverrait corriger la mauvaise borne.
ALTER TABLE "tranche_multiplicateur"
    ADD CONSTRAINT "hrp_tranche_bornes" CHECK (
        "score_min_hundredths" >= 0
        AND "score_max_hundredths" <= 10000
        AND "score_min_hundredths" < "score_max_hundredths"
        AND "multiplier_thousandths" BETWEEN 0 AND 5000
    );

-- ---------------------------------------------------------------------------
-- `CA-4` — une politique utilisée ne se modifie plus.
--
-- La règle est posée **deux fois**, service en 409 et déclencheur ici, parce
-- que l'écran n'est pas le seul chemin d'écriture et qu'une politique
-- réécrite sous des recommandations déjà émises rendrait inexplicable le
-- chiffre qu'une contestation vient relire (`HRP-075`, même arbitrage).
--
-- **L'archivage reste permis** sur une politique en service : retirer une
-- politique du catalogue ne réécrit rien de ce qu'elle a produit. La
-- dérogation compare par `IS NOT DISTINCT FROM` — une comparaison de lignes
-- contenant un `NULL` rend `NULL`, et la dérogation n'aurait jamais joué
-- (`HRP-075`, leçon déjà payée).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_politique_prime_utilisee(politique UUID)
RETURNS BIGINT AS $$
DECLARE
  total BIGINT;
BEGIN
  -- La table des recommandations n'existe pas encore (`HRP-120`). La décrire
  -- avant qu'elle existe évite d'avoir à revenir ici le jour où elle naît.
  IF to_regclass('public.recommandation_prime') IS NULL THEN
    RETURN 0;
  END IF;

  EXECUTE 'SELECT count(*) FROM public.recommandation_prime WHERE policy_id = $1'
    INTO total USING politique;
  RETURN total;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION hrp_politique_prime_figee()
RETURNS TRIGGER AS $$
BEGIN
  IF hrp_politique_prime_utilisee(OLD."id") = 0 THEN
    RETURN NEW;
  END IF;

  -- Seul le statut bouge : c'est la porte de l'archivage, et elle seule.
  -- Les colonnes sont **énumérées nommément** (`HRP-080`, `HRP-109`) : une
  -- colonne ajoutée demain ne doit pas devenir modifiable d'office sous une
  -- politique déjà utilisée.
  IF ROW(NEW."name", NEW."lineage_id", NEW."version",
         NEW."eligible_department_ids", NEW."eligible_grade_ids",
         NEW."eligible_site_ids", NEW."min_tenure_months",
         NEW."eligible_statuses", NEW."base", NEW."fixed_amount_cents",
         NEW."target_rate_hundredths", NEW."cap_kind", NEW."cap_value")
     IS NOT DISTINCT FROM
     ROW(OLD."name", OLD."lineage_id", OLD."version",
         OLD."eligible_department_ids", OLD."eligible_grade_ids",
         OLD."eligible_site_ids", OLD."min_tenure_months",
         OLD."eligible_statuses", OLD."base", OLD."fixed_amount_cents",
         OLD."target_rate_hundredths", OLD."cap_kind", OLD."cap_value")
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'HRP-117 (CA-4) : une politique de primes déjà utilisée ne se modifie plus ; créez-en une version'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_politique_prime_figee
  BEFORE UPDATE ON "politique_prime"
  FOR EACH ROW EXECUTE FUNCTION hrp_politique_prime_figee();

-- Le barème d'une politique utilisée est figé lui aussi : changer un
-- multiplicateur sous des recommandations déjà émises est exactement ce que
-- `CA-4` refuse, et c'est par les tranches qu'on y serait arrivé sans
-- toucher à la politique.
CREATE OR REPLACE FUNCTION hrp_tranche_figee()
RETURNS TRIGGER AS $$
DECLARE
  politique UUID;
BEGIN
  politique := COALESCE(NEW."policy_id", OLD."policy_id");

  -- Une suppression en cascade passe : c'est le chemin par lequel une
  -- entreprise s'efface (`HRP-088`, `HRP-106`, même précaution). La politique
  -- parente a déjà disparu quand la cascade arrive ici.
  IF TG_OP = 'DELETE' AND NOT EXISTS (
    SELECT 1 FROM "politique_prime" WHERE "id" = politique
  ) THEN
    RETURN OLD;
  END IF;

  IF hrp_politique_prime_utilisee(politique) > 0 THEN
    RAISE EXCEPTION 'HRP-117 (CA-4) : le barème d''une politique utilisée ne se modifie plus'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_tranche_figee
  BEFORE INSERT OR UPDATE OR DELETE ON "tranche_multiplicateur"
  FOR EACH ROW EXECUTE FUNCTION hrp_tranche_figee();

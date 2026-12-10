-- HRP-113 — politique « interne d'abord » (`EXI-POS-08`).
--
-- **Versionnée, jamais modifiée** (`HRP-056`, `HRP-067`, même règle) :
-- enregistrer ajoute une version, le déclencheur ci-dessous refuse l'`UPDATE`,
-- et la version en vigueur est **la plus haute** — pas « celle marquée
-- active », un drapeau ayant permis d'en avoir deux, ou zéro.

CREATE TABLE "politique_mobilite_interne" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version" SMALLINT NOT NULL,
    "internal_window_days" SMALLINT,
    "parallel_posting_allowed" BOOLEAN NOT NULL,
    "min_company_months" SMALLINT NOT NULL,
    "min_role_months" SMALLINT NOT NULL,
    "eligible_statuses" "employee_status"[] NOT NULL,
    "min_score_enabled" BOOLEAN NOT NULL,
    "min_score_tenths" SMALLINT,
    "manager_notice_days" SMALLINT NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "politique_mobilite_interne_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "politique_mobilite_interne"
    ADD CONSTRAINT "politique_mobilite_interne_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "politique_mobilite_interne"
    ADD CONSTRAINT "politique_mobilite_interne_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "politique_mobilite_interne_tenant_id_version_key"
    ON "politique_mobilite_interne" ("tenant_id", "version");

CREATE INDEX "politique_mobilite_interne_tenant_id_version_idx"
    ON "politique_mobilite_interne" ("tenant_id", "version" DESC);

-- ---------------------------------------------------------------------------
-- Les bornes, posées **deux fois** : schéma Zod et base (`HRP-035`,
-- `HRP-076`, `HRP-106`, `HRP-110`) — l'écran n'est pas le seul chemin
-- d'écriture.
-- ---------------------------------------------------------------------------

ALTER TABLE "politique_mobilite_interne"
    ADD CONSTRAINT "hrp_politique_mobilite_bornes" CHECK (
        ("internal_window_days" IS NULL OR "internal_window_days" BETWEEN 1 AND 180)
        AND "min_company_months" BETWEEN 0 AND 120
        AND "min_role_months" BETWEEN 0 AND 120
        AND "manager_notice_days" BETWEEN 0 AND 90
        AND ("min_score_tenths" IS NULL OR "min_score_tenths" BETWEEN 0 AND 1000)
        AND "version" >= 1
    );

-- `CA-4` — le seuil et son drapeau ne voyagent pas l'un sans l'autre : un
-- critère actif sans seuil n'exclurait personne en disant le contraire.
ALTER TABLE "politique_mobilite_interne"
    ADD CONSTRAINT "hrp_politique_mobilite_seuil" CHECK (
        NOT "min_score_enabled" OR "min_score_tenths" IS NOT NULL
    );

-- Une liste vide n'est pas une politique restrictive, c'est une porte murée
-- (`HRP-098`, l'invariant qui empêche une entreprise de se verrouiller).
ALTER TABLE "politique_mobilite_interne"
    ADD CONSTRAINT "hrp_politique_mobilite_statuts" CHECK (
        array_length("eligible_statuses", 1) >= 1
    );

-- ---------------------------------------------------------------------------
-- Une politique ne se modifie pas, elle se versionne
--
-- Le même déclencheur que les règles d'acquisition (`HRP-056`) et les
-- circuits de validation (`HRP-067`) : changer la politique en septembre ne
-- doit pas réécrire les règles d'un recrutement lancé en mars, et c'est ce
-- qui fait tenir `CA-5` sans qu'une ligne le vérifie.
--
-- `DELETE` reste ouvert : c'est le chemin par lequel une entreprise s'efface
-- (`HRP-088`, `HRP-099`), et la clé étrangère `Restrict` du poste empêche de
-- toute façon d'effacer une version citée.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_politique_mobilite_immuable()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'HRP113: une politique de mobilité ne se modifie pas, elle se versionne';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_politique_mobilite_immuable
    BEFORE UPDATE ON "politique_mobilite_interne"
    FOR EACH ROW EXECUTE FUNCTION hrp_politique_mobilite_immuable();

-- ---------------------------------------------------------------------------
-- La politique figée sur le poste (`CA-5`)
-- ---------------------------------------------------------------------------

ALTER TABLE "demande_poste"
    ADD COLUMN "mobility_policy_id" UUID;

ALTER TABLE "demande_poste"
    ADD CONSTRAINT "demande_poste_mobility_policy_id_fkey"
    FOREIGN KEY ("mobility_policy_id") REFERENCES "politique_mobilite_interne"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une fois posée, elle ne bouge plus : c'est la **définition** de « figée »
-- (`CA-5`). Elle n'entre pas dans `hrp_demande_poste_figee`, qui ne s'applique
-- qu'hors brouillon et qui laisserait donc la réécrire à la seconde
-- ouverture ; d'où un déclencheur à elle, qui ne regarde que le passage d'une
-- valeur à une autre.
CREATE OR REPLACE FUNCTION hrp_demande_poste_politique_figee()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."mobility_policy_id" IS NOT NULL
       AND NEW."mobility_policy_id" IS DISTINCT FROM OLD."mobility_policy_id" THEN
        RAISE EXCEPTION 'HRP113: la politique de mobilité est figée à l''ouverture du poste';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_demande_poste_politique_figee
    BEFORE UPDATE ON "demande_poste"
    FOR EACH ROW EXECUTE FUNCTION hrp_demande_poste_politique_figee();

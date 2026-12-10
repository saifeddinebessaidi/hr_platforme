-- Politique de congés : types, règles d'acquisition versionnées, calendriers
-- de jours fériés (HRP-056, EXI-CON-01).
--
-- Trois décisions tiennent cette migration :
--
--  • un type de congé porte des **indicateurs de comportement**, jamais un
--    comportement déduit de son code ;
--  • une règle d'acquisition ne se modifie pas, elle se **versionne** — un
--    déclencheur refuse l'`UPDATE`, parce que l'écran n'est pas le seul chemin
--    d'écriture ;
--  • le calendrier de jours fériés devient une **table** : le libellé libre
--    qu'il remplace ne pouvait porter ni les jours ni le pays, dont `HRP-059`
--    a besoin pour exclure un jour férié du décompte.

CREATE TYPE "leave_counting_mode" AS ENUM ('OUVRE', 'CALENDAIRE');
CREATE TYPE "leave_accrual_mode" AS ENUM ('FORFAIT_ANNUEL', 'MENSUEL', 'ANCIENNETE');
CREATE TYPE "leave_rule_target" AS ENUM ('TOUS', 'SITE', 'DEPARTEMENT', 'GRADE');

-- ---------------------------------------------------------------------------
-- Types de congé
-- ---------------------------------------------------------------------------

CREATE TABLE "leave_type" (
  "id"                        uuid NOT NULL,
  "tenant_id"                 uuid NOT NULL,
  "code"                      varchar(32) NOT NULL,
  "name"                      varchar(120) NOT NULL,
  "color"                     char(7) NOT NULL,
  "deducts_balance"           boolean NOT NULL DEFAULT true,
  "requires_proof"            boolean NOT NULL DEFAULT false,
  "visible_to_colleagues"     boolean NOT NULL DEFAULT true,
  "carry_over"                boolean NOT NULL DEFAULT false,
  "carry_over_cap_half_days"  integer,
  "counting_mode"             "leave_counting_mode" NOT NULL DEFAULT 'OUVRE',
  "status"                    "structure_status" NOT NULL DEFAULT 'ACTIVE',
  "created_at"                timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"                timestamp(3) NOT NULL,

  CONSTRAINT "leave_type_pkey" PRIMARY KEY ("id"),

  -- Un plafond de report sans report autorisé ne veut rien dire : il serait lu
  -- par le report annuel de `HRP-058` comme une limite à appliquer, alors que
  -- rien ne doit être reporté.
  CONSTRAINT "leave_type_plafond_report_check"
    CHECK ("carry_over" OR "carry_over_cap_half_days" IS NULL),

  CONSTRAINT "leave_type_plafond_positif_check"
    CHECK ("carry_over_cap_half_days" IS NULL OR "carry_over_cap_half_days" >= 0),

  -- La couleur est normalisée en minuscules par le contrat partagé ; deux
  -- écritures de la même valeur rendraient toute comparaison fausse.
  CONSTRAINT "leave_type_couleur_check"
    CHECK ("color" ~ '^#[0-9a-f]{6}$')
);

ALTER TABLE "leave_type"
  ADD CONSTRAINT "leave_type_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "leave_type_tenant_id_code_key" ON "leave_type" ("tenant_id", "code");
CREATE INDEX "leave_type_tenant_id_status_idx" ON "leave_type" ("tenant_id", "status");

-- ---------------------------------------------------------------------------
-- Règles d'acquisition, versionnées
-- ---------------------------------------------------------------------------

CREATE TABLE "leave_accrual_rule" (
  "id"              uuid NOT NULL,
  "tenant_id"       uuid NOT NULL,
  "leave_type_id"   uuid NOT NULL,
  "target"          "leave_rule_target" NOT NULL,
  "target_id"       uuid,
  "mode"            "leave_accrual_mode" NOT NULL,
  "value_half_days" integer NOT NULL DEFAULT 0,
  "seniority_scale" jsonb NOT NULL DEFAULT '[]',
  "version"         integer NOT NULL,
  "effective_from"  date NOT NULL,
  "created_at"      timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "leave_accrual_rule_pkey" PRIMARY KEY ("id"),

  -- Une règle « pour tous » ne vise personne en particulier, une règle ciblée
  -- nomme toujours son site, son département ou son grade. L'équivalence est
  -- posée en base : une règle incohérente rendrait le calcul de solde
  -- indécidable, et c'est le genre de ligne qu'un import écrit sans écran.
  CONSTRAINT "leave_accrual_rule_cible_check"
    CHECK (("target" = 'TOUS') = ("target_id" IS NULL)),

  -- Un barème ne se lit qu'en mode ancienneté, et ce mode en exige un.
  CONSTRAINT "leave_accrual_rule_bareme_check"
    CHECK (
      jsonb_typeof("seniority_scale") = 'array'
      AND ("mode" = 'ANCIENNETE') = (jsonb_array_length("seniority_scale") > 0)
    ),

  CONSTRAINT "leave_accrual_rule_valeur_check" CHECK ("value_half_days" >= 0),
  CONSTRAINT "leave_accrual_rule_version_check" CHECK ("version" >= 1)
);

ALTER TABLE "leave_accrual_rule"
  ADD CONSTRAINT "leave_accrual_rule_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `Restrict` : un type cité par une règle ne se supprime pas (CA-4).
ALTER TABLE "leave_accrual_rule"
  ADD CONSTRAINT "leave_accrual_rule_leave_type_id_fkey"
  FOREIGN KEY ("leave_type_id") REFERENCES "leave_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "leave_accrual_rule_tenant_id_leave_type_id_target_target_id_version_key"
  ON "leave_accrual_rule" ("tenant_id", "leave_type_id", "target", "target_id", "version");

-- PostgreSQL tient deux `NULL` pour distincts : sans cet index partiel,
-- l'unicité ci-dessus ne dirait rien des règles « pour tous », qui sont
-- précisément les plus nombreuses.
CREATE UNIQUE INDEX "leave_accrual_rule_tenant_type_tous_version_key"
  ON "leave_accrual_rule" ("tenant_id", "leave_type_id", "version")
  WHERE "target_id" IS NULL;

CREATE INDEX "leave_accrual_rule_tenant_id_leave_type_id_effective_from_idx"
  ON "leave_accrual_rule" ("tenant_id", "leave_type_id", "effective_from");

-- Une version ne se réécrit pas (CA-2).
--
-- Même raison que la table d'audit (`HRP-026`) : la garantie doit tenir
-- quoi qu'il arrive au code applicatif. Corriger une politique consiste à en
-- enregistrer une version de plus, jamais à repeindre celle qui a servi à
-- calculer les soldes de l'an dernier.
CREATE OR REPLACE FUNCTION "hrp_leave_accrual_rule_immuable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'leave_accrual_rule est versionnée : enregistrer une nouvelle version, jamais modifier'
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "leave_accrual_rule_immuable"
  BEFORE UPDATE ON "leave_accrual_rule"
  FOR EACH ROW EXECUTE FUNCTION "hrp_leave_accrual_rule_immuable"();

-- ---------------------------------------------------------------------------
-- Calendriers de jours fériés
-- ---------------------------------------------------------------------------

CREATE TABLE "holiday_calendar" (
  "id"         uuid NOT NULL,
  "tenant_id"  uuid NOT NULL,
  "code"       varchar(32) NOT NULL,
  "name"       varchar(120) NOT NULL,
  "country"    char(2) NOT NULL,
  "status"     "structure_status" NOT NULL DEFAULT 'ACTIVE',
  "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" timestamp(3) NOT NULL,

  CONSTRAINT "holiday_calendar_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "holiday_calendar"
  ADD CONSTRAINT "holiday_calendar_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "holiday_calendar_tenant_id_code_key"
  ON "holiday_calendar" ("tenant_id", "code");
CREATE INDEX "holiday_calendar_tenant_id_status_idx"
  ON "holiday_calendar" ("tenant_id", "status");

CREATE TABLE "holiday" (
  "id"          uuid NOT NULL,
  "tenant_id"   uuid NOT NULL,
  "calendar_id" uuid NOT NULL,
  "date"        date NOT NULL,
  "label"       varchar(120) NOT NULL,
  "observed"    boolean NOT NULL DEFAULT true,
  "created_at"  timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "holiday_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "holiday"
  ADD CONSTRAINT "holiday_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `Cascade` ici, et non `Restrict` : les jours n'ont pas d'existence hors de
-- leur calendrier. C'est le calendrier qui ne se supprime pas dès qu'un site
-- le cite.
ALTER TABLE "holiday"
  ADD CONSTRAINT "holiday_calendar_id_fkey"
  FOREIGN KEY ("calendar_id") REFERENCES "holiday_calendar"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "holiday_tenant_id_calendar_id_date_key"
  ON "holiday" ("tenant_id", "calendar_id", "date");

-- ---------------------------------------------------------------------------
-- Le site cite désormais un calendrier, non un libellé
-- ---------------------------------------------------------------------------

ALTER TABLE "site" ADD COLUMN "holiday_calendar_id" uuid;

ALTER TABLE "site"
  ADD CONSTRAINT "site_holiday_calendar_id_fkey"
  FOREIGN KEY ("holiday_calendar_id") REFERENCES "holiday_calendar"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "site_tenant_id_holiday_calendar_id_idx"
  ON "site" ("tenant_id", "holiday_calendar_id");

-- Reprise des libellés déjà saisis : un calendrier par valeur distincte et par
-- entreprise, vide de jours. Le pays du site sert de pays du calendrier, faute
-- de mieux — il est corrigeable à l'écran de `HRP-057`. Rien n'est perdu : une
-- colonne ne se jette pas sans avoir été relue.
INSERT INTO "holiday_calendar" ("id", "tenant_id", "code", "name", "country", "updated_at")
SELECT gen_random_uuid(),
       "tenant_id",
       upper(left(regexp_replace("holiday_calendar", '[^A-Za-z0-9_-]', '-', 'g'), 32)),
       "holiday_calendar",
       min("country"),
       CURRENT_TIMESTAMP
  FROM "site"
 WHERE "holiday_calendar" IS NOT NULL AND btrim("holiday_calendar") <> ''
 GROUP BY "tenant_id", "holiday_calendar";

UPDATE "site" AS s
   SET "holiday_calendar_id" = c."id"
  FROM "holiday_calendar" AS c
 WHERE c."tenant_id" = s."tenant_id"
   AND c."name" = s."holiday_calendar";

ALTER TABLE "site" DROP COLUMN "holiday_calendar";

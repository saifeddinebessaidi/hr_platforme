-- Données et confidentialité : rétention, demandes d'accès, anonymisation
-- (HRP-099, écran `CFG-PRV-001`, `NFR-CMP-01`).
--
-- Trois objets et une colonne.
--
-- `retention_policy` porte **une durée par catégorie et par entreprise**.
-- L'absence de ligne vaut « on ne purge pas » : une entreprise qui n'a rien
-- décidé ne doit rien perdre, et un défaut inséré ici aurait purgé au premier
-- passage de la tâche ce qu'elle croyait conserver. Le **traitement** —
-- anonymiser ou supprimer — n'y figure pas : il est porté par la catégorie
-- (`CATEGORIES`, fonction pure), parce que le rendre réglable aurait permis
-- de *supprimer* un dossier employé, c'est-à-dire d'emporter les agrégats que
-- `CA-3` demande précisément de conserver.
--
-- `privacy_request` est le registre de `CA-6`. Il est une table et non une
-- vue du journal d'audit (`HRP-043`, même partage) : une demande reçue et
-- jamais traitée est ce qu'un contrôle vient chercher, et elle n'existerait
-- dans aucun journal, puisqu'aucun geste ne l'aurait produite.
--
-- `employee.anonymized_at` est une **date et non un booléen** : « quand ce
-- dossier a-t-il été anonymisé ? » est la question d'un contrôle. Elle rend
-- aussi le geste non répétable — `CA-4` dit irréversible, et réanonymiser
-- ferait croire à un second effacement qui n'a rien effacé.

CREATE TYPE "retention_category" AS ENUM (
  'DOSSIER_EMPLOYE',
  'DOCUMENTS',
  'CONGES',
  'EVALUATIONS',
  'JOURNAL_AUDIT',
  'JOURNAUX_TECHNIQUES'
);

CREATE TYPE "privacy_request_type" AS ENUM (
  'ACCES',
  'RECTIFICATION',
  'SUPPRESSION',
  'LIMITATION'
);

CREATE TYPE "privacy_request_status" AS ENUM ('RECUE', 'EN_COURS', 'TRAITEE', 'REFUSEE');

-- ---------------------------------------------------------------------------
-- Rétention — CA-1, CA-5
-- ---------------------------------------------------------------------------

CREATE TABLE "retention_policy" (
  "id"                 UUID NOT NULL,
  "tenant_id"          UUID NOT NULL,
  "category"           "retention_category" NOT NULL,
  "months"             INTEGER NOT NULL,
  "updated_by_user_id" UUID,
  "created_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "retention_policy_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "retention_policy"
  ADD CONSTRAINT "retention_policy_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une catégorie n'est réglée qu'une fois par entreprise : deux lignes
-- auraient posé la question de laquelle fait foi, et la tâche aurait purgé
-- selon la première venue.
CREATE UNIQUE INDEX "retention_policy_tenant_category_key"
  ON "retention_policy" ("tenant_id", "category");

-- Un mois au moins, cinquante ans au plus. **Zéro n'est pas « jamais »** : il
-- purgerait le jour même, ce que personne ne veut écrire par accident — pour
-- ne pas purger, on retire la ligne.
ALTER TABLE "retention_policy"
  ADD CONSTRAINT "retention_policy_months_check"
  CHECK ("months" >= 1 AND "months" <= 600);

-- ---------------------------------------------------------------------------
-- Registre des demandes — CA-6
-- ---------------------------------------------------------------------------

CREATE TABLE "privacy_request" (
  "id"          UUID NOT NULL,
  "tenant_id"   UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "type"        "privacy_request_type" NOT NULL,
  "status"      "privacy_request_status" NOT NULL DEFAULT 'RECUE',
  "requester"   VARCHAR(120) NOT NULL,
  "received_on" DATE NOT NULL,
  "answered_on" DATE,
  "handling"    VARCHAR(2000),
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP(3) NOT NULL,

  CONSTRAINT "privacy_request_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "privacy_request"
  ADD CONSTRAINT "privacy_request_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "privacy_request"
  ADD CONSTRAINT "privacy_request_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "privacy_request_tenant_statut_idx"
  ON "privacy_request" ("tenant_id", "status", "received_on");

CREATE INDEX "privacy_request_tenant_employe_idx"
  ON "privacy_request" ("tenant_id", "employee_id");

-- Le dossier cité appartient à la même entreprise que la demande. La clé
-- étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`, même
-- précaution), et une demande d'accès pointant le dossier d'une autre
-- entreprise serait exactement la fuite que l'export doit rendre impossible.
CREATE OR REPLACE FUNCTION hrp_privacy_request_meme_tenant() RETURNS trigger AS $$
DECLARE
  tenant_du_dossier UUID;
BEGIN
  SELECT "tenant_id" INTO tenant_du_dossier FROM "employee" WHERE "id" = NEW."employee_id";
  IF tenant_du_dossier IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'Une demande d''accès ne peut viser que le dossier de son entreprise';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_privacy_request_meme_tenant_trg
  BEFORE INSERT OR UPDATE ON "privacy_request"
  FOR EACH ROW EXECUTE FUNCTION hrp_privacy_request_meme_tenant();

-- `CA-6` — une demande close dit **ce qu'on a répondu**, et porte sa date de
-- réponse. Posé en base et pas seulement au service, parce que l'écran n'est
-- pas le seul chemin d'écriture (`HRP-035`, `HRP-062`, même argument). Dix
-- caractères au moins : la question n'est pas la longueur, mais qu'une phrase
-- ait été écrite plutôt qu'un point.
ALTER TABLE "privacy_request"
  ADD CONSTRAINT "privacy_request_cloture_check"
  CHECK (
    ("status" IN ('TRAITEE', 'REFUSEE')
       AND "answered_on" IS NOT NULL
       AND "handling" IS NOT NULL
       AND length(btrim("handling")) >= 10)
    OR ("status" IN ('RECUE', 'EN_COURS') AND "answered_on" IS NULL)
  );

-- Une réponse ne précède pas la demande.
ALTER TABLE "privacy_request"
  ADD CONSTRAINT "privacy_request_dates_check"
  CHECK ("answered_on" IS NULL OR "answered_on" >= "received_on");

-- ---------------------------------------------------------------------------
-- Anonymisation — CA-3, CA-4, CA-7
-- ---------------------------------------------------------------------------

ALTER TABLE "employee" ADD COLUMN "anonymized_at" TIMESTAMP(3);

-- `CA-7` — seul un dossier **parti** peut être anonymisé. La règle est posée
-- deux fois, service en 409 et base (`HRP-063`, `HRP-084`, même discipline) :
-- une séparation qui ne tient que dans une couche applicative n'en est pas
-- une, et une correction SQL faite à la main passerait à côté.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_anonymisation_check"
  CHECK ("anonymized_at" IS NULL OR "status" = 'LEFT');

-- Un dossier anonymisé ne redevient pas identifiable. La machine à états de
-- `HRP-036` refuse déjà `parti → actif`, mais elle vit dans le service ; ici
-- on ferme le chemin par lequel une anonymisation serait **défaite** — `CA-4`
-- dit irréversible, et le seul moyen de le garantir est qu'aucune écriture ne
-- puisse remettre la colonne à nul.
CREATE OR REPLACE FUNCTION hrp_employee_anonymisation_definitive() RETURNS trigger AS $$
BEGIN
  IF OLD."anonymized_at" IS NOT NULL AND NEW."anonymized_at" IS NULL THEN
    RAISE EXCEPTION 'Une anonymisation est irréversible (HRP-099, CA-4)';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_employee_anonymisation_definitive_trg
  BEFORE UPDATE ON "employee"
  FOR EACH ROW EXECUTE FUNCTION hrp_employee_anonymisation_definitive();

-- HRP-114 — Suivi de publication externe (`POS-EXT-001`, `EXI-POS-06`,
-- `RG-POS-03`, `RG-POS-04`).
--
-- La table n'a **aucune colonne de candidat** : ni nom, ni CV, ni entretien,
-- ni compteur de candidatures. `CA-8` et `RG-POS-04` ne sont pas tenus par un
-- filtre mais par l'absence de case (`HRP-072`, `HRP-090`, `HRP-099`).

CREATE TYPE "statut_publication_externe" AS ENUM ('EN_LIGNE', 'POURVUE', 'CLOSE');

CREATE TABLE "publication_externe" (
  "id"                 UUID NOT NULL,
  "tenant_id"          UUID NOT NULL,
  "job_request_id"     UUID NOT NULL,
  "platform"           VARCHAR(80) NOT NULL,
  "offer_url"          VARCHAR(2048) NOT NULL,
  "published_on"       DATE NOT NULL,
  "planned_close_on"   DATE,
  "status"             "statut_publication_externe" NOT NULL DEFAULT 'EN_LIGNE',
  "closed_at"          TIMESTAMP(3),
  "recorded_by_user_id" UUID,
  "created_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "publication_externe_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "publication_externe"
  ADD CONSTRAINT "publication_externe_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  -- `Cascade` : l'effacement d'une entreprise passe par la demande, et une
  -- offre sans son poste ne décrit plus rien (`HRP-112`, même arbitrage).
  ADD CONSTRAINT "publication_externe_job_request_id_fkey"
    FOREIGN KEY ("job_request_id") REFERENCES "demande_poste"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  ADD CONSTRAINT "publication_externe_recorded_by_user_id_fkey"
    FOREIGN KEY ("recorded_by_user_id") REFERENCES "app_user"("id") ON UPDATE CASCADE ON DELETE SET NULL;

CREATE INDEX "publication_externe_tenant_id_job_request_id_published_on_idx"
  ON "publication_externe" ("tenant_id", "job_request_id", "published_on" DESC);

CREATE INDEX "publication_externe_tenant_id_status_planned_close_on_idx"
  ON "publication_externe" ("tenant_id", "status", "planned_close_on");

-- `RG-POS-03`, `CA-1`, `CA-2`, `TST-020` — la plateforme et le lien sont
-- exigés, et le lien est une adresse `https` absolue. Posé une troisième fois
-- ici parce que l'écran n'est pas le seul chemin d'écriture (`HRP-035`,
-- `HRP-106`, `HRP-109`) : un script d'import ou une console psql passent par
-- là, pas par le schéma Zod.
ALTER TABLE "publication_externe"
  ADD CONSTRAINT "hrp_publication_lien" CHECK (
    btrim("platform") <> ''
    AND "offer_url" ~ '^https://[^[:space:]/]+\.[^[:space:]/]+'
  );

-- `CA-4`, `RG-POS-03` — une clôture est un geste : le statut et la date
-- bougent ensemble, et une offre en ligne ne porte pas de date de clôture.
ALTER TABLE "publication_externe"
  ADD CONSTRAINT "hrp_publication_cloture" CHECK (
    ("status" = 'EN_LIGNE' AND "closed_at" IS NULL)
    OR ("status" <> 'EN_LIGNE' AND "closed_at" IS NOT NULL)
  );

-- La clôture prévue ne précède pas la publication : une offre close avant
-- d'être en ligne décrirait une saisie, pas un recrutement.
ALTER TABLE "publication_externe"
  ADD CONSTRAINT "hrp_publication_dates" CHECK (
    "planned_close_on" IS NULL OR "planned_close_on" >= "published_on"
  );

-- `CA-6`, `RG-POS-01` — une offre ne s'attache qu'à un poste **ouvert en
-- externe**. Le service le dit déjà par la table des transitions ; la base le
-- répète, et c'est elle qui rend `RG-POS-03` indémontable autrement : un
-- poste publié sans offre reste possible seulement si personne n'a écrit
-- d'offre, jamais parce qu'une porte dérobée l'a permis.
CREATE OR REPLACE FUNCTION hrp_publication_poste_ouvert() RETURNS trigger AS $$
DECLARE
  statut_poste TEXT;
BEGIN
  SELECT "status"::TEXT INTO statut_poste
  FROM "demande_poste" WHERE "id" = NEW."job_request_id";

  IF statut_poste IS NULL OR statut_poste <> 'OUVERTE_EXTERNE' THEN
    RAISE EXCEPTION 'publication-poste-non-publiable'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_publication_poste_ouvert
  BEFORE INSERT ON "publication_externe"
  FOR EACH ROW EXECUTE FUNCTION hrp_publication_poste_ouvert();

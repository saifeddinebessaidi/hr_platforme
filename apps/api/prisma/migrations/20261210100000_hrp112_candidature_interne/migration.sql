-- HRP-112 — candidature interne (`EXI-POS-05`).
--
-- La table que `HRP-108` **comptait avant qu'elle existe** : son `to_regclass`
-- la nommait déjà, si bien que la colonne « candidatures » de `POS-LST-001`
-- se remplit sans qu'une ligne de ce service change.

CREATE TYPE "internal_application_status" AS ENUM (
    'SOUMISE',
    'EN_EXAMEN',
    'RETENUE',
    'NON_RETENUE',
    'RETIREE'
);

CREATE TABLE "candidature_interne" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "job_request_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "motivation" VARCHAR(4000) NOT NULL,
    "status" "internal_application_status" NOT NULL DEFAULT 'SOUMISE',
    "score_centiemes" SMALLINT,
    "score_base_centiemes" SMALLINT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "manager_notify_on" DATE NOT NULL,
    "manager_notified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "candidature_interne_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "candidature_interne"
    ADD CONSTRAINT "candidature_interne_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `Cascade` sur la demande, `Restrict` sur le dossier : effacer une
-- entreprise doit rester possible (`HRP-099`), effacer la personne qui a
-- postulé ne l'est jamais — un dossier s'anonymise, il ne disparaît pas.
ALTER TABLE "candidature_interne"
    ADD CONSTRAINT "candidature_interne_job_request_id_fkey"
    FOREIGN KEY ("job_request_id") REFERENCES "demande_poste"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "candidature_interne"
    ADD CONSTRAINT "candidature_interne_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Une candidature par poste et par personne : l'idempotence vient de la base
-- (`HRP-046`, `HRP-078`), jamais d'un contrôle d'état relu avant d'écrire.
CREATE UNIQUE INDEX "candidature_interne_tenant_id_job_request_id_employee_id_key"
    ON "candidature_interne" ("tenant_id", "job_request_id", "employee_id");

CREATE INDEX "candidature_interne_tenant_id_employee_id_submitted_at_idx"
    ON "candidature_interne" ("tenant_id", "employee_id", "submitted_at" DESC);

-- La sélection de la tâche : « échu et pas encore fait », jamais « échu
-- aujourd'hui » (`HRP-038`, `HRP-046`) — trois jours d'arrêt se rattrapent
-- en une passe.
CREATE INDEX "candidature_interne_tenant_id_manager_notified_at_notify_on_idx"
    ON "candidature_interne" ("tenant_id", "manager_notified_at", "manager_notify_on");

-- ---------------------------------------------------------------------------
-- La motivation est une pièce, pas une case cochée
--
-- Vingt caractères, comme le motif d'une réouverture d'évaluation
-- (`HRP-087`) : en deçà ce n'est pas une motivation, c'est un clic. Posée
-- **deux fois**, schéma Zod et base, parce que l'écran n'est pas le seul
-- chemin d'écriture (`HRP-035`, `HRP-084`, `HRP-106`).
-- ---------------------------------------------------------------------------

ALTER TABLE "candidature_interne"
    ADD CONSTRAINT "hrp_candidature_motivation" CHECK (
        char_length(btrim("motivation")) >= 20
    );

-- Le score voyage avec sa base, ou ne voyage pas (`HRP-084`, `HRP-110`) :
-- un pourcentage sans son dénominateur ne se relit pas six mois plus tard.
ALTER TABLE "candidature_interne"
    ADD CONSTRAINT "hrp_candidature_score_avec_base" CHECK (
        ("score_centiemes" IS NULL) = ("score_base_centiemes" IS NULL)
    );

-- ---------------------------------------------------------------------------
-- On ne postule qu'à un poste ouvert, et dans sa propre entreprise
--
-- `RG-POS-01` ferme l'ouverture d'un poste non validé ; ce déclencheur ferme
-- la candidature à un poste qui n'est pas ouvert — pourvu, clos, ou encore en
-- validation. La règle vit déjà dans le service ; elle est reposée ici parce
-- que l'écran n'est pas le seul chemin d'écriture, et qu'une candidature
-- déposée sur un poste clos serait une attente que personne ne lèvera.
--
-- Le `tenant_id` des deux côtés : la clé étrangère ne dit rien de
-- l'entreprise de la ligne visée (`HRP-036`, `HRP-078`, même piège).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION hrp_candidature_interne_recevable()
RETURNS TRIGGER AS $$
DECLARE
    statut_poste TEXT;
    tenant_poste UUID;
    tenant_dossier UUID;
BEGIN
    SELECT "status"::TEXT, "tenant_id" INTO statut_poste, tenant_poste
    FROM "demande_poste" WHERE "id" = NEW."job_request_id";

    IF tenant_poste IS DISTINCT FROM NEW."tenant_id" THEN
        RAISE EXCEPTION 'HRP112: le poste appartient à une autre entreprise';
    END IF;

    SELECT "tenant_id" INTO tenant_dossier
    FROM "employee" WHERE "id" = NEW."employee_id";

    IF tenant_dossier IS DISTINCT FROM NEW."tenant_id" THEN
        RAISE EXCEPTION 'HRP112: le dossier appartient à une autre entreprise';
    END IF;

    -- Les deux états ouverts, nommés : une négation aurait laissé postuler
    -- sur tout statut ajouté demain (`HRP-080`, `HRP-088`).
    IF statut_poste NOT IN ('OUVERTE_INTERNE', 'OUVERTE_EXTERNE') THEN
        RAISE EXCEPTION 'HRP112: ce poste n''est pas ouvert aux candidatures';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER hrp_candidature_interne_recevable
    BEFORE INSERT ON "candidature_interne"
    FOR EACH ROW EXECUTE FUNCTION hrp_candidature_interne_recevable();

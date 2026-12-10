-- HRP-109 — Modèles de fiches de poste versionnés (`EXI-POS-02`, `POS-TPL-001`).
--
-- Trois décisions portent cette migration.
--
-- **Aucun verrou d'usage.** `HRP-075` fige une grille d'évaluation dès qu'une
-- campagne s'en sert ; ici la demande **copie** le contenu (`CA-1`), rien ne
-- pend sous le modèle qu'une modification rendrait faux, et le même verrou
-- n'aurait été qu'une contrainte sans objet. Ce qui fige est la
-- **publication** : un brouillon se corrige, un modèle publié se versionne.
--
-- **La provenance est deux colonnes, jamais une jointure obligatoire.**
-- `source_template_id` dit de quelle fiche la demande est née,
-- `source_template_version` le relit sans jointure (`HRP-083`), et un `CHECK`
-- interdit qu'une des deux voyage seule.
--
-- **Les exigences du modèle ont la forme de celles de la demande.** La copie
-- les reprend telles quelles ; deux formes voisines auraient fini par ne pas
-- porter les mêmes champs, et celle qui en porterait un de trop serait celle
-- que la copie perdrait en silence.

-- ---------------------------------------------------------------------------
-- Statuts
-- ---------------------------------------------------------------------------

CREATE TYPE "job_template_status" AS ENUM ('BROUILLON', 'PUBLIE', 'ARCHIVE');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE "modele_poste" (
  "id"                   UUID NOT NULL,
  "tenant_id"            UUID NOT NULL,
  "title"                VARCHAR(160) NOT NULL,
  "missions"             VARCHAR(4000),
  "min_experience_years" SMALLINT,
  "grade_id"             UUID,
  "status"               "job_template_status" NOT NULL DEFAULT 'BROUILLON',
  "version"              INTEGER NOT NULL DEFAULT 1,
  "parent_id"            UUID,
  "created_at"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "modele_poste_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "competence_modele_poste" (
  "id"          UUID NOT NULL,
  "tenant_id"   UUID NOT NULL,
  "template_id" UUID NOT NULL,
  "skill_id"    UUID NOT NULL,
  "requirement" "skill_requirement" NOT NULL,
  "min_level"   SMALLINT NOT NULL,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "competence_modele_poste_pkey" PRIMARY KEY ("id")
);

-- ---------------------------------------------------------------------------
-- Clés étrangères
-- ---------------------------------------------------------------------------

ALTER TABLE "modele_poste"
  ADD CONSTRAINT "modele_poste_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Un grade cité ne s'efface pas sous le modèle qui le cite : il s'archive
  -- (`HRP-033`).
  ADD CONSTRAINT "modele_poste_grade_id_fkey"
    FOREIGN KEY ("grade_id") REFERENCES "grade"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Une version ne s'efface pas sous celle qui la cite (`HRP-075`).
  ADD CONSTRAINT "modele_poste_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "modele_poste"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "competence_modele_poste"
  ADD CONSTRAINT "competence_modele_poste_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- `Cascade` : les exigences n'ont aucune vie hors du modèle qui les porte.
  ADD CONSTRAINT "competence_modele_poste_template_id_fkey"
    FOREIGN KEY ("template_id") REFERENCES "modele_poste"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- `Restrict` : une compétence citée s'archive ou se fusionne (`HRP-105`),
  -- elle ne disparaît pas sous la fiche qui la réclame.
  ADD CONSTRAINT "competence_modele_poste_skill_id_fkey"
    FOREIGN KEY ("skill_id") REFERENCES "skill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Index
-- ---------------------------------------------------------------------------

-- Deux versions d'une même lignée ne portent pas le même rang (`CA-2`).
--
-- Posé **en base** et non tenu par le service : le numéro se calcule dans la
-- transaction qui écrit, et deux versionnements simultanés produiraient sinon
-- deux v4 (`HRP-067`, même arbitrage).
CREATE UNIQUE INDEX "modele_poste_tenant_id_parent_id_version_key"
  ON "modele_poste" ("tenant_id", "parent_id", "version");

CREATE INDEX "modele_poste_tenant_id_status_created_at_idx"
  ON "modele_poste" ("tenant_id", "status", "created_at" DESC);

CREATE UNIQUE INDEX "competence_modele_poste_tenant_id_template_id_skill_id_key"
  ON "competence_modele_poste" ("tenant_id", "template_id", "skill_id");

CREATE INDEX "competence_modele_poste_tenant_id_skill_id_idx"
  ON "competence_modele_poste" ("tenant_id", "skill_id");

-- ---------------------------------------------------------------------------
-- Contraintes de forme
-- ---------------------------------------------------------------------------

ALTER TABLE "modele_poste"
  ADD CONSTRAINT "modele_poste_titre_non_vide" CHECK (btrim("title") <> ''),
  ADD CONSTRAINT "modele_poste_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "modele_poste_experience_bornee"
    CHECK ("min_experience_years" IS NULL
           OR ("min_experience_years" >= 0 AND "min_experience_years" <= 50)),
  -- Une lignée ne se referme pas sur elle-même. Le reste de la détection de
  -- boucle n'a pas lieu d'être : `parent_id` désigne **la racine** et jamais
  -- la version précédente, si bien qu'une lignée est plate par construction.
  ADD CONSTRAINT "modele_poste_lignee_non_circulaire" CHECK ("parent_id" <> "id");

ALTER TABLE "competence_modele_poste"
  ADD CONSTRAINT "competence_modele_poste_niveau_minimal" CHECK ("min_level" >= 1);

-- ---------------------------------------------------------------------------
-- `CA-2` — un modèle publié ne se réécrit pas, il se versionne
-- ---------------------------------------------------------------------------

-- La règle est posée **deux fois**, service en 409 et déclencheur ici, parce
-- que l'écran n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-084`,
-- `HRP-106`).
--
-- Ce qui reste permis sur un modèle publié : **le seul changement de statut**,
-- qui est la porte de l'archivage (`CA-4`). La table des couples est
-- **énumérée** et non déduite d'une négation (`HRP-080`, `HRP-088`) : un
-- statut ajouté demain n'ouvre rien tant que personne n'a écrit sa ligne.
CREATE OR REPLACE FUNCTION hrp_modele_poste_fige() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'BROUILLON' AND NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'BROUILLON' AND NEW.status IN ('PUBLIE', 'ARCHIVE'))
      OR (OLD.status = 'PUBLIE' AND NEW.status = 'ARCHIVE')
    ) THEN
      RAISE EXCEPTION 'HRP-109 : transition % -> % refusée sur un modèle de fiche de poste',
        OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Hors brouillon, seuls le statut et l'horodatage bougent.
  IF OLD.status <> 'BROUILLON' AND (
       NEW.title IS DISTINCT FROM OLD.title
    OR NEW.missions IS DISTINCT FROM OLD.missions
    OR NEW.min_experience_years IS DISTINCT FROM OLD.min_experience_years
    OR NEW.grade_id IS DISTINCT FROM OLD.grade_id
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
  ) THEN
    RAISE EXCEPTION 'HRP-109 (CA-2) : un modèle % ne se réécrit pas, il se versionne', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER modele_poste_fige
  BEFORE UPDATE ON "modele_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_modele_poste_fige();

-- Les exigences suivent le même verrou que la fiche qui les porte : réécrire
-- les compétences d'un modèle publié reviendrait à le réécrire tout court.
CREATE OR REPLACE FUNCTION hrp_competence_modele_poste_figee() RETURNS trigger AS $$
DECLARE
  statut "job_template_status";
  cible  UUID;
BEGIN
  cible := COALESCE(NEW.template_id, OLD.template_id);
  SELECT m.status INTO statut FROM "modele_poste" m WHERE m.id = cible;

  -- Un modèle supprimé emporte ses exigences en cascade : la ligne mère n'est
  -- déjà plus là, et refuser ici fermerait le chemin par lequel une entreprise
  -- s'efface (`HRP-088`, même piège sur `hrp.note_purge`).
  IF statut IS NULL OR statut = 'BROUILLON' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  RAISE EXCEPTION 'HRP-109 (CA-2) : les exigences d''un modèle % ne se réécrivent pas', statut
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER competence_modele_poste_figee
  BEFORE INSERT OR UPDATE OR DELETE ON "competence_modele_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_competence_modele_poste_figee();

-- ---------------------------------------------------------------------------
-- Cloisonnement par entreprise
-- ---------------------------------------------------------------------------

-- Une clé étrangère ne dit rien du `tenant_id` de la ligne visée (`HRP-036`),
-- et le niveau est borné par l'échelle de l'entreprise — ce qu'un `CHECK` ne
-- peut pas faire, une sous-requête y étant interdite (`HRP-093`).
CREATE OR REPLACE FUNCTION hrp_modele_poste_meme_tenant() RETURNS trigger AS $$
BEGIN
  IF NEW.grade_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "grade" g WHERE g.id = NEW.grade_id AND g.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-109 : grade d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.parent_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "modele_poste" m WHERE m.id = NEW.parent_id AND m.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-109 : lignée d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER modele_poste_meme_tenant
  BEFORE INSERT OR UPDATE ON "modele_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_modele_poste_meme_tenant();

CREATE OR REPLACE FUNCTION hrp_competence_modele_poste_coherente() RETURNS trigger AS $$
DECLARE
  plafond SMALLINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "modele_poste" m WHERE m.id = NEW.template_id AND m.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-109 : exigence rattachée à un modèle d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "skill" s WHERE s.id = NEW.skill_id AND s.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-109 : compétence d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  SELECT t.skill_level_max INTO plafond FROM "tenant" t WHERE t.id = NEW.tenant_id;
  IF plafond IS NOT NULL AND NEW.min_level > plafond THEN
    RAISE EXCEPTION 'HRP-109 : niveau % hors de l''échelle de l''entreprise (max %)', NEW.min_level, plafond
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER competence_modele_poste_coherente
  BEFORE INSERT OR UPDATE ON "competence_modele_poste"
  FOR EACH ROW EXECUTE FUNCTION hrp_competence_modele_poste_coherente();

-- ---------------------------------------------------------------------------
-- `CA-1` — la demande copie, elle ne référence pas
-- ---------------------------------------------------------------------------

ALTER TABLE "demande_poste"
  ADD COLUMN "missions"                VARCHAR(4000),
  ADD COLUMN "source_template_id"      UUID,
  ADD COLUMN "source_template_version" SMALLINT;

ALTER TABLE "demande_poste"
  -- `Restrict` : la provenance ne se perd pas. Un modèle dont est née une
  -- demande s'archive (`CA-4`), il ne s'efface pas — sans quoi « avec quelle
  -- fiche ce poste a-t-il été ouvert ? » resterait sans réponse.
  ADD CONSTRAINT "demande_poste_source_template_id_fkey"
    FOREIGN KEY ("source_template_id") REFERENCES "modele_poste"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Les deux colonnes de provenance voyagent ensemble ou pas du tout : une
  -- version sans modèle ne se relit pas, un modèle sans version oblige à la
  -- jointure que la seconde colonne existe pour éviter.
  ADD CONSTRAINT "demande_poste_provenance_complete"
    CHECK (("source_template_id" IS NULL) = ("source_template_version" IS NULL));

CREATE INDEX "demande_poste_tenant_id_source_template_id_idx"
  ON "demande_poste" ("tenant_id", "source_template_id");

-- Le modèle cité appartient-il à la même entreprise ? Le déclencheur de
-- `HRP-106` posait déjà la question pour le département et le manager : il
-- gagne une branche plutôt qu'un second déclencheur, qui aurait fini par ne
-- plus vérifier les mêmes colonnes.
CREATE OR REPLACE FUNCTION hrp_demande_poste_meme_tenant() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "department" d WHERE d.id = NEW.department_id AND d.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : département d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "employee" e WHERE e.id = NEW.hiring_manager_id AND e.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-106 : manager recruteur d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.source_template_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "modele_poste" m WHERE m.id = NEW.source_template_id AND m.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'HRP-109 : modèle de fiche de poste d''une autre entreprise' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- La provenance est **figée avec le reste** (`HRP-106`, `CA-4`).
--
-- `hrp_demande_poste_figee` énumère ses colonnes — une liste et non une
-- négation (`HRP-080`) —, si bien qu'une colonne ajoutée n'entre pas d'office
-- sous le verrou. C'est voulu, et c'est aussi le piège : les trois nouvelles
-- y sont inscrites **nommément**. Des missions réécrites sous une demande
-- validée seraient exactement ce que `CA-4` refuse, et une provenance
-- réécrite après coup ferait mentir la traçabilité que `HRP-109` existe pour
-- poser.
CREATE OR REPLACE FUNCTION hrp_demande_poste_figee() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'BROUILLON' THEN
    RETURN NEW;
  END IF;

  IF (
    NEW.title, NEW.department_id, NEW.hiring_manager_id, NEW.contract_type, NEW.reason,
    NEW.desired_start_date, NEW.min_experience_years, NEW.budget_min, NEW.budget_max, NEW.currency,
    NEW.missions, NEW.source_template_id, NEW.source_template_version
  ) IS DISTINCT FROM (
    OLD.title, OLD.department_id, OLD.hiring_manager_id, OLD.contract_type, OLD.reason,
    OLD.desired_start_date, OLD.min_experience_years, OLD.budget_min, OLD.budget_max, OLD.currency,
    OLD.missions, OLD.source_template_id, OLD.source_template_version
  ) THEN
    RAISE EXCEPTION 'HRP-106 (CA-4) : budget et périmètre sont figés hors brouillon (statut %)', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

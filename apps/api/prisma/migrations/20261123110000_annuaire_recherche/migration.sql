-- Annuaire des employés : recherche insensible à la casse et aux accents
-- (HRP-041, CA-3).
--
-- `pg_trgm` et `unaccent` sont déjà actives (migration `20261110000000`).

-- ---------------------------------------------------------------------------
-- Colonne de recherche
-- ---------------------------------------------------------------------------
--
-- Dénormalisée à dessein. L'alternative — indexer `lower(unaccent(...))`
-- directement — se heurte à un détail : `unaccent` n'est pas `IMMUTABLE`
-- (son dictionnaire peut changer), et PostgreSQL refuse donc l'expression
-- dans un index. La contourner en déclarant une enveloppe `IMMUTABLE` serait
-- un mensonge au planificateur, qui se paie le jour où le dictionnaire bouge :
-- l'index devient silencieusement faux.
--
-- La colonne, elle, est recalculée par le déclencheur à chaque écriture. Son
-- contenu suit donc le dictionnaire du jour où la ligne a été écrite, et un
-- `REINDEX` n'est jamais nécessaire — un `UPDATE employee SET ...` suffirait.
ALTER TABLE "employee" ADD COLUMN "search_text" text NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- Déclencheur — auteur unique de la colonne
-- ---------------------------------------------------------------------------
--
-- Posé en base et non dans le service, pour la raison qui vaut partout ici :
-- l'écran n'est pas le seul chemin d'écriture. L'import CSV (`HRP-047`), une
-- reprise de données ou une correction SQL passeraient à côté d'un calcul
-- applicatif, et la personne corrigée deviendrait introuvable dans l'annuaire
-- sans que rien ne le signale.
CREATE OR REPLACE FUNCTION hrp_employee_search_text() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."search_text" := lower(unaccent(
    coalesce(NEW."first_name", '') || ' ' ||
    coalesce(NEW."last_name", '') || ' ' ||
    coalesce(NEW."job_title", '') || ' ' ||
    coalesce(NEW."employee_number", '')
  ));
  RETURN NEW;
END;
$$;

CREATE TRIGGER employee_search_text
  BEFORE INSERT OR UPDATE OF "first_name", "last_name", "job_title", "employee_number"
  ON "employee"
  FOR EACH ROW
  EXECUTE FUNCTION hrp_employee_search_text();

-- Reprise des lignes existantes : sans elle, les dossiers créés avant cette
-- migration resteraient introuvables.
UPDATE "employee" SET "search_text" = lower(unaccent(
  coalesce("first_name", '') || ' ' ||
  coalesce("last_name", '') || ' ' ||
  coalesce("job_title", '') || ' ' ||
  coalesce("employee_number", '')
));

-- ---------------------------------------------------------------------------
-- Index trigramme
-- ---------------------------------------------------------------------------
--
-- GIN et non B-tree : la recherche est une **sous-chaîne** (`%mina%`), qu'un
-- index classique ne sait pas servir. Le trigramme la sert, et c'est ce qui
-- tient `CA-5` — première page sous 500 ms sur 1 000 dossiers.
CREATE INDEX "employee_search_text_trgm"
  ON "employee" USING gin ("search_text" gin_trgm_ops);

-- HRP-105 — la normalisation d'un libellé a **une seule expression**.
--
-- La migration précédente l'écrivait dans le corps du déclencheur. Le service
-- en a besoin lui aussi : pour répondre « cette compétence existe déjà » par
-- un 409 propre, il doit retrouver la ligne **avant** d'écrire, donc comparer
-- sur la même normalisation que l'index unique.
--
-- La recopier en TypeScript aurait créé le second auteur que ce projet refuse
-- partout — et la divergence n'est pas théorique, elle a été mesurée :
-- `unaccent` déplie les ligatures (`œ` → `oe`, `æ` → `ae`) là où `NFD` ne
-- décompose que les diacritiques. « Maîtrise d'œuvre » et « Maîtrise
-- d'oeuvre » seraient restées distinctes pour le service et identiques pour
-- la base : création acceptée en apparence, puis violation d'unicité brute.
--
-- La fonction est donc **la** définition, appelée par le déclencheur et par
-- le service. Elle n'est pas `IMMUTABLE` — `unaccent` ne l'est pas — et c'est
-- pourquoi la colonne reste dénormalisée et tenue par déclencheur (HRP-041).
CREATE OR REPLACE FUNCTION hrp_normaliser_libelle(libelle text) RETURNS text AS $$
  SELECT regexp_replace(btrim(lower(unaccent(libelle))), '\s+', ' ', 'g');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION hrp_skill_normalize() RETURNS trigger AS $$
BEGIN
  NEW."label_normalized" := hrp_normaliser_libelle(NEW."label");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

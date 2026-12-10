-- Extensions PostgreSQL requises par le produit (HRP-002, CA-8).
--
-- Activées **par migration** et non à la main : une base recréée depuis les
-- migrations seules doit être complète, sans étape orale.
--
--  • pg_trgm   — index trigramme pour la recherche d'employés (HRP-041)
--  • unaccent  — recherche insensible aux accents, indispensable en français
--
-- Les deux sont des extensions « trusted » depuis PostgreSQL 13 : le
-- propriétaire de la base les installe sans privilège de superutilisateur.
-- Elles existent à l'identique sur une base gérée, ce qui préserve la
-- portabilité exigée pour la bascule (HRP-138).

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

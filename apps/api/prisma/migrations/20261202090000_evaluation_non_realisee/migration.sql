-- HRP-086 — `CA-6` : une évaluation jamais rendue à la clôture.
--
-- Dans sa **propre migration** : PostgreSQL refuse d'utiliser une valeur
-- d'énumération ajoutée dans la transaction courante, et les déclencheurs de
-- la migration suivante la nomment.
--
-- Un statut et non un drapeau : « personne ne l'a faite » est un fait qui se
-- compte dans les rapports, et laisser ces évaluations `TODO` sur une
-- campagne close aurait décrit un travail encore attendu.
ALTER TYPE "EvaluationStatus" ADD VALUE IF NOT EXISTS 'NOT_COMPLETED';

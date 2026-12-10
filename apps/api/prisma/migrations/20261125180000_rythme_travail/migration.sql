-- HRP-059 — Rythme de travail de l'employé.
--
-- Les jours fériés sont déjà une entité (`HRP-056`) et le site les cite par
-- son calendrier : il ne manquait, pour décompter une absence, que de savoir
-- quels jours la personne aurait travaillés. Sept demi-journées, du lundi au
-- dimanche, `1` valant le matin.
--
-- Le défaut est la semaine de cinq jours pleins : c'est le cas de l'immense
-- majorité des dossiers, et laisser la colonne nulle aurait obligé chaque
-- lecteur à décider lui-même ce que « pas de rythme » veut dire.

ALTER TABLE "employee"
  ADD COLUMN "work_pattern" SMALLINT[] NOT NULL DEFAULT ARRAY[2, 2, 2, 2, 2, 0, 0]::SMALLINT[];

-- `cardinality` et non `array_length` : sur un tableau vide, `array_length`
-- rend NULL, et une contrainte `CHECK` dont l'expression vaut NULL **passe**.
-- Le garde-fou aurait laissé entrer exactement ce qu'il interdit.
--
-- `<@` dit « tous les éléments de gauche figurent à droite » : la borne par
-- valeur tient en une comparaison plutôt qu'en une sous-requête, qu'un
-- `CHECK` n'admet de toute façon pas.
ALTER TABLE "employee"
  ADD CONSTRAINT "employee_work_pattern_check" CHECK (
    cardinality("work_pattern") = 7
    AND "work_pattern" <@ ARRAY[0, 1, 2]::SMALLINT[]
    AND "work_pattern" <> ARRAY[0, 0, 0, 0, 0, 0, 0]::SMALLINT[]
  );

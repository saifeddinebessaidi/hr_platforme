-- HRP-105 — « qui a déclaré » et « qui a confirmé » pointent vers un compte.
--
-- Les deux colonnes existaient sans clé étrangère : elles auraient survécu à
-- la disparition du compte qu'elles nomment, et `CA-3` demande précisément
-- que la confirmation se relise.
--
-- `ON DELETE SET NULL` et non `RESTRICT` : un compte ne se supprime pas en
-- exploitation (HRP-025), mais la purge d'une entreprise (HRP-099) en
-- supprime, et un `RESTRICT` l'aurait bloquée sur une ligne de compétence.
ALTER TABLE "employee_skill"
  ADD CONSTRAINT "employee_skill_declared_by_user_id_fkey"
  FOREIGN KEY ("declared_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL;

ALTER TABLE "employee_skill"
  ADD CONSTRAINT "employee_skill_confirmed_by_user_id_fkey"
  FOREIGN KEY ("confirmed_by_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL;

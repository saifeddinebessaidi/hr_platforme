-- HRP-067 — L'auteur d'une version de circuit se retient, il ne s'efface pas.
--
-- `SET NULL` sur `created_by_user_id` était une erreur : supprimer un compte
-- aurait déclenché un `UPDATE` sur `workflow`, que le déclencheur
-- d'immuabilité refuse — la suppression échouait alors au fond d'une cascade,
-- sans dire pourquoi, et c'est exactement ainsi qu'on l'a trouvée.
--
-- `RESTRICT` est aussi la règle du journal d'audit (`HRP-026`) : aucune
-- suppression de compte n'efface la trace de ce qu'il a fait.
ALTER TABLE "workflow" DROP CONSTRAINT "workflow_created_by_fkey";

ALTER TABLE "workflow"
  ADD CONSTRAINT "workflow_created_by_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT;

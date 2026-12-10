-- Convention d'isolation sur les tables de checklist (HRP-010, HRP-055).
--
-- Deux manquements que `schema-conformance` a nommés, et qu'il nomme pour de
-- bonnes raisons :
--
--  • `checklist_template_task` et `checklist_task` portaient un `tenant_id`
--    **sans clé étrangère**. C'est elle qui rend l'orphelin impossible : une
--    ligne dont le `tenant_id` ne désigne rien serait invisible de toutes les
--    requêtes filtrées et pourtant présente en base ;
--  • les tables liées à l'entreprise étaient en `ON DELETE CASCADE`. Une
--    entreprise portant des données **ne se supprime pas**, elle se désactive
--    (`HRP-021`) : un `CASCADE` ferait d'une erreur de manipulation une perte
--    silencieuse.

ALTER TABLE "checklist_template_task"
  ADD CONSTRAINT "checklist_template_task_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "checklist_task"
  ADD CONSTRAINT "checklist_task_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "checklist_template"
  DROP CONSTRAINT "checklist_template_tenant_id_fkey",
  ADD CONSTRAINT "checklist_template_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "checklist"
  DROP CONSTRAINT "checklist_tenant_id_fkey",
  ADD CONSTRAINT "checklist_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

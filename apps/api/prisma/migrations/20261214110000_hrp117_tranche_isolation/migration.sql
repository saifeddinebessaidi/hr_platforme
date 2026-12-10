-- HRP-117 — la convention d'isolation, appliquée aux tranches du barème.
--
-- `schema-conformance.spec.ts` a trouvé deux manquements sur
-- `tranche_multiplicateur`, et il a raison sur les deux :
--
--  • **pas de clé étrangère vers l'entreprise.** La colonne `tenant_id`
--    existait, mais rien ne la rattachait : une tranche orpheline est une
--    ligne que la portée ne sait pas filtrer, et c'est précisément ce que la
--    clé étrangère rend impossible (`HRP-011`).
--  • **une unicité qui ignorait l'entreprise.** `(policy_id, score_min)`
--    suffit en pratique, une politique n'appartenant qu'à une entreprise ;
--    mais la convention veut `(tenant_id, …)` parce qu'une unicité qui ne
--    porte pas l'entreprise est celle qu'on recopie ensuite sur une table
--    où elle manquera vraiment.
--
-- Migration séparée et non correction de la précédente : celle-ci est déjà
-- appliquée, et réécrire une migration posée est le meilleur moyen de faire
-- diverger une base de son historique.

ALTER TABLE "tranche_multiplicateur"
    ADD CONSTRAINT "tranche_multiplicateur_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX IF EXISTS "tranche_multiplicateur_policy_id_score_min_hundredths_key";

CREATE UNIQUE INDEX "tranche_multiplicateur_tenant_id_policy_id_score_min_key"
    ON "tranche_multiplicateur" ("tenant_id", "policy_id", "score_min_hundredths");

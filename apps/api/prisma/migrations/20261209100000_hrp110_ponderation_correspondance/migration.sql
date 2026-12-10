-- HRP-110 — pondérations de la correspondance interne (`CA-3`).
--
-- **Une ligne par entreprise, et son absence est une configuration** : sans
-- ligne, les 50/20/20/10 du produit s'appliquent (`HRP-067`). D'où
-- `tenant_id` en clé primaire : il ne peut pas y avoir deux jeux en vigueur.

CREATE TABLE "ponderation_correspondance" (
    "tenant_id" UUID NOT NULL,
    "required_skills" SMALLINT NOT NULL,
    "desired_skills" SMALLINT NOT NULL,
    "domain_experience" SMALLINT NOT NULL,
    "current_role_seniority" SMALLINT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ponderation_correspondance_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "ponderation_correspondance"
    ADD CONSTRAINT "ponderation_correspondance_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CA-3` — la somme vaut 100 %, en centièmes de pour cent.
--
-- La règle est posée **deux fois**, schéma Zod et base (`HRP-035`,
-- `HRP-076`, `HRP-084`, `HRP-106`) : l'écran n'est pas le seul chemin
-- d'écriture, et un jeu dont la somme ne fait pas cent produirait des scores
-- qu'on ne peut pas expliquer — ce que ce ticket existe pour empêcher.
ALTER TABLE "ponderation_correspondance"
    ADD CONSTRAINT "hrp_ponderation_correspondance_bornes" CHECK (
        "required_skills" BETWEEN 0 AND 10000
        AND "desired_skills" BETWEEN 0 AND 10000
        AND "domain_experience" BETWEEN 0 AND 10000
        AND "current_role_seniority" BETWEEN 0 AND 10000
    );

ALTER TABLE "ponderation_correspondance"
    ADD CONSTRAINT "hrp_ponderation_correspondance_somme" CHECK (
        "required_skills" + "desired_skills" + "domain_experience" + "current_role_seniority"
        = 10000
    );

-- `CA-6` — aucun index à ajouter : `employee_skill` porte déjà
-- `(tenant_id, skill_id, level)` depuis `HRP-105`, qui est exactement la
-- lecture de la correspondance — on filtre par les compétences que le poste
-- exige. En ajouter un second aurait coûté une écriture de plus à chaque
-- déclaration de compétence pour le même plan.

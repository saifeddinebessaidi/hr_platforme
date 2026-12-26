-- L'administrateur accède aux modèles de fiches de poste (retour de test,
-- décembre 2026). Les entreprises déjà créées reçoivent les deux droits ; les
-- nouvelles les tiennent du catalogue.
INSERT INTO "role_permission" ("id", "tenant_id", "role_id", "permission_code")
SELECT gen_random_uuid(), r."tenant_id", r."id", p."code"
FROM "role" r
JOIN "permission" p ON p."code" IN ('postes.modele.consulter', 'postes.modele.configurer')
WHERE r."code" = 'tenant_admin' AND r."is_system" AND r."tenant_id" IS NOT NULL
ON CONFLICT DO NOTHING;

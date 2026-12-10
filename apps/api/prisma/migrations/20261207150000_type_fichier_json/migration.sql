-- Le type JSON entre dans la liste close des types de fichier (HRP-099, `CA-2`).
--
-- `TYPES_FICHIER` le portait déjà côté partagé et `detecterLeType` le
-- reconnaît aux octets ; seule l'énumération PostgreSQL manquait, si bien que
-- le dépôt de l'export échouait à l'écriture et non à la validation.
--
-- `ADD VALUE` ne peut pas tourner dans la même transaction que son usage :
-- il vit donc seul dans sa migration.
ALTER TYPE "file_type" ADD VALUE IF NOT EXISTS 'JSON';

-- Espace d'évaluation du manager (HRP-082, `PERF-REV-001`, `EXI-PER-03`).
--
-- La saisie : un commentaire par critère, les points forts et les axes
-- d'amélioration de la personne, et de quoi refuser une écriture concurrente
-- plutôt que d'en perdre une en silence.

-- Le commentaire vit sur la **réponse**, à côté de la note : c'est le couple
-- qu'on relit à l'entretien, une note sans phrase ne se discutant pas.
ALTER TABLE "evaluation_answer" ADD COLUMN "comment" varchar(2000);

-- Points forts et axes d'amélioration portent sur **la personne et l'année**,
-- pas sur une ligne de la grille : ils vivent donc sur l'évaluation.
ALTER TABLE "evaluation" ADD COLUMN "strengths" varchar(4000);
ALTER TABLE "evaluation" ADD COLUMN "improvements" varchar(4000);

-- ---------------------------------------------------------------------------
-- Version optimiste — CA-8
-- ---------------------------------------------------------------------------
--
-- « Deux onglets ouverts, les deux enregistrent » n'est pas un cas d'école :
-- c'est ce que produit un enregistrement **automatique** toutes les trente
-- secondes. Sans compteur, la seconde écriture écrase la première sans que
-- personne le sache — quarante minutes de rédaction disparaissent, et le seul
-- indice est que le texte a changé tout seul.
--
-- Le compteur est incrémenté à chaque écriture et comparé dans le `WHERE` :
-- l'atomicité vient de la base, pas d'un verrou applicatif (`HRP-062`, même
-- technique, pour la même raison — il n'y a qu'une ligne à protéger).
ALTER TABLE "evaluation" ADD COLUMN "version" integer NOT NULL DEFAULT 0;

-- Une évaluation soumise porte sa date de soumission, et réciproquement :
-- « soumise » sans « quand » ne se défend pas devant une échéance contestée.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_soumission_check"
  CHECK (("status" IN ('SUBMITTED', 'FINALIZED')) = ("submitted_at" IS NOT NULL));

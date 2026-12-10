-- Rappels automatiques aux évaluateurs en retard (HRP-093, `EXI-PER-08`).
--
-- **La nature n'entre pas dans la clé d'unicité.** Celle-ci reste
-- `(entreprise, campagne, évaluateur, jour)`, posée par `HRP-092` : la règle
-- qui compte est « **une** relance par jour, d'où qu'elle vienne ». Écart
-- assumé avec la spécification du ticket, qui voulait
-- `(campagne, manager, type, date)` — la clé d'ici est **plus stricte**,
-- `CA-4` est donc tenu a fortiori, et l'autre aurait autorisé trois
-- courriels le même matin.
--
-- La nature sert à relire ce qui est parti, et à savoir quand la relance
-- d'échéance a eu lieu pour la reprendre trois jours plus tard. Les lignes
-- déjà écrites par `HRP-092` sont des relances manuelles : c'est le défaut.
--
-- **Les seuils vivent sur la campagne** et non sur l'entreprise (`CA-6`,
-- écart assumé) : c'est la campagne qui a une échéance, et deux campagnes de
-- la même entreprise n'ont pas la même urgence — même arbitrage que la
-- politique de finalisation (`HRP-086`).
CREATE TYPE "evaluation_reminder_kind" AS ENUM ('MANUAL', 'OPENING', 'DUE_SOON', 'OVERDUE');

ALTER TABLE "evaluation_reminder"
  ADD COLUMN "kind" "evaluation_reminder_kind" NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "threshold" INTEGER;

-- Un seuil n'a de sens que pour un rappel d'échéance proche, et il se compte
-- en jours avant la clôture : entre zéro et un trimestre. Posé en base parce
-- que la tâche n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-084`).
ALTER TABLE "evaluation_reminder"
  ADD CONSTRAINT "evaluation_reminder_threshold_check"
  CHECK (
    ("kind" = 'DUE_SOON' AND "threshold" IS NOT NULL AND "threshold" BETWEEN 0 AND 90)
    OR ("kind" <> 'DUE_SOON' AND "threshold" IS NULL)
  );

-- La reprise après échéance se lit sur la dernière ligne `OVERDUE` : c'est
-- une requête par campagne et par évaluateur, elle mérite son index.
CREATE INDEX "evaluation_reminder_nature_idx"
  ON "evaluation_reminder" ("tenant_id", "campaign_id", "evaluator_id", "kind", "reminded_on" DESC);

ALTER TABLE "evaluation_campaign"
  ADD COLUMN "reminder_thresholds" INTEGER[] NOT NULL DEFAULT ARRAY[7, 0];

-- Au plus quatre seuils, chacun entre zéro et un trimestre : au-delà ce
-- n'est plus un rappel, c'est du bruit. Le `CHECK` dit en base ce que le
-- schéma de saisie dit déjà (`HRP-035`, `HRP-063`, même règle).
--
-- **Par une fonction immuable et non par une sous-requête** : un `CHECK` ne
-- peut pas contenir de `SELECT`, et borner les éléments d'un tableau en
-- demande un. La fonction est `IMMUTABLE` pour de bon — elle ne lit aucune
-- table — et `STRICT`, la colonne étant `NOT NULL`.
CREATE OR REPLACE FUNCTION hrp_seuils_rappel_valides(seuils integer[])
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  STRICT
AS $$
  SELECT cardinality(seuils) BETWEEN 0 AND 4
     AND NOT EXISTS (
       SELECT 1 FROM unnest(seuils) AS s WHERE s < 0 OR s > 90
     );
$$;

ALTER TABLE "evaluation_campaign"
  ADD CONSTRAINT "evaluation_campaign_reminder_thresholds_check"
  CHECK (hrp_seuils_rappel_valides("reminder_thresholds"));

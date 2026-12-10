-- HRP-066 — Rappels du circuit de congés (`EXI-SOC-05`).
--
-- **L'idempotence vient de la base**, comme les rappels de documents
-- (`HRP-046`) : une clé unique `(entreprise, demande, type de rappel)`, et la
-- tâche *réserve d'abord, envoie ensuite*. L'ordre inverse laisserait deux
-- exécutions simultanées passer entre les mailles, et `CA-6` ne tiendrait
-- plus qu'à la chance.
--
-- **Une ligne par type de rappel et non un drapeau** : relance, urgence et
-- escalade sont indépendantes — une demande posée hier pour demain n'a pas
-- attendu deux jours et doit pourtant être signalée (`CA-5`) —, et un drapeau
-- ne saurait pas dire laquelle est déjà partie.
--
-- **Pas l'index partiel des notifications** (`HRP-028`), qui ne déduplique
-- que tant que la notification n'est pas lue : un valideur qui ouvre sa
-- relance en recevrait une nouvelle le lendemain, et tous les jours suivants.
-- Ce qu'on veut retenir ici n'est pas « non lu », c'est « déjà envoyé ».

CREATE TYPE "leave_reminder_kind" AS ENUM ('RELANCE', 'URGENCE', 'ESCALADE');

CREATE TABLE "leave_request_reminder" (
  "id"         uuid NOT NULL,
  "tenant_id"  uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "kind"       "leave_reminder_kind" NOT NULL,
  "sent_at"    timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "leave_request_reminder_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "leave_request_reminder"
  ADD CONSTRAINT "leave_request_reminder_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `CASCADE` : un rappel n'a aucun sens sans sa demande, et il n'a rien d'un
-- acte métier à conserver — le journal d'audit garde l'escalade, pas ceci.
ALTER TABLE "leave_request_reminder"
  ADD CONSTRAINT "leave_request_reminder_request_id_fkey"
  FOREIGN KEY ("request_id") REFERENCES "leave_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- La clé de `CA-6`, posée **en base** : c'est elle qui tranche, pas une
-- lecture préalable qui laisserait passer deux exécutions simultanées.
-- Le `tenant_id` y figure bien qu'une demande n'appartienne qu'à une
-- entreprise : l'isolation se vérifie, elle ne se déduit pas (`HRP-044`).
CREATE UNIQUE INDEX "leave_request_reminder_unique_idx"
  ON "leave_request_reminder" ("tenant_id", "request_id", "kind");

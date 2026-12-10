-- Soldes de congés : table de mouvements (HRP-058, EXI-CON-02, RG-CON-02).
--
-- **Le solde n'est pas stocké.** `RG-CON-02` donne la formule — disponible =
-- acquis − pris − en attente — et la seule façon de la tenir juste à tout
-- instant est de la dériver de cette table. Un compteur incrémenté dérive au
-- premier bug et ne sait pas dire pourquoi il vaut ce qu'il vaut.
--
-- Trois invariants sont posés ici plutôt que dans le seul code applicatif :
--
--  • le **signe** d'un mouvement suit sa nature — une acquisition négative
--    passerait inaperçue dans un total et rendrait le solde faux sans qu'une
--    ligne ait l'air fautive ;
--  • l'**idempotence** d'une tâche vient d'un index unique sur la période, et
--    non d'un drapeau applicatif que deux exécutions simultanées
--    contourneraient (`HRP-046`) ;
--  • la table est en **ajout seul**, comme le journal d'audit (`HRP-026`) :
--    corriger un solde, c'est ajouter un ajustement motivé, jamais repeindre
--    une ligne qui a déjà servi à autoriser une absence.

CREATE TYPE "leave_movement_nature" AS ENUM (
  'ACQUISITION', 'REPORT', 'PRISE', 'RESERVATION', 'LIBERATION', 'PERTE', 'AJUSTEMENT'
);

CREATE TABLE "leave_balance_movement" (
  "id"                 uuid NOT NULL,
  "tenant_id"          uuid NOT NULL,
  "employee_id"        uuid NOT NULL,
  "leave_type_id"      uuid NOT NULL,
  "nature"             "leave_movement_nature" NOT NULL,
  "quantity_half_days" integer NOT NULL,
  "effective_on"       date NOT NULL,
  "period"             varchar(7),
  "request_id"         uuid,
  "motif"              varchar(500),
  "actor_user_id"      uuid,
  "created_at"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "leave_balance_movement_pkey" PRIMARY KEY ("id"),

  -- Le signe suit la nature. Un mouvement de zéro est refusé partout : il ne
  -- bouge rien et ne fait qu'ajouter du bruit à l'explication du solde.
  CONSTRAINT "leave_balance_movement_signe_check"
    CHECK (
      CASE "nature"
        WHEN 'ACQUISITION' THEN "quantity_half_days" > 0
        WHEN 'REPORT'      THEN "quantity_half_days" > 0
        WHEN 'LIBERATION'  THEN "quantity_half_days" > 0
        WHEN 'PRISE'       THEN "quantity_half_days" < 0
        WHEN 'RESERVATION' THEN "quantity_half_days" < 0
        WHEN 'PERTE'       THEN "quantity_half_days" < 0
        ELSE "quantity_half_days" <> 0
      END
    ),

  -- Un ajustement se motive : c'est le seul mouvement qu'une personne décide
  -- seule, et il doit rester défendable six mois plus tard (CA-4 de `HRP-057`,
  -- DoD de `HRP-058`).
  CONSTRAINT "leave_balance_movement_motif_check"
    CHECK ("nature" <> 'AJUSTEMENT' OR length(btrim(coalesce("motif", ''))) >= 10)
);

ALTER TABLE "leave_balance_movement"
  ADD CONSTRAINT "leave_balance_movement_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "leave_balance_movement"
  ADD CONSTRAINT "leave_balance_movement_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- `Restrict` : un type de congé cité par un mouvement ne se supprime pas, il
-- s'archive (`HRP-056`, CA-4). C'est la table que `citations.ts` décrivait
-- déjà avant qu'elle existe.
ALTER TABLE "leave_balance_movement"
  ADD CONSTRAINT "leave_balance_movement_leave_type_id_fkey"
  FOREIGN KEY ("leave_type_id") REFERENCES "leave_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "leave_balance_movement"
  ADD CONSTRAINT "leave_balance_movement_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "leave_balance_movement_tenant_employee_type_date_idx"
  ON "leave_balance_movement" ("tenant_id", "employee_id", "leave_type_id", "effective_on");

-- L'idempotence des tâches (CA-5) : une acquisition par (dossier, type,
-- nature, période). Index **partiel**, parce qu'un mouvement sans période —
-- une prise, un ajustement — n'a aucune raison d'être unique.
CREATE UNIQUE INDEX "leave_balance_movement_periode_key"
  ON "leave_balance_movement" ("tenant_id", "employee_id", "leave_type_id", "nature", "period")
  WHERE "period" IS NOT NULL;

-- Une ligne ne se réécrit pas.
--
-- Corriger un solde, c'est **ajouter un ajustement motivé** : repeindre une
-- ligne qui a déjà servi à autoriser une absence effacerait la raison pour
-- laquelle cette absence a été accordée. Le déclencheur le tient en base,
-- parce que le service n'est pas le seul chemin d'écriture.
--
-- La **suppression**, elle, n'est pas gardée ici : le seul chemin qui y mène
-- est la suppression du dossier lui-même, en cascade — et ce dossier est déjà
-- ce qui ne se supprime pas (`HRP-036` : un départ archive, il n'efface pas).
-- Un garde-fou de plus bloquerait cette cascade sans rien protéger de neuf.
CREATE OR REPLACE FUNCTION "hrp_leave_balance_movement_ajout_seul"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'leave_balance_movement est en ajout seul : corriger un solde, c''est ajouter un ajustement motivé'
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "leave_balance_movement_ajout_seul_update"
  BEFORE UPDATE ON "leave_balance_movement"
  FOR EACH ROW EXECUTE FUNCTION "hrp_leave_balance_movement_ajout_seul"();

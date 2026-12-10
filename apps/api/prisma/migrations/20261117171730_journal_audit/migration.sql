-- CreateTable
CREATE TABLE "journal_audit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" UUID,
    "actor_roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resource_type" VARCHAR(64) NOT NULL,
    "resource_id" VARCHAR(64),
    "action" VARCHAR(64) NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "sensitive_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" VARCHAR(500),
    "ip_address" VARCHAR(45),
    "trace_id" VARCHAR(64),

    CONSTRAINT "journal_audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "journal_audit_tenant_id_occurred_at_idx" ON "journal_audit"("tenant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "journal_audit_tenant_id_resource_type_resource_id_idx" ON "journal_audit"("tenant_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "journal_audit_tenant_id_actor_user_id_occurred_at_idx" ON "journal_audit"("tenant_id", "actor_user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "journal_audit_tenant_id_action_occurred_at_idx" ON "journal_audit"("tenant_id", "action", "occurred_at");

-- AddForeignKey
ALTER TABLE "journal_audit" ADD CONSTRAINT "journal_audit_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_audit" ADD CONSTRAINT "journal_audit_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Journal en ajout seul — HRP-026, CA-2
--
-- L'absence de route d'écriture et le refus de l'extension Prisma protègent
-- l'application ; ils ne protègent pas la base. Ce déclencheur est le seul
-- niveau qui tienne face à une console `psql` ouverte avec les droits de
-- l'application — c'est-à-dire face au cas qu'un journal d'audit existe
-- précisément pour rendre impossible.
--
-- `UPDATE` est refusé sans condition : rien, jamais, ne corrige une entrée.
-- `DELETE` et `TRUNCATE` ne sont ouverts qu'à la purge de rétention
-- (`HRP-099`), qui doit poser explicitement `hrp.audit_purge` dans sa
-- transaction. Un oubli refuse l'opération ; le réglage retombe de lui-même à
-- la fin de la transaction (`SET LOCAL`).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION journal_audit_ajout_seul() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION
      'journal_audit est en ajout seul : aucune modification n''est permise (HRP-026, CA-2)'
      USING ERRCODE = '42501';
  END IF;

  IF current_setting('hrp.audit_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION
      'journal_audit est en ajout seul : la suppression est réservée à la purge de rétention (HRP-026, CA-2)'
      USING ERRCODE = '42501';
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_audit_ajout_seul_ligne
  BEFORE UPDATE OR DELETE ON "journal_audit"
  FOR EACH ROW EXECUTE FUNCTION journal_audit_ajout_seul();

-- `TRUNCATE` ne déclenche aucun garde-fou ligne à ligne : sans ce second
-- déclencheur, il viderait la table en contournant tout ce qui précède.
CREATE TRIGGER journal_audit_ajout_seul_table
  BEFORE TRUNCATE ON "journal_audit"
  FOR EACH STATEMENT EXECUTE FUNCTION journal_audit_ajout_seul();

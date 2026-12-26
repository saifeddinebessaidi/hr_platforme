-- Un manager cité par un import avant d'être lui-même dans l'entreprise :
-- la référence (matricule ou adresse, en minuscules) attend son arrivée.
ALTER TABLE "employee" ADD COLUMN "pending_manager_ref" VARCHAR(254);

CREATE INDEX "employee_pending_manager_ref_idx"
  ON "employee" ("tenant_id", "pending_manager_ref")
  WHERE "pending_manager_ref" IS NOT NULL;

-- Dès qu'un manager est posé, par quelque chemin que ce soit, plus rien
-- n'attend : sinon un import ancien l'emporterait sur une décision récente.
CREATE FUNCTION hrp_manager_attendu_solde() RETURNS trigger AS $$
BEGIN
  IF NEW."manager_id" IS NOT NULL THEN
    NEW."pending_manager_ref" := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER employee_manager_attendu_solde
  BEFORE INSERT OR UPDATE OF "manager_id", "pending_manager_ref" ON "employee"
  FOR EACH ROW EXECUTE FUNCTION hrp_manager_attendu_solde();

-- HRP-088, `CA-5` — une évaluation peut n'avoir **aucun** évaluateur.
--
-- `HRP-078` avait posé un déclencheur qui rebouche le trou de la clé
-- étrangère : celle-ci ne dit rien du `tenant_id` de la ligne visée, et
-- l'évalué comme l'évaluateur doivent appartenir à l'entreprise de
-- l'évaluation (même trou que `HRP-036` avait bouché pour le lien manager).
--
-- Il comparait `tenant_id` à celui de l'évaluateur sans se demander s'il y en
-- avait un. Or `NULL IS DISTINCT FROM <uuid>` est **vrai** : depuis que la
-- colonne est nullable, une évaluation dont le manager vient d'être retiré
-- était refusée comme « appartenant à une autre entreprise », c'est-à-dire
-- pour une raison qui n'avait rien à voir.
--
-- Le cas est ajouté **explicitement** plutôt que par un `COALESCE` qui aurait
-- fait passer l'absence pour une égalité : « il n'y a personne » et « c'est
-- la bonne personne » sont deux situations, et le déclencheur doit continuer
-- de refuser la seconde quand elle est fausse.
CREATE OR REPLACE FUNCTION "hrp_evaluation_meme_entreprise"() RETURNS trigger AS $$
DECLARE
  tenant_evalue uuid;
  tenant_evaluateur uuid;
BEGIN
  SELECT "tenant_id" INTO tenant_evalue FROM "employee" WHERE "id" = NEW."employee_id";

  IF tenant_evalue IS DISTINCT FROM NEW."tenant_id" THEN
    RAISE EXCEPTION 'evaluation : évalué et évaluateur appartiennent à une autre entreprise'
      USING ERRCODE = '23514';
  END IF;

  -- `CA-5` — sans évaluateur, il n'y a personne dont vérifier l'entreprise.
  IF NEW."evaluator_id" IS NOT NULL THEN
    SELECT "tenant_id" INTO tenant_evaluateur FROM "employee" WHERE "id" = NEW."evaluator_id";

    IF tenant_evaluateur IS DISTINCT FROM NEW."tenant_id" THEN
      RAISE EXCEPTION 'evaluation : évalué et évaluateur appartiennent à une autre entreprise'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

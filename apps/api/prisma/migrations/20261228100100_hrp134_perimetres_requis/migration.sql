-- HRP-134 — `cardinality(NULL)` vaut `NULL`, et un `CHECK` qui vaut `NULL`
-- passe (`HRP-075`, `HRP-120`, même piège) : un jeton sans aucun périmètre
-- aurait traversé `jeton_service_perimetres_chk`. Corrigé par une migration
-- séparée plutôt qu'en réécrivant celle qui vient d'être appliquée (`HRP-117`).
ALTER TABLE "jeton_service"
  ADD CONSTRAINT "jeton_service_perimetres_requis_chk" CHECK ("scopes" IS NOT NULL);

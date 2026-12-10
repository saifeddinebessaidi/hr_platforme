-- HRP-085 — `RG-EVA-02` : personne ne saisit l'évaluation qui le concerne.
--
-- La règle est posée **deux fois**, comme la séparation du demandeur et du
-- valideur l'est pour les congés (`HRP-063`) : en fonction pure
-- (`verdictEvaluateur`) pour que le refus s'explique, et **ici** parce que
-- l'écran n'est pas le seul chemin d'écriture — une séparation des rôles qui
-- ne tient que dans une couche applicative n'en est pas une.
--
-- Une contrainte `CHECK` et non un déclencheur : la condition ne regarde que
-- la ligne écrite, et un `CHECK` se lit dans le schéma.
--
-- Elle ne devrait jamais jouer : un dossier ne peut pas être son propre
-- manager (`HRP-037` refuse la boucle de longueur un) et l'évaluateur est
-- figé depuis ce lien au lancement (`HRP-078`). « Ne devrait jamais » est
-- précisément ce qu'une contrainte dit mieux qu'un commentaire.
ALTER TABLE "evaluation"
  ADD CONSTRAINT "evaluation_evaluateur_distinct_check"
  CHECK ("evaluator_id" <> "employee_id");

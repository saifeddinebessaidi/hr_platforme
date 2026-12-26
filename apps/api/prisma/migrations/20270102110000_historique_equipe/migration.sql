-- Un changement d'équipe entre à l'historique professionnel, comme un
-- changement de département : sans type à lui, un changement daté de
-- l'avenir n'aurait eu nulle part où attendre.
ALTER TYPE "employee_change_type" ADD VALUE IF NOT EXISTS 'EQUIPE' AFTER 'DEPARTEMENT';

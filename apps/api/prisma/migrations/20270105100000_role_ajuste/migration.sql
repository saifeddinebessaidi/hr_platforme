-- Les rôles fournis (Responsable RH, Manager…) deviennent ajustables par
-- l'entreprise : un réalignement sur le catalogue laisse ceux-là tranquilles.
ALTER TABLE "role" ADD COLUMN "is_customized" BOOLEAN NOT NULL DEFAULT false;

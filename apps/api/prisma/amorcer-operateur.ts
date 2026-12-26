import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { ALL_PERMISSIONS, SENSITIVE_PERMISSIONS, permissionDomain } from '@hrp/shared';
import { PrismaClient } from '../src/generated/prisma/client';
import '../src/config/dotenv';
import {
  ARGON2_OPTIONS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../src/auth/password.service';
import { PERMISSION_LABELS } from '../src/authz/permission-labels';
import { runWithoutTenant } from '../src/common/tenant/tenant-context';

/**
 * Amorçage d'une base **sans démonstration** : le catalogue de permissions et
 * le compte opérateur, rien d'autre.
 *
 * Le seed refuse ses comptes hors développement — leurs mots de passe sont
 * publics (`ACCES-LOCAL.md`). Une base neuve n'a donc ni opérateur pour ouvrir
 * la console, ni catalogue pour que la création d'une entreprise y rattache ses
 * rôles système. Le mot de passe vient de l'environnement, jamais du code, et
 * n'est jamais affiché. Rejouable : un compte existant reçoit le nouveau mot de
 * passe, ce qui en fait aussi la procédure de changement.
 *
 *   DATABASE_URL=… OPERATEUR_EMAIL=… OPERATEUR_MOT_DE_PASSE=… \
 *     pnpm --filter @hrp/api db:amorcer-operateur
 */
async function main(): Promise<void> {
  const cible = exiger('DATABASE_URL');
  const email = exiger('OPERATEUR_EMAIL').trim().toLowerCase();
  const motDePasse = exiger('OPERATEUR_MOT_DE_PASSE');

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('OPERATEUR_EMAIL n’est pas une adresse valide.');
  }
  if (motDePasse.length < PASSWORD_MIN_LENGTH || motDePasse.length > PASSWORD_MAX_LENGTH) {
    throw new Error(
      `OPERATEUR_MOT_DE_PASSE doit compter de ${PASSWORD_MIN_LENGTH} à ${PASSWORD_MAX_LENGTH} caractères.`,
    );
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: cible }) });
  try {
    const passwordHash = await hash(motDePasse, ARGON2_OPTIONS);
    const sensibles = new Set<string>(SENSITIVE_PERMISSIONS);

    const cree = await runWithoutTenant('amorçage du compte opérateur', async () => {
      for (const code of ALL_PERMISSIONS) {
        const ligne = {
          domain: permissionDomain(code),
          label: PERMISSION_LABELS[code],
          sensitive: sensibles.has(code),
        };
        await prisma.permission.upsert({
          where: { code },
          create: { code, ...ligne },
          update: ligne,
        });
      }

      // `findFirst` et non `upsert` : la clé `(tenant_id, email)` ne sait pas
      // viser un tenant nul (`tenant_id = NULL` ne vaut jamais vrai).
      const existant = await prisma.user.findFirst({
        where: { tenantId: null, email },
        select: { id: true },
      });
      if (existant) {
        await prisma.user.update({
          where: { id: existant.id },
          data: { passwordHash, status: 'ACTIVE' },
        });
        // Les sessions ouvertes avec l'ancien mot de passe tombent.
        await prisma.session.deleteMany({ where: { userId: existant.id } });
        return false;
      }
      await prisma.user.create({
        data: { tenantId: null, email, passwordHash, status: 'ACTIVE' },
      });
      return true;
    });

    console.log(
      `\n✓ Catalogue de permissions : ${ALL_PERMISSIONS.length} entrée(s).` +
        `\n✓ Opérateur ${email} : ${cree ? 'créé' : 'mot de passe remplacé, sessions fermées'}.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

function exiger(nom: string): string {
  const valeur = process.env[nom];
  if (!valeur) throw new Error(`${nom} est absente.`);
  return valeur;
}

main().catch((error: unknown) => {
  process.stderr.write(`\n✖ Amorçage interrompu : ${(error as Error).message}\n\n`);
  process.exit(1);
});

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import '../src/config/dotenv';
import { runWithoutTenant } from '../src/common/tenant/tenant-context';
import { fragments } from './seed/fragments';
import { runSeed } from './seed/runner';

async function main(): Promise<void> {
  const target = process.env['DATABASE_URL'];
  if (!target) {
    throw new Error('DATABASE_URL est absente : impossible de savoir quelle base peupler.');
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target }) });
  try {
    // Le seed écrit dans plusieurs entreprises : il est transverse par nature.
    // L'exemption est donc déclarée et motivée, jamais implicite (HRP-011, CA-4).
    const report = await runWithoutTenant('amorçage du jeu de démonstration', () =>
      runSeed(prisma, fragments),
    );
    console.log(
      `\n✓ Seed terminé — ${report.applied.length} fragment(s) appliqué(s), ` +
        `${report.skipped.length} inchangé(s).`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`\n✖ Seed interrompu : ${(error as Error).message}\n\n`);
  process.exit(1);
});

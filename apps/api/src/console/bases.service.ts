import { Injectable } from '@nestjs/common';
import { comparerMigrations, type SuiviBase, type SuiviBases } from '@hrp/shared';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

const MOTIF_EXEMPTION = 'console opérateur : suivi des bases et de leurs migrations (HRP-136)';

/**
 * Tableau de suivi des bases (`HRP-136`, `CA-2`).
 *
 * **Dérivé, jamais stocké** (`HRP-038`) : la version d'une base est ce que
 * porte sa table `_prisma_migrations`, relue à la vérification, et non une
 * colonne qu'un script aurait pu oublier de tenir. La console ne lit aucune
 * ligne RH : des noms de migration et des comptes d'entreprises.
 */
@Injectable()
export class BasesConsoleService {
  constructor(private readonly prisma: PrismaService) {}

  async suivi(): Promise<SuiviBases> {
    const attendues = this.prisma.bases.migrationsAttendues;

    // Base partagée : lue sans épinglage ni entreprise ouverte, elle est la
    // base par défaut du routeur.
    const [appliquees, partagees] = await runWithoutTenant(MOTIF_EXEMPTION, async () => {
      const lignes = await this.prisma.db.$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      const compte = await this.prisma.db.tenant.count({ where: { hostingMode: 'SHARED' } });
      return [lignes.map((ligne) => ligne.migration_name), compte] as const;
    });
    const comparaison = comparerMigrations(attendues, appliquees);

    const partagee: SuiviBase = {
      cle: null,
      etat: comparaison.etat,
      entreprises: partagees,
      migrationsAttendues: attendues.length,
      migrationsAppliquees: appliquees.length,
      derniereMigration: [...appliquees].sort().at(-1) ?? null,
      manquantes: comparaison.manquantes,
      inconnues: comparaison.inconnues,
      verifieeLe: new Date().toISOString(),
    };

    const parBase = this.prisma.bases.entreprisesParBase();
    const dediees = this.prisma.bases.etatsConnus().map((etat): SuiviBase => ({
      cle: etat.cle,
      etat: etat.etat,
      entreprises: parBase.get(etat.cle) ?? 0,
      migrationsAttendues: attendues.length,
      migrationsAppliquees: etat.appliquees.length,
      derniereMigration: [...etat.appliquees].sort().at(-1) ?? null,
      manquantes: etat.comparaison?.manquantes ?? [],
      inconnues: etat.comparaison?.inconnues ?? [],
      verifieeLe: etat.verifieeLe.toISOString(),
    }));

    return { versionAttendue: attendues.at(-1) ?? null, bases: [partagee, ...dediees] };
  }

  /**
   * Revérifie toutes les bases maintenant, sans attendre la fraîcheur du
   * registre : c'est le geste qui suit une migration appliquée à la main, et
   * qui remet une base en service (`CA-3`) sans redémarrer l'application.
   */
  async verifier(): Promise<SuiviBases> {
    await this.prisma.bases.charger();
    return this.suivi();
  }
}

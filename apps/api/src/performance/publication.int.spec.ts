import { Test, type TestingModule } from '@nestjs/testing';
import { PONDERATION_TOTALE, REFUS_MODELE, type CritereInput } from '@hrp/shared';
import { AppModule } from '../app.module';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * `RG-EVA-03` à la publication (HRP-076, `CA-EVA-03`, `TST-015`).
 *
 * `TST-015` reproduit par appel direct : une grille à 95 % se publie-t-elle ?
 * Non — et le refus doit **dire le total obtenu et l'écart**, faute de quoi
 * il faudrait recompter à la main une grille de douze critères.
 *
 * Ce qui s'y vérifie aussi, et qui est l'autre moitié du ticket : la même
 * grille à 95 % **s'enregistre** sans difficulté. La règle ne gêne pas la
 * construction, elle garde la sortie.
 */
describe('Publication d’un modèle — RG-EVA-03', () => {
  let moduleDeTest: TestingModule;
  let prisma: PrismaService;
  let modeles: ModeleEvaluationService;

  const ECHELLE = { minimum: 1, maximum: 5, pas: 'ENTIER' as const };

  const criteres = (poids: readonly number[]): CritereInput[] =>
    poids.map((ponderation, index) => ({
      libelle: `Critère ${String(index)}`,
      ponderation,
      ordre: index,
      obligatoire: true,
    }));

  /** Crée un brouillon avec ces poids, sans rien exiger de leur somme. */
  const brouillon = (poids: readonly number[], nom = 'Grille') =>
    runWithTenant(TENANT_A, () =>
      modeles.creer({ nom, echelle: ECHELLE, criteres: criteres(poids) }),
    );

  const publier = (id: string) => runWithTenant(TENANT_A, () => modeles.publier(id));

  beforeAll(async () => {
    moduleDeTest = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleDeTest.get(PrismaService);
    modeles = moduleDeTest.get(ModeleEvaluationService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    // Aucune application Nest n'est montée ici : c'est donc au module de
    // fermer ce qu'il a ouvert, faute de quoi la connexion Prisma survit à
    // la suite et Jest attend un handle qui ne se libère jamais.
    await moduleDeTest.close();
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluationCriterion.deleteMany({});
      const tous = await prisma.db.evaluationTemplate.findMany({
        select: { id: true },
        orderBy: { version: 'desc' },
      });
      for (const modele of tous) {
        await prisma.db.evaluationTemplate.delete({ where: { id: modele.id } });
      }
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — TST-015
  // -------------------------------------------------------------------------

  it('refuse la publication d’une grille à 95 %, en disant le total et l’écart — CA-1, TST-015', async () => {
    const modele = await brouillon([9500]);

    // **422 et non 409** : ici la saisie *est* en cause — c'est la grille
    // qu'il faut corriger, pas la situation qui s'y oppose.
    await expect(publier(modele.id)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: [
        {
          field: 'criteres',
          rule: REFUS_MODELE.PONDERATIONS_HORS_CENT,
          params: { total: 9500, ecart: -500, attendu: PONDERATION_TOTALE },
        },
      ],
    });

    // Et le modèle n'a pas bougé : un refus ne publie pas à moitié.
    const relu = await runWithTenant(TENANT_A, () => modeles.lire(modele.id));
    expect(relu.statut).toBe('BROUILLON');
  });

  it('enregistre pourtant cette même grille sans broncher — CA-2', async () => {
    // La règle ne gêne pas la construction, elle garde la sortie.
    const modele = await brouillon([4000], 'En cours d’écriture');
    expect(modele.statut).toBe('BROUILLON');
    expect(modele.criteres).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // CA-3 et CA-4 — le cas des trois tiers
  // -------------------------------------------------------------------------

  it('publie 33,33 / 33,33 / 33,34 — CA-3', async () => {
    const modele = await brouillon([3333, 3333, 3334]);

    const publie = await publier(modele.id);
    expect(publie.statut).toBe('PUBLIE');
  });

  it('refuse 33,33 / 33,33 / 33,33, qui vaut 99,99 % — CA-4', async () => {
    const modele = await brouillon([3333, 3333, 3333]);

    await expect(publier(modele.id)).rejects.toMatchObject({
      details: [{ params: { total: 9999, ecart: -1 } }],
    });
  });

  it('refuse un centième de trop', async () => {
    const modele = await brouillon([3334, 3333, 3334]);

    await expect(publier(modele.id)).rejects.toMatchObject({
      details: [{ params: { total: 10_001, ecart: 1 } }],
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la grille vide
  // -------------------------------------------------------------------------

  it('refuse une grille sans critère, et le dit autrement — CA-5', async () => {
    const modele = await brouillon([]);

    // « Aucun critère » et « il manque 5 % » n'appellent pas la même
    // correction : un message unique ferait chercher une erreur d'arrondi
    // devant une liste vide.
    await expect(publier(modele.id)).rejects.toMatchObject({
      details: [{ rule: REFUS_MODELE.AUCUN_CRITERE }],
    });
  });

  it('publie une grille complétée après coup', async () => {
    const modele = await brouillon([4000]);
    await expect(publier(modele.id)).rejects.toThrow();

    await runWithTenant(TENANT_A, () =>
      modeles.modifier(modele.id, { criteres: criteres([4000, 2500, 2000, 1500]) }),
    );

    expect((await publier(modele.id)).statut).toBe('PUBLIE');
  });
});

import { Test, type TestingModule } from '@nestjs/testing';
import { PONDERATION_TOTALE, REFUS_MODELE, type ModeleFiche } from '@hrp/shared';
import { AppModule } from '../app.module';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ModeleEvaluationService } from './modele.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Modèles d'évaluation (HRP-075, `RG-EVA-03`, `CA-1`, `CA-2`, `CA-4`, `CA-6`).
 *
 * Pas d'endpoint : ils arrivent avec l'écran `PERF-MOD-001` (`HRP-077`). Ce
 * qui s'éprouve ici est ce que la base et le service tiennent — et en
 * particulier **l'immuabilité d'un modèle en service**, qui est le cœur du
 * ticket.
 *
 * La table des campagnes était **figurante** jusqu'à `HRP-078`, pour que
 * `CA-1` soit vérifié plutôt que promis — une règle d'immuabilité qu'on n'a
 * jamais vue refuser n'est qu'une intention. `HRP-078` l'a livrée pour de
 * bon : la figurante a disparu, et les mêmes tests valent sans avoir changé
 * d'un mot.
 */
describe('Modèles d’évaluation', () => {
  let moduleDeTest: TestingModule;
  let prisma: PrismaService;
  let modeles: ModeleEvaluationService;

  const ECHELLE = { minimum: 1, maximum: 5, pas: 'ENTIER' as const };

  const criteres = (poids: readonly number[]) =>
    poids.map((ponderation, index) => ({
      libelle: `Critère ${String(index)}`,
      ponderation,
      ordre: index,
      obligatoire: true,
    }));

  const creer = (nom = 'Entretien annuel 2027') =>
    runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom,
        echelle: ECHELLE,
        criteres: criteres([4000, 2500, 2000, 1500]),
      }),
    );

  /** Lance une campagne sur ce modèle (`HRP-078`). */
  const lancerUneCampagne = (modeleId: string) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.evaluationCampaign.create({
        data: {
          tenantId: TENANT_A,
          name: 'Campagne témoin',
          templateId: modeleId,
          status: 'LAUNCHED',
          launchedAt: new Date(),
          periodStart: new Date('2027-01-01T00:00:00.000Z'),
          periodEnd: new Date('2027-12-31T00:00:00.000Z'),
          opensOn: new Date('2028-01-05T00:00:00.000Z'),
          closesOn: new Date('2028-01-31T00:00:00.000Z'),
        },
      }),
    );

  /** Vide les modèles, de la version la plus récente à la première. */
  const viderLesModeles = () =>
    runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluationCriterion.deleteMany({});
      const tous = await prisma.db.evaluationTemplate.findMany({
        select: { id: true },
        orderBy: { version: 'desc' },
      });
      for (const modele of tous) {
        await prisma.db.evaluationTemplate.delete({ where: { id: modele.id } });
      }
    });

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
    await runWithoutTenant('réamorçage (test)', () => prisma.db.evaluationCampaign.deleteMany({}));
    await viderLeJournalDAudit(prisma);
    await viderLesModeles();
  });

  // -------------------------------------------------------------------------
  // Création et CA-5
  // -------------------------------------------------------------------------

  it('naît en brouillon, avec ses critères pondérés — CA-5', async () => {
    const modele = await creer();

    expect(modele.statut).toBe('BROUILLON');
    expect(modele.version).toBe(1);
    expect(modele.parentId).toBeNull();
    expect(modele.criteres.map((critere) => critere.ponderation)).toEqual([4000, 2500, 2000, 1500]);
    expect(modele.criteres[0]?.obligatoire).toBe(true);
    expect(modele.utilise).toBe(false);
  });

  it('accepte un brouillon à 95 % : la règle se joue à la publication — HRP-076', async () => {
    const brouillon = await runWithTenant(TENANT_A, () =>
      modeles.creer({ nom: 'Bancal', echelle: ECHELLE, criteres: criteres([9500]) }),
    );

    expect(brouillon.statut).toBe('BROUILLON');
  });

  it('consigne la création au journal', async () => {
    const modele = await creer();

    const entrees = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceType: AUDIT_RESOURCES.MODELE_EVALUATION, resourceId: modele.id },
      }),
    );
    expect(entrees.map((entree) => entree.action)).toEqual([AUDIT_ACTIONS.CREER]);
  });

  // -------------------------------------------------------------------------
  // CA-4 — le brouillon se modifie
  // -------------------------------------------------------------------------

  it('modifie un brouillon sans créer de version — CA-4', async () => {
    const modele = await creer();

    const apres = await runWithTenant(TENANT_A, () =>
      modeles.modifier(modele.id, { nom: 'Entretien annuel 2027 — corrigé' }),
    );

    expect(apres.id).toBe(modele.id);
    expect(apres.version).toBe(1);
    expect(apres.nom).toBe('Entretien annuel 2027 — corrigé');
  });

  it('remplace les critères en bloc', async () => {
    const modele = await creer();

    const apres = await runWithTenant(TENANT_A, () =>
      modeles.modifier(modele.id, { criteres: criteres([5000, 5000]) }),
    );

    expect(apres.criteres).toHaveLength(2);
    expect(apres.criteres.map((critere) => critere.ponderation)).toEqual([5000, 5000]);
  });

  it('laisse modifier un modèle publié que personne n’utilise', async () => {
    // Ce n'est pas la publication qui fige, c'est l'usage.
    const modele = await creer();
    await runWithTenant(TENANT_A, () => modeles.publier(modele.id));

    const apres = await runWithTenant(TENANT_A, () =>
      modeles.modifier(modele.id, { nom: 'Toujours modifiable' }),
    );
    expect(apres.nom).toBe('Toujours modifiable');
  });

  // -------------------------------------------------------------------------
  // CA-1 — le modèle en service se fige
  // -------------------------------------------------------------------------

  it('refuse la modification d’un modèle servant une campagne lancée — CA-1', async () => {
    const modele = await creer();
    await runWithTenant(TENANT_A, () => modeles.publier(modele.id));
    await lancerUneCampagne(modele.id);

    expect(await runWithTenant(TENANT_A, () => modeles.estUtilise(modele.id))).toBe(true);

    // **409 et non 422** : la saisie est bien formée, c'est la situation qui
    // s'y oppose.
    await expect(
      runWithTenant(TENANT_A, () => modeles.modifier(modele.id, { nom: 'Trop tard' })),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: [{ rule: REFUS_MODELE.MODELE_UTILISE }],
    });
  });

  it('refuse aussi par la base, l’écran n’étant pas le seul chemin', async () => {
    const modele = await creer();
    await lancerUneCampagne(modele.id);

    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.$executeRawUnsafe(
          'UPDATE "evaluation_template" SET "name" = $1 WHERE "id" = $2::uuid',
          'Par la bande',
          modele.id,
        ),
      ),
    ).rejects.toThrow(/modele-utilise/);
  });

  it('refuse de toucher aux critères d’un modèle en service', async () => {
    const modele = await creer();
    await lancerUneCampagne(modele.id);

    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.$executeRawUnsafe(
          'UPDATE "evaluation_criterion" SET "weight" = 10000 WHERE "template_id" = $1::uuid',
          modele.id,
        ),
      ),
    ).rejects.toThrow(/modele-utilise/);
  });

  it('laisse archiver un modèle en service', async () => {
    // Retirer une grille du service ne réécrit aucune évaluation passée ;
    // l'interdire enfermerait l'entreprise dans sa première grille.
    const modele = await creer();
    await lancerUneCampagne(modele.id);

    const archive = await runWithTenant(TENANT_A, () => modeles.archiver(modele.id));
    expect(archive.statut).toBe('ARCHIVE');
  });

  it('refuse de modifier un modèle archivé, et le dit autrement', async () => {
    const modele = await creer();
    await runWithTenant(TENANT_A, () => modeles.archiver(modele.id));

    await expect(
      runWithTenant(TENANT_A, () => modeles.modifier(modele.id, { nom: 'Rouvert' })),
    ).rejects.toMatchObject({ details: [{ rule: REFUS_MODELE.MODELE_ARCHIVE }] });
  });

  // -------------------------------------------------------------------------
  // CA-2 — la nouvelle version
  // -------------------------------------------------------------------------

  it('crée une version indépendante — CA-2', async () => {
    const premiere = await creer();
    await runWithTenant(TENANT_A, () => modeles.publier(premiere.id));
    await lancerUneCampagne(premiere.id);

    const seconde = await runWithTenant(TENANT_A, () => modeles.nouvelleVersion(premiere.id));

    expect(seconde.id).not.toBe(premiere.id);
    expect(seconde.version).toBe(2);
    expect(seconde.parentId).toBe(premiere.id);
    expect(seconde.statut).toBe('BROUILLON');
    expect(seconde.criteres.map((critere) => critere.ponderation)).toEqual([
      4000, 2500, 2000, 1500,
    ]);

    // La première n'a pas bougé : l'évaluation qui s'y rattache reste lisible.
    const relue = await runWithTenant(TENANT_A, () => modeles.lire(premiere.id));
    expect(relue.version).toBe(1);
    expect(relue.statut).toBe('PUBLIE');
    expect(relue.utilise).toBe(true);
  });

  it('écrire dans la nouvelle version ne touche pas l’ancienne', async () => {
    const premiere = await creer();
    await lancerUneCampagne(premiere.id);
    const seconde = await runWithTenant(TENANT_A, () => modeles.nouvelleVersion(premiere.id));

    await runWithTenant(TENANT_A, () =>
      modeles.modifier(seconde.id, { criteres: criteres([PONDERATION_TOTALE]) }),
    );

    const ancienne = await runWithTenant(TENANT_A, () => modeles.lire(premiere.id));
    expect(ancienne.criteres).toHaveLength(4);
  });

  it('numérote la version suivante sur la lignée, pas sur le modèle d’origine', async () => {
    const premiere = await creer();
    await lancerUneCampagne(premiere.id);
    const seconde = await runWithTenant(TENANT_A, () => modeles.nouvelleVersion(premiere.id));
    await lancerUneCampagne(seconde.id);
    const troisieme = await runWithTenant(TENANT_A, () => modeles.nouvelleVersion(seconde.id));

    expect(troisieme.version).toBe(3);
    // La lignée garde une racine unique : versionner la v2 ne crée pas une
    // branche parallèle.
    expect(troisieme.parentId).toBe(premiere.id);
  });

  // -------------------------------------------------------------------------
  // CA-6 — la duplication
  // -------------------------------------------------------------------------

  it('duplique en brouillon, dans une lignée neuve — CA-6', async () => {
    const source = await creer();
    await runWithTenant(TENANT_A, () => modeles.publier(source.id));

    const copie = await runWithTenant(TENANT_A, () =>
      modeles.dupliquer(source.id, 'Période d’essai'),
    );

    expect(copie.statut).toBe('BROUILLON');
    expect(copie.version).toBe(1);
    // Une **lignée neuve** : la copie n'est pas la version 2 de la source,
    // sinon l'historique mentirait.
    expect(copie.parentId).toBeNull();
    expect(copie.nom).toBe('Période d’essai');
    expect(copie.echelle).toEqual(source.echelle);
    expect(copie.criteres.map((critere) => critere.libelle)).toEqual(
      source.criteres.map((critere) => critere.libelle),
    );
  });

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  it('ne voit pas le modèle d’une autre entreprise', async () => {
    const modele = await creer();

    const vus = await runWithTenant(TENANT_B, () => modeles.lister(true));
    expect(vus.map((autre: ModeleFiche) => autre.id)).not.toContain(modele.id);
  });
});

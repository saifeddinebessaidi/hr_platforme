import { Test } from '@nestjs/testing';
import { ROLES, SCOPES, type ApercuExportOrganigramme } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AuthService } from '../../auth/auth.service';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { AuditService } from '../../common/audit/audit.service';
import {
  LIMITE_DEBIT_METADATA,
  SEAU_EXPORT,
  type LimiteDebit,
} from '../../common/rate-limit/limite-debit.decorator';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../../test/db';
import { OrganigrammeController } from '../organigramme.controller';
import { chainePdf } from './pdf';

/**
 * Export de l'organigramme, par l'API (`HRP-128`).
 *
 *  • `CA-4` / `TST-027` — sans la permission d'export : 403, et la tentative
 *    part au journal, la permission étant sensible ;
 *  • `CA-5` — un exportateur porté sur un département n'exporte que lui :
 *    la portée de la permission déclarée est la seule à décider ;
 *  • `CA-8` — les partis sont absents du fichier comme de la vue ;
 *  • `CA-7` — la trace porte acteur, périmètre et nombre de personnes, et
 *    elle est écrite **avant** l'envoi : sans elle, aucun fichier ne sort ;
 *  • `CA-3` — l'aperçu compte par la même fonction que le fichier, sur un
 *    chemin sans segment `export`.
 */
describe('HRP-128 — export de l’organigramme', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieRhProduit = '';
  let cookieSalarie = '';
  let compteRh = '';

  let site = '';
  let depDirection = '';
  let depProduit = '';
  let dg = '';
  let chefProduit = '';
  let dossierParti = '';

  /** Lit un corps binaire tel quel : supertest ne tamponne pas un PDF de lui-même. */
  const binaire = (requete: request.Test): request.Test =>
    requete.buffer(true).parse((flux, rappel) => {
      const morceaux: Buffer[] = [];
      flux.on('data', (morceau: Buffer) => morceaux.push(morceau));
      flux.on('end', () => rappel(null, Buffer.concat(morceaux)));
    });

  const exporter = (cookie: string, parametres: string) =>
    binaire(
      request(app.getHttpServer())
        .get(url(`/organigramme/export?${parametres}`))
        .set('Cookie', cookie),
    );

  const apercu = (cookie: string, parametres: string) =>
    request(app.getHttpServer())
      .get(url(`/organigramme/apercu-export?${parametres}`))
      .set('Cookie', cookie);

  /** Le texte de toutes les pages d'un PDF, flux décompressés. */
  const textePdf = (fichier: Buffer): string => {
    const brut = fichier.toString('latin1');
    const flux: string[] = [];
    const motif = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/gu;
    for (let m = motif.exec(brut); m !== null; m = motif.exec(brut)) {
      const debut = m.index + m[0].length;
      flux.push(inflateSync(fichier.subarray(debut, debut + Number(m[1]))).toString('latin1'));
    }
    return flux.join('\n');
  };

  const journal = async (action: string, ressource: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: ressource },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  let matricule = 0;
  const dossier = (
    prenom: string,
    nom: string,
    departementId: string,
    managerId: string | null,
    statut: 'ACTIVE' | 'LEFT' = 'ACTIVE',
  ): Promise<string> =>
    runWithTenant(TENANT_A, async () => {
      matricule += 1;
      const numero = `E-${String(matricule).padStart(3, '0')}`;
      const cree = await prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: numero,
          firstName: prenom,
          lastName: nom,
          workEmail: `${numero.toLowerCase()}@a.tn`,
          jobTitle: 'Poste (titre)',
          siteId: site,
          departmentId: departementId,
          status: statut,
          hireDate: new Date('2024-01-01T00:00:00.000Z'),
          ...(statut === 'LEFT' ? { departureDate: new Date('2026-01-31T00:00:00.000Z') } : {}),
          ...(managerId !== null ? { managerId } : {}),
        },
        select: { id: true },
      });
      return cree.id;
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    await runWithTenant(TENANT_A, async () => {
      site = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Tunis',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      const departement = async (code: string, nom: string) =>
        (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code, name: nom },
            select: { id: true },
          })
        ).id;
      depDirection = await departement('DIR', 'Direction');
      depProduit = await departement('PROD', 'Produit');
    });

    /*
     * La direction et ses deux branches :
     *
     *   Dalila Gharbi (Direction)
     *   ├── Chiraz Produit (Produit)
     *   │   ├── Amel Arfaoui (Produit)
     *   │   ├── Béchir Ben Ali (Produit)
     *   │   └── Paul Parti (Produit) — parti
     *   └── Fares Finance (Direction)
     */
    dg = await dossier('Dalila', 'Gharbi', depDirection, null);
    chefProduit = await dossier('Chiraz', 'Produit', depProduit, dg);
    await dossier('Amel', 'Arfaoui', depProduit, chefProduit);
    await dossier('Béchir', 'Ben Ali', depProduit, chefProduit);
    dossierParti = await dossier('Paul', 'Parti', depProduit, chefProduit, 'LEFT');
    await dossier('Fares', 'Finance', depDirection, dg);

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    compteRh = await compte('rh@a.tn');
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER));
    cookieRh = await cookie(compteRh);

    // Le même rôle, porté sur le seul département Produit (`HRP-098`).
    const compteRhProduit = await compte('rh-produit@a.tn');
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(
        compteRhProduit,
        ROLES.HR_MANAGER,
        SCOPES.DEPARTEMENT,
        depProduit,
      ),
    );
    cookieRhProduit = await cookie(compteRhProduit);

    // Un salarié ordinaire : il lit l'organigramme, il ne l'exporte pas.
    cookieSalarie = await cookie(await compte('salarie@a.tn'));
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------

  it('CA-4 / TST-027 — sans la permission : 403, et la tentative est consignée', async () => {
    const avant = (await journal(AUDIT_ACTIONS.ACCES_REFUSE, AUDIT_RESOURCES.ENDPOINT)).length;

    const res = await request(app.getHttpServer())
      .get(url('/organigramme/export?format=PDF'))
      .set('Cookie', cookieSalarie);
    expect(res.status).toBe(403);

    const refus = await journal(AUDIT_ACTIONS.ACCES_REFUSE, AUDIT_RESOURCES.ENDPOINT);
    expect(refus).toHaveLength(avant + 1);
    expect(refus.at(-1)?.reason).toContain('organisation.organigramme.exporter');

    // L'aperçu porte la même permission : il dit combien de personnes sortiraient.
    expect((await apercu(cookieSalarie, 'format=PDF')).status).toBe(403);
  });

  it('sans session : 401', async () => {
    const res = await request(app.getHttpServer()).get(url('/organigramme/export?format=PDF'));
    expect(res.status).toBe(401);
  });

  it('CA-1, CA-7, CA-8 — l’arbre complet en PDF, daté, sans les partis, tracé avec son acteur', async () => {
    const res = await exporter(cookieRh, 'format=PDF');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="organigramme-\d{4}-\d{2}-\d{2}\.pdf"$/u,
    );

    const fichier = res.body as Buffer;
    expect(fichier.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const texte = textePdf(fichier);
    expect(texte).toContain(chainePdf('Organigramme — Entreprise A'));
    expect(texte).toContain(chainePdf('Béchir Ben Ali'));
    expect(texte).toContain(chainePdf('Fares Finance'));
    // Le sous-titre porte le périmètre, l'effectif et la date (`CA-1`).
    expect(texte).toMatch(/Organigramme complet · 5 personnes · export\xe9 le \d+/u);
    // `CA-8` — le parti n'apparaît pas.
    expect(texte).not.toContain('Paul Parti');
    // Les parenthèses de l'intitulé sont échappées, le fichier reste lisible.
    expect(texte).toContain('Poste \\(titre\\)');

    const traces = await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ORGANIGRAMME);
    const trace = traces.at(-1)!;
    expect(trace.actorUserId).toBe(compteRh);
    expect(trace.after).toEqual({
      format: 'PDF',
      miseEnPage: 'PAGINEE',
      perimetre: 'COMPLET',
      racineId: null,
      profondeur: null,
      personnes: 5,
      pages: 1,
    });
  });

  it('CA-5 — un exportateur porté sur un département n’exporte que lui', async () => {
    const res = await exporter(cookieRhProduit, 'format=PDF');
    expect(res.status).toBe(200);
    const texte = textePdf(res.body as Buffer);
    expect(texte).toContain(chainePdf('Chiraz Produit'));
    expect(texte).toContain(chainePdf('Amel Arfaoui'));
    // Ni la direction, ni l'autre branche, ni le parti.
    expect(texte).not.toContain('Dalila');
    expect(texte).not.toContain('Fares');
    expect(texte).not.toContain('Paul Parti');
    expect(texte).toContain('3 personnes');

    // L'aperçu compte la même population.
    const vue = await apercu(cookieRhProduit, 'format=PDF');
    expect(vue.body).toMatchObject({ personnes: 3, pages: 1, pageUnique: false });

    // Une racine hors de sa portée répond comme une racine inexistante.
    expect((await exporter(cookieRhProduit, `format=PDF&racine=${dg}`)).status).toBe(404);
  });

  it('CA-2 — une branche sur un niveau, et la trace dit le périmètre', async () => {
    const res = await exporter(cookieRh, `format=PDF&racine=${chefProduit}&profondeur=1`);
    expect(res.status).toBe(200);
    const texte = textePdf(res.body as Buffer);
    expect(texte).toContain('Branche de Chiraz Produit · 1 niveau · 1 personne ·');
    expect(texte).not.toContain('Amel');

    const trace = (await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ORGANIGRAMME)).at(-1)!;
    expect(trace.after).toMatchObject({
      perimetre: 'BRANCHE',
      racineId: chefProduit,
      profondeur: 1,
      personnes: 1,
    });

    const deux = textePdf((await exporter(cookieRh, `format=PDF&profondeur=2`)).body as Buffer);
    expect(deux).toContain('Organigramme complet · 2 niveaux · 3 personnes');
  });

  it('CA-2, CA-8 — un parti ou un inconnu comme racine : 404', async () => {
    expect((await exporter(cookieRh, `format=PDF&racine=${dossierParti}`)).status).toBe(404);
    expect(
      (await exporter(cookieRh, 'format=PDF&racine=01930000-0000-7000-8000-00000000dead')).status,
    ).toBe(404);
  });

  it('CA-2 — aucun autre sélecteur de population n’est accepté', async () => {
    const res = await request(app.getHttpServer())
      .get(url(`/organigramme/export?format=PDF&departementId=${depProduit}`))
      .set('Cookie', cookieRh);
    expect([400, 422]).toContain(res.status);
  });

  it('CA-6 — le SVG tient sur une page unique, pour la pixellisation du navigateur', async () => {
    const res = await binaire(
      request(app.getHttpServer())
        .get(url('/organigramme/export?format=SVG'))
        .set('Cookie', cookieRh),
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/organigramme-.*\.svg"$/u);
    const svg = (res.body as Buffer).toString('utf8');
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('Béchir Ben Ali');
    expect(svg).not.toContain('Paul Parti');

    const trace = (await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ORGANIGRAMME)).at(-1)!;
    expect(trace.after).toMatchObject({ format: 'SVG', miseEnPage: 'PAGE_UNIQUE', pages: 1 });
  });

  it('CA-7 — la trace est écrite avant l’envoi : sans elle, aucun fichier ne sort', async () => {
    const espion = jest
      .spyOn(AuditService.prototype, 'consigner')
      .mockRejectedValueOnce(new Error('journal indisponible'));
    try {
      const res = await exporter(cookieRh, 'format=PDF');
      expect(res.status).toBe(500);
      expect((res.body as Buffer).toString('latin1')).not.toContain('%PDF');
    } finally {
      espion.mockRestore();
    }
  });

  it('CA-3 — l’aperçu avertit au-delà de cent personnes sur une page, sans rien consigner', async () => {
    // Cent dix collaborateurs de plus sous la directrice générale.
    await runWithTenant(TENANT_A, () =>
      prisma.db.employee.createMany({
        data: Array.from({ length: 110 }, (_, i) => ({
          tenantId: TENANT_A,
          employeeNumber: `M-${String(i).padStart(3, '0')}`,
          firstName: 'Masse',
          lastName: `N${String(i).padStart(3, '0')}`,
          workEmail: `masse${i}@a.tn`,
          jobTitle: 'Analyste',
          siteId: site,
          departmentId: depDirection,
          status: 'ACTIVE' as const,
          hireDate: new Date('2024-01-01T00:00:00.000Z'),
          managerId: dg,
        })),
      }),
    );
    const traces = (await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ORGANIGRAMME)).length;

    const unique = await apercu(cookieRh, 'format=PDF&miseEnPage=PAGE_UNIQUE');
    expect(unique.status).toBe(200);
    expect(unique.body as ApercuExportOrganigramme).toEqual({
      personnes: 115,
      pages: 1,
      pageUnique: true,
      densiteExcessive: true,
      seuil: 100,
    });

    // Paginé, le même arbre est lisible : six pages A4, aucun avertissement.
    const paginee = await apercu(cookieRh, 'format=PDF');
    expect(paginee.body).toMatchObject({ personnes: 115, pages: 6, densiteExcessive: false });

    // L'aperçu ne produit aucun fichier, donc ne consigne rien.
    expect((await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ORGANIGRAMME)).length).toBe(
      traces,
    );

    // Le fichier produit annonce les mêmes pages que l'aperçu.
    const fichier = await exporter(cookieRh, 'format=PDF');
    expect(fichier.status).toBe(200);
    expect((fichier.body as Buffer).toString('latin1')).toContain('/Type /Pages /Count 6');
  });

  it('HRP-101 — l’export consomme le quota des exports, l’aperçu non', () => {
    const limite = Reflect.getMetadata(
      LIMITE_DEBIT_METADATA,
      OrganigrammeController.prototype.exporter,
    ) as LimiteDebit | undefined;
    expect(limite?.nom).toBe(SEAU_EXPORT);
    expect(
      Reflect.getMetadata(LIMITE_DEBIT_METADATA, OrganigrammeController.prototype.apercuExport),
    ).toBeUndefined();
  });
});

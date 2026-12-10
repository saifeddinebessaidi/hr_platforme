import { Body, Controller, Get, Module, Post, Query } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { ERROR_CODES, paginate, paginationQuerySchema, type Paginated } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { z } from 'zod';
import { API_PREFIX } from './api.constants';
import { ApiException } from './errors/api-exception';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { TraceMiddleware, TRACE_HEADER } from './middleware/trace.middleware';
import { zodPipe } from './pipes/zod-validation.pipe';

/**
 * Vérifie la convention d'API de bout en bout (HRP-007) : format d'erreur
 * unique, pagination unique, validation par schéma partagé, et absence de
 * fuite d'information dans les réponses d'erreur.
 */

const creerEmployeSchema = z.object({
  nom: z.string().min(2),
  email: z.email(),
  salaire: z.number().int().min(0),
});

@Controller('cobayes')
class CobayeController {
  @Get()
  lister(@Query(zodPipe(paginationQuerySchema)) query: { page: number; pageSize: number }) {
    const items = Array.from({ length: query.pageSize }, (_, index) => ({ id: index + 1 }));
    return paginate(items, 137, query) satisfies Paginated<{ id: number }>;
  }

  @Post()
  creer(@Body(zodPipe(creerEmployeSchema)) body: z.infer<typeof creerEmployeSchema>) {
    return { recu: body.nom };
  }

  @Get('introuvable')
  introuvable(): never {
    throw ApiException.notFound('Employé');
  }

  @Get('explosion')
  explosion(): never {
    // Imite une fuite potentielle : requête SQL et trace d'exécution.
    throw new Error('SELECT * FROM employee WHERE tenant_id = $1 -- fuite potentielle');
  }
}

@Module({
  controllers: [CobayeController],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
class CobayeModule {
  configure(consumer: { apply: (m: unknown) => { forRoutes: (r: string) => void } }): void {
    consumer.apply(TraceMiddleware).forRoutes('*path');
  }
}

describe('Convention d’API', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [CobayeModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    app.use((req: unknown, res: unknown, next: () => void) =>
      new TraceMiddleware().use(req as never, res as never, next as never),
    );
    await app.init();
    base = `/${API_PREFIX}/cobayes`;
  });

  afterAll(async () => {
    await app.close();
  });

  // CA-3 : contrat de collection identique partout.
  it('renvoie items, total, page et pageSize sur une collection', async () => {
    const reponse = await request(app.getHttpServer()).get(`${base}?page=2&pageSize=10`);

    expect(reponse.status).toBe(200);
    expect(reponse.body).toMatchObject({ total: 137, page: 2, pageSize: 10 });
    expect(reponse.body.items).toHaveLength(10);
  });

  it('applique les valeurs de pagination par défaut', async () => {
    const reponse = await request(app.getHttpServer()).get(base);
    expect(reponse.body).toMatchObject({ page: 1, pageSize: 25 });
  });

  it('refuse une taille de page au-delà du maximum', async () => {
    const reponse = await request(app.getHttpServer()).get(`${base}?pageSize=500`);
    expect(reponse.status).toBe(422);
    expect(reponse.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  // CA-1 : corps invalide → 422 avec les champs fautifs et la contrainte.
  it('renvoie 422 avec le détail par champ sur un corps invalide', async () => {
    const reponse = await request(app.getHttpServer())
      .post(base)
      .send({ nom: 'A', email: 'pas-un-email', salaire: -5 });

    expect(reponse.status).toBe(422);
    expect(reponse.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(reponse.body.traceId).toEqual(expect.any(String));

    const champs = reponse.body.details.map((d: { field: string }) => d.field);
    expect(champs).toEqual(expect.arrayContaining(['nom', 'email', 'salaire']));
  });

  it('n’inclut jamais la valeur reçue dans le détail de validation', async () => {
    const reponse = await request(app.getHttpServer())
      .post(base)
      .send({ nom: 'A', email: 'secret@confidentiel.tn', salaire: 99999 });

    expect(JSON.stringify(reponse.body)).not.toContain('secret@confidentiel.tn');
  });

  it('accepte un corps conforme au schéma', async () => {
    const reponse = await request(app.getHttpServer())
      .post(base)
      .send({ nom: 'Benali', email: 'a@b.tn', salaire: 48000 });

    expect(reponse.status).toBe(201);
    expect(reponse.body).toEqual({ recu: 'Benali' });
  });

  it('renvoie 404 pour une ressource hors périmètre, sans en révéler l’existence', async () => {
    const reponse = await request(app.getHttpServer()).get(`${base}/introuvable`);

    expect(reponse.status).toBe(404);
    expect(reponse.body.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(reponse.body.code).not.toBe(ERROR_CODES.FORBIDDEN);
  });

  // CA-2 : erreur non interceptée → format unique, sans trace ni SQL.
  it('ne divulgue ni trace d’exécution ni requête SQL sur une erreur interne', async () => {
    const reponse = await request(app.getHttpServer()).get(`${base}/explosion`);
    const corps = JSON.stringify(reponse.body);

    expect(reponse.status).toBe(500);
    expect(reponse.body).toEqual({
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'Internal server error',
      traceId: expect.any(String),
    });
    expect(corps).not.toContain('SELECT');
    expect(corps).not.toContain('at ');
  });

  // HRP-008, CA-2 : le traceId renvoyé relie la réponse au journal serveur.
  it('renvoie un traceId cohérent entre l’en-tête et le corps d’erreur', async () => {
    const reponse = await request(app.getHttpServer()).get(`${base}/explosion`);
    expect(reponse.headers[TRACE_HEADER]).toBe(reponse.body.traceId);
  });

  it('attribue un traceId différent à chaque requête', async () => {
    const [a, b] = await Promise.all([
      request(app.getHttpServer()).get(`${base}/explosion`),
      request(app.getHttpServer()).get(`${base}/explosion`),
    ]);
    expect(a.body.traceId).not.toBe(b.body.traceId);
  });

  it('préfixe toutes les routes par /api/v1', async () => {
    expect(
      await request(app.getHttpServer())
        .get('/cobayes')
        .then((r) => r.status),
    ).toBe(404);
    expect(
      await request(app.getHttpServer())
        .get(base)
        .then((r) => r.status),
    ).toBe(200);
  });
});

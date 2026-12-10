import { MissingTenantScopeError, type TenantScope } from '../common/tenant/tenant-context';
import { CREATE_OPERATIONS, FILTERED_OPERATIONS, applyTenantScope } from './tenant-scope';

const TENANT_A = '01930000-0000-7000-8000-00000000000a';
const scopeA: TenantScope = { kind: 'tenant', tenantId: TENANT_A };

function appliquer(operation: string, args: Record<string, unknown> = {}, scope = scopeA) {
  return applyTenantScope({ model: 'Employee', operation, args, scope });
}

// CA-2 : une lecture sans filtre explicite est filtrée quand même.
describe('lectures et écritures filtrées', () => {
  it.each(FILTERED_OPERATIONS)('injecte le tenant sur %s', (operation) => {
    const { args, scoped } = appliquer(operation);
    expect(scoped).toBe(true);
    expect(args['where']).toEqual({ tenantId: TENANT_A });
  });

  it('conserve les autres conditions du where', () => {
    const { args } = appliquer('findMany', { where: { status: 'ACTIVE' } });
    expect(args['where']).toEqual({ status: 'ACTIVE', tenantId: TENANT_A });
  });

  it('conserve les autres arguments (select, orderBy, pagination)', () => {
    const { args } = appliquer('findMany', { select: { id: true }, take: 10, skip: 20 });
    expect(args).toMatchObject({ select: { id: true }, take: 10, skip: 20 });
  });

  it('ignore un tenantId fourni par l’appelant au profit de celui du contexte', () => {
    const { args } = appliquer('findMany', { where: { tenantId: 'autre-tenant' } });
    expect(args['where']).toEqual({ tenantId: TENANT_A });
  });

  it('ne modifie pas l’objet d’arguments d’origine', () => {
    const args = { where: { status: 'ACTIVE' } };
    appliquer('findMany', args);
    expect(args).toEqual({ where: { status: 'ACTIVE' } });
  });
});

// CA-1 : une ressource d'un autre tenant doit être introuvable, pas interdite.
describe('lectures par clé unique', () => {
  it.each(['findUnique', 'findUniqueOrThrow'])(
    'ajoute le tenant au where de %s sans changer d’opération',
    (operation) => {
      const { args, scoped } = appliquer(operation, { where: { id: 'abc' } });
      expect(scoped).toBe(true);
      expect(args['where']).toEqual({ id: 'abc', tenantId: TENANT_A });
    },
  );

  it('rend invisible la ressource d’un autre tenant, plutôt que de la refuser', () => {
    // Le filtre fait renvoyer `null` : le service traduit en 404, jamais 403.
    const { args } = appliquer('findUnique', { where: { id: 'ressource-de-B' } });
    expect(args['where']).toMatchObject({ tenantId: TENANT_A });
  });
});

// CA-3 : une création sans tenant_id reçoit celui du contexte.
describe('créations', () => {
  it.each(CREATE_OPERATIONS)('injecte le tenant sur %s', (operation) => {
    const { args } = appliquer(operation, { data: { reference: 'E-001' } });
    expect(args['data']).toEqual({ reference: 'E-001', tenantId: TENANT_A });
  });

  it('injecte le tenant sur chaque élément d’une création multiple', () => {
    const { args } = appliquer('createMany', { data: [{ reference: 'A' }, { reference: 'B' }] });
    expect(args['data']).toEqual([
      { reference: 'A', tenantId: TENANT_A },
      { reference: 'B', tenantId: TENANT_A },
    ]);
  });

  it('écrase un tenantId fourni par l’appelant', () => {
    const { args } = appliquer('create', { data: { tenantId: 'autre-tenant' } });
    expect(args['data']).toEqual({ tenantId: TENANT_A });
  });
});

describe('upsert', () => {
  it('filtre le where et renseigne le tenant à la création', () => {
    const { args } = appliquer('upsert', {
      where: { id: 'abc' },
      create: { reference: 'E-001' },
      update: { reference: 'E-002' },
    });
    expect(args['where']).toEqual({ id: 'abc', tenantId: TENANT_A });
    expect(args['create']).toEqual({ reference: 'E-001', tenantId: TENANT_A });
  });
});

describe('modèles exemptés', () => {
  it('laisse passer un modèle hors périmètre tenant', () => {
    const resultat = applyTenantScope({
      model: 'Tenant',
      operation: 'findMany',
      args: {},
      scope: scopeA,
    });
    expect(resultat).toEqual({ args: {}, scoped: false });
  });

  it('laisse passer même sans portée déclarée', () => {
    const resultat = applyTenantScope({
      model: 'SeedRun',
      operation: 'findMany',
      args: {},
      scope: undefined,
    });
    expect(resultat.scoped).toBe(false);
  });
});

// CA-4 : hors contexte, l'opération échoue plutôt que de tout voir.
describe('portée absente ou exemptée', () => {
  it('refuse une opération lancée hors de toute portée', () => {
    expect(() =>
      applyTenantScope({ model: 'Employee', operation: 'findMany', args: {}, scope: undefined }),
    ).toThrow(MissingTenantScopeError);
  });

  it('nomme le modèle et l’opération fautifs', () => {
    expect(() =>
      applyTenantScope({ model: 'LeaveRequest', operation: 'count', args: {}, scope: undefined }),
    ).toThrow(/LeaveRequest\.count/);
  });

  it('laisse passer une exemption déclarée', () => {
    const resultat = appliquer('findMany', {}, { kind: 'exempt', reason: 'amorçage' });
    expect(resultat.scoped).toBe(false);
    expect(resultat.args).toEqual({});
  });
});

describe('opération inconnue', () => {
  it('refuse plutôt que de laisser passer un appel non filtré', () => {
    expect(() => appliquer('findRaw')).toThrow(MissingTenantScopeError);
  });

  it('indique que l’opération n’est pas prise en charge', () => {
    expect(() => appliquer('findRaw')).toThrow(/non prise en charge/);
  });
});

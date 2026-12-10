import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  TENANT_EXEMPT_MODELS,
  checkTenantConformance,
  formatViolations,
  parseModels,
} from './schema-conformance';

/**
 * HRP-010, CA-1 : le test nomme toute table métier qui oublie `tenant_id`.
 *
 * Le vérificateur est d'abord éprouvé sur des schémas de test volontairement
 * fautifs — c'est la seule façon de savoir qu'il échouerait vraiment le jour
 * où un ticket oubliera la règle — puis appliqué au schéma réel.
 */

const MODELE_CONFORME = `
model Employee {
  id        String @id
  tenantId  String @map("tenant_id") @db.Uuid
  tenant    Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  reference String

  @@unique([tenantId, reference])
  @@index([tenantId, reference])
}
`;

/** Le schéma de test doit contenir Tenant, sinon l'exemption est signalée comme relique. */
const MODELE_TENANT = `
model Tenant {
  id String @id
}
`;

function verifier(schema: string) {
  return checkTenantConformance(MODELE_TENANT + schema, { Tenant: 'racine' }, {}, {});
}

describe('parseModels', () => {
  it('isole chaque bloc model', () => {
    const models = parseModels(MODELE_TENANT + MODELE_CONFORME);
    expect(models.map((m) => m.name)).toEqual(['Tenant', 'Employee']);
  });

  it('ne confond pas un mot contenant « model » avec une déclaration', () => {
    const models = parseModels('// remodeler\nmodel A {\n id String @id\n}\n');
    expect(models.map((m) => m.name)).toEqual(['A']);
  });
});

describe('checkTenantConformance — modèle conforme', () => {
  it('ne signale rien', () => {
    expect(verifier(MODELE_CONFORME)).toEqual([]);
  });

  it('ignore les modèles explicitement exemptés', () => {
    const schema = `${MODELE_TENANT}\nmodel SeedRun {\n  key String @id\n}\n`;
    expect(
      checkTenantConformance(schema, { Tenant: 'racine', SeedRun: 'technique' }, {}, {}),
    ).toEqual([]);
  });
});

// HRP-012 / HRP-022 : le compte opérateur plateforme n'a pas d'entreprise.
describe('checkTenantConformance — tenant optionnel par exception', () => {
  const MODELE_OPTIONNEL = `
model User {
  id       String  @id
  tenantId String? @map("tenant_id")
  tenant   Tenant? @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  email    String

  @@unique([tenantId, email])
}
`;

  it('accepte un tenantId nullable sur un modèle explicitement listé', () => {
    expect(
      checkTenantConformance(
        MODELE_TENANT + MODELE_OPTIONNEL,
        { Tenant: 'racine' },
        {
          User: 'compte opérateur',
        },
        {},
      ),
    ).toEqual([]);
  });

  it('le refuse sur un modèle non listé', () => {
    const violations = checkTenantConformance(
      MODELE_TENANT + MODELE_OPTIONNEL,
      { Tenant: 'racine' },
      {},
    );
    expect(violations.map((v) => v.rule)).toContain('tenant-field-optional');
  });

  it('continue d’exiger une unicité commençant par tenantId', () => {
    const violations = checkTenantConformance(
      `${MODELE_TENANT}
model User {
  id       String  @id
  tenantId String? @map("tenant_id")
  tenant   Tenant? @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  email    String

  @@unique([email])
}
`,
      { Tenant: 'racine' },
      { User: 'compte opérateur' },
    );
    expect(violations.map((v) => v.rule)).toContain('unique-not-tenant-first');
  });
});

describe('checkTenantConformance — manquements détectés', () => {
  it('nomme la table qui oublie tenantId', () => {
    const violations = verifier(`
model LeaveRequest {
  id String @id
}
`);
    expect(violations).toHaveLength(2); // champ manquant + relation manquante
    expect(violations[0]).toMatchObject({ model: 'LeaveRequest', rule: 'tenant-field-missing' });
    expect(formatViolations(violations)).toContain('LeaveRequest');
  });

  it('refuse un tenantId optionnel', () => {
    const violations = verifier(`
model Document {
  id       String  @id
  tenantId String? @map("tenant_id")
  tenant   Tenant? @relation(fields: [tenantId], references: [id], onDelete: Restrict)
}
`);
    expect(violations.map((v) => v.rule)).toContain('tenant-field-optional');
  });

  it('refuse une colonne mal nommée', () => {
    const violations = verifier(`
model Document {
  id       String @id
  tenantId String
  tenant   Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)
}
`);
    expect(violations.map((v) => v.rule)).toContain('tenant-column-mismatch');
  });

  it('refuse une relation Tenant sans onDelete: Restrict', () => {
    const violations = verifier(`
model Document {
  id       String @id
  tenantId String @map("tenant_id")
  tenant   Tenant @relation(fields: [tenantId], references: [id], onDelete: Cascade)
}
`);
    expect(violations.map((v) => v.rule)).toContain('tenant-relation-not-restricted');
  });

  it('refuse un index qui ne commence pas par tenantId', () => {
    const violations = verifier(`
model Employee {
  id        String @id
  tenantId  String @map("tenant_id")
  tenant    Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  managerId String

  @@index([managerId, tenantId])
}
`);
    expect(violations.map((v) => v.rule)).toContain('index-not-tenant-first');
  });

  // CA-3 : l'unicité métier doit être portée par (tenant_id, …).
  it('refuse une unicité qui ne commence pas par tenantId', () => {
    const violations = verifier(`
model Employee {
  id        String @id
  tenantId  String @map("tenant_id")
  tenant    Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  reference String

  @@unique([reference])
}
`);
    const unicite = violations.find((v) => v.rule === 'unique-not-tenant-first');
    expect(unicite).toBeDefined();
    expect(unicite?.message).toContain('CA-3');
  });

  // Une file de tâche de fond se parcourt par statut sur toutes les
  // entreprises : l'index s'exempte **nommément**, et seulement lui.
  it('accepte un index inter-entreprises déclaré, et lui seul', () => {
    const schema = `
model Envoi {
  id       String @id
  tenantId String @map("tenant_id")
  tenant   Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  status   String
  dueOn    String

  @@index([status, dueOn])
  @@index([dueOn])
}
`;
    const violations = checkTenantConformance(
      MODELE_TENANT + schema,
      { Tenant: 'racine' },
      {},
      { 'Envoi(status, dueOn)': 'file de test' },
    );
    expect(violations.map((v) => v.message)).toEqual([expect.stringContaining('[dueOn]')]);
  });

  it('signale un index inter-entreprises devenu sans objet', () => {
    const violations = checkTenantConformance(
      MODELE_TENANT,
      { Tenant: 'racine' },
      {},
      { 'Disparu(status)': 'obsolète' },
    );
    expect(violations).toEqual([
      expect.objectContaining({ model: 'Disparu', rule: 'exemption-unknown-index' }),
    ]);
  });

  it('signale une exemption devenue sans objet', () => {
    const violations = checkTenantConformance(
      MODELE_TENANT,
      { Tenant: 'racine', ModeleDisparu: 'obsolète' },
      {},
      {},
    );
    expect(violations).toEqual([
      expect.objectContaining({ model: 'ModeleDisparu', rule: 'exemption-unknown-model' }),
    ]);
  });
});

// Le schéma réel du projet. C'est ce test qui échouera le jour où un ticket
// ajoutera une table métier sans tenant_id.
describe('schema.prisma du projet', () => {
  const schema = readFileSync(resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');

  it('respecte la convention d’isolation', () => {
    const violations = checkTenantConformance(schema);
    expect(formatViolations(violations)).toBe('Aucun manquement.');
  });

  it('déclare au moins un modèle', () => {
    expect(parseModels(schema).length).toBeGreaterThan(0);
  });

  it('n’exempte que des modèles justifiés', () => {
    for (const justification of Object.values(TENANT_EXEMPT_MODELS)) {
      expect(justification.length).toBeGreaterThan(5);
    }
  });
});

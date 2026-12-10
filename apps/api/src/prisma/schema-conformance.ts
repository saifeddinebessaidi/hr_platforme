/**
 * Vérification de la convention d'isolation sur le schéma Prisma (HRP-010).
 *
 * La règle est simple à énoncer et facile à oublier : **toute table métier
 * porte un `tenant_id` non nul, et tout index ou contrainte d'unicité commence
 * par lui**. Elle doit tenir sur cent trente tickets ; une revue humaine ne
 * suffira pas. Ce vérificateur lit le schéma et nomme chaque table fautive.
 *
 * Il est délibérément écrit comme une fonction pure sur le texte du schéma :
 * il peut ainsi être éprouvé sur des schémas de test, y compris volontairement
 * fautifs, sans toucher à la base.
 */

/** Nom du champ et de la colonne portant le tenant. */
export const TENANT_FIELD = 'tenantId';
export const TENANT_COLUMN = 'tenant_id';

/**
 * Modèles **non** cloisonnés par tenant. Toute entrée doit être justifiée :
 * c'est la seule porte de sortie de la règle, elle doit rester étroite.
 */
export const TENANT_EXEMPT_MODELS: Readonly<Record<string, string>> = {
  // Racine de l'isolation : l'entreprise ne peut pas se référencer elle-même.
  Tenant: "racine de l'isolation",
  // Table technique d'outillage, sans donnée métier (HRP-002).
  SeedRun: 'table technique du jeu de démonstration',
  // La session est résolue **avant** que le tenant soit connu : c'est elle qui
  // le détermine. La lire exige de connaître l'empreinte d'un jeton secret
  // (HRP-012), ce qui tient lieu de cloisonnement.
  Session: 'résolue avant que le tenant soit connu',
  // Même raison que Session : le lien de réinitialisation est ouvert par un
  // visiteur anonyme, et c'est le jeton qui détermine le compte, donc
  // l'entreprise. Connaître l'empreinte d'un secret de 32 octets tient lieu de
  // cloisonnement (HRP-014).
  PasswordResetToken: 'résolu avant que le tenant soit connu',
  // Même raison : un code de secours est présenté avant qu'aucune session
  // n'existe, et c'est lui qui désigne le compte, donc l'entreprise (HRP-015).
  MfaBackupCode: 'résolu avant que le tenant soit connu',
  // L'épreuve de second facteur vit entre le mot de passe accepté et la
  // session délivrée : à ce stade, aucun tenant n'est en portée (HRP-015).
  MfaChallenge: 'résolue avant que le tenant soit connu',
  // Catalogue technique des permissions (HRP-016) : identique pour toutes les
  // entreprises, miroir en base de l'énumération partagée, sans aucune donnée
  // client. Les rôles, eux, sont bien cloisonnés — ce sont eux que le client
  // édite (HRP-098).
  Permission: 'catalogue technique commun à toutes les entreprises',
};

/**
 * Modèles dont le `tenant_id` est **nullable**, par exception motivée.
 *
 * Une seule raison l'admet aujourd'hui : le compte opérateur plateforme
 * n'appartient à aucune entreprise (`HRP-022`, CA-3). Toutes les autres règles
 * continuent de s'appliquer — colonne mappée, relation `onDelete: Restrict`,
 * index et unicité commençant par `tenantId` — et l'extension d'isolation
 * filtre ces modèles comme les autres dès qu'une portée tenant est ouverte.
 */
export const TENANT_OPTIONAL_MODELS: Readonly<Record<string, string>> = {
  User: "le compte opérateur plateforme n'appartient à aucune entreprise (HRP-022)",
  EmailMessage:
    "un courriel adressé à un compte opérateur plateforme n'appartient à aucune entreprise (HRP-029)",
  JournalAudit:
    "un événement de sécurité de la plateforme — compte opérateur, échec de connexion sur une entreprise inconnue — n'appartient à aucune entreprise (HRP-026)",
};

/**
 * Index **inter-entreprises**, par modèle et liste de champs. Une file que
 * lit une tâche de fond se parcourt par statut sur **toutes** les
 * entreprises d'une base (`HRP-136`, une passe par base) : un index qui
 * commencerait par `tenantId` n'y servirait pas. Chaque entrée nomme sa
 * tâche — c'est la raison, et elle doit rester vraie.
 */
export const CROSS_TENANT_INDEXES: Readonly<Record<string, string>> = {
  'ObjectiveMilestone(status, dueOn)': 'tâche des jalons échus (HRP-126)',
  'ReportDelivery(status, nextAttemptAt)': 'file des envois de rapports planifiés (HRP-129)',
  'SkillExtractionProposal(status, createdAt)': 'effacement des extraits à trente jours (HRP-130)',
  'ComposedReportRun(status, createdAt)': 'file des exécutions différées (HRP-132)',
};

export interface ConformanceViolation {
  model: string;
  rule:
    | 'tenant-field-missing'
    | 'tenant-field-optional'
    | 'tenant-column-mismatch'
    | 'tenant-relation-missing'
    | 'tenant-relation-not-restricted'
    | 'index-not-tenant-first'
    | 'unique-not-tenant-first'
    | 'exemption-unknown-model'
    | 'exemption-unknown-index';
  message: string;
}

interface ParsedModel {
  name: string;
  body: string;
}

/** Découpe le schéma en blocs `model X { … }`, accolades imbriquées comprises. */
export function parseModels(schema: string): ParsedModel[] {
  const models: ParsedModel[] = [];
  const header = /(^|\n)\s*model\s+(\w+)\s*\{/g;

  let match: RegExpExecArray | null;
  while ((match = header.exec(schema)) !== null) {
    const name = match[2];
    if (!name) continue;

    let depth = 1;
    let index = header.lastIndex;
    while (index < schema.length && depth > 0) {
      const char = schema[index];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      index += 1;
    }
    models.push({ name, body: schema.slice(header.lastIndex, index - 1) });
  }

  return models;
}

/** Lignes significatives d'un bloc : commentaires et lignes vides écartés. */
function significantLines(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'));
}

/** Extrait les listes de champs des attributs `@@index([…])` / `@@unique([…])`. */
function attributeFieldLists(lines: string[], attribute: '@@index' | '@@unique'): string[][] {
  return lines
    .filter((line) => line.startsWith(attribute))
    .map((line) => {
      const inside = /\[([^\]]*)\]/.exec(line)?.[1] ?? '';
      return inside
        .split(',')
        .map((field) => field.trim().split('(')[0]?.trim() ?? '')
        .filter((field) => field.length > 0);
    });
}

/**
 * Vérifie un schéma Prisma et renvoie la liste des manquements.
 * Une liste vide signifie que la convention est respectée.
 */
export function checkTenantConformance(
  schema: string,
  exemptions: Readonly<Record<string, string>> = TENANT_EXEMPT_MODELS,
  optionals: Readonly<Record<string, string>> = TENANT_OPTIONAL_MODELS,
  crossTenantIndexes: Readonly<Record<string, string>> = CROSS_TENANT_INDEXES,
): ConformanceViolation[] {
  const violations: ConformanceViolation[] = [];
  const indexesVus = new Set<string>();
  const models = parseModels(schema);
  const known = new Set(models.map((model) => model.name));

  // Une exemption qui ne correspond à aucun modèle est une relique : elle
  // masquerait silencieusement un futur modèle portant le même nom.
  for (const name of [...Object.keys(exemptions), ...Object.keys(optionals)]) {
    if (!known.has(name)) {
      violations.push({
        model: name,
        rule: 'exemption-unknown-model',
        message: `« ${name} » figure dans la liste d'exemption mais n'existe pas dans le schéma. Retirer l'entrée.`,
      });
    }
  }

  for (const { name, body } of models) {
    if (name in exemptions) continue;
    const lines = significantLines(body);

    const champ = lines.find((line) => line.startsWith(`${TENANT_FIELD} `));
    if (!champ) {
      violations.push({
        model: name,
        rule: 'tenant-field-missing',
        message: `Le modèle « ${name} » n'a pas de champ ${TENANT_FIELD}. Toute table métier porte son tenant (HRP-010).`,
      });
    } else {
      if (/^\w+\s+\w+\?/.test(champ) && !(name in optionals)) {
        violations.push({
          model: name,
          rule: 'tenant-field-optional',
          message: `Le champ ${TENANT_FIELD} de « ${name} » est optionnel. Il doit être non nul : une ligne sans tenant échappe au filtrage.`,
        });
      }
      if (!champ.includes(`@map("${TENANT_COLUMN}")`)) {
        violations.push({
          model: name,
          rule: 'tenant-column-mismatch',
          message: `Le champ ${TENANT_FIELD} de « ${name} » doit être mappé sur la colonne ${TENANT_COLUMN}.`,
        });
      }
    }

    const relation = lines.find((line) => /^\w+\s+Tenant\b/.test(line));
    if (!relation) {
      violations.push({
        model: name,
        rule: 'tenant-relation-missing',
        message: `Le modèle « ${name} » n'a pas de relation vers Tenant. La clé étrangère est ce qui rend l'orphelin impossible.`,
      });
    } else if (!/onDelete:\s*Restrict/.test(relation)) {
      violations.push({
        model: name,
        rule: 'tenant-relation-not-restricted',
        message: `La relation Tenant de « ${name} » doit porter onDelete: Restrict. Une entreprise portant des données ne se supprime pas, elle se désactive (CA-2).`,
      });
    }

    for (const fields of attributeFieldLists(lines, '@@index')) {
      const cle = `${name}(${fields.join(', ')})`;
      if (cle in crossTenantIndexes) {
        indexesVus.add(cle);
        continue;
      }
      if (fields[0] !== TENANT_FIELD) {
        violations.push({
          model: name,
          rule: 'index-not-tenant-first',
          message: `L'index [${fields.join(', ')}] de « ${name} » doit commencer par ${TENANT_FIELD} : sinon il ne sert pas les requêtes filtrées par tenant.`,
        });
      }
    }

    for (const fields of attributeFieldLists(lines, '@@unique')) {
      if (fields[0] !== TENANT_FIELD) {
        violations.push({
          model: name,
          rule: 'unique-not-tenant-first',
          message: `La contrainte d'unicité [${fields.join(', ')}] de « ${name} » doit être portée par (${TENANT_FIELD}, …) : sinon deux entreprises ne peuvent pas réutiliser la même valeur (CA-3).`,
        });
      }
    }
  }

  // Même règle que pour les modèles : une exemption sans index est une
  // relique, qui couvrirait demain un index que personne n'a examiné.
  for (const cle of Object.keys(crossTenantIndexes)) {
    if (!indexesVus.has(cle)) {
      violations.push({
        model: cle.slice(0, cle.indexOf('(')),
        rule: 'exemption-unknown-index',
        message: `L'index « ${cle} » figure dans la liste des index inter-entreprises mais n'existe pas dans le schéma. Retirer l'entrée.`,
      });
    }
  }

  return violations;
}

/** Rapport lisible, destiné au message d'échec du test. */
export function formatViolations(violations: readonly ConformanceViolation[]): string {
  if (violations.length === 0) return 'Aucun manquement.';
  return [
    `${violations.length} manquement(s) à la convention d'isolation :`,
    ...violations.map((violation) => `  • [${violation.model}] ${violation.message}`),
  ].join('\n');
}

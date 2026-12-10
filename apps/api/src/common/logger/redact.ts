/**
 * Masquage des champs sensibles avant journalisation (HRP-008).
 *
 * Dans une application RH, un corps de requête journalisé tel quel expose
 * salaires, adresses et évaluations. Le masquage est donc appliqué **par
 * défaut** et en profondeur : on masque d'abord, on décide ensuite.
 */

export const SENSITIVE_KEYS: readonly string[] = [
  // Authentification
  'password',
  'motdepasse',
  'mot_de_passe',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'sessionsecret',
  'authorization',
  'cookie',
  'setcookie',
  'apikey',
  // Identité
  'email',
  'courriel',
  // Destinataires de courriel (HRP-029, CA-5)
  'recipient',
  'destinataire',
  'to',
  'cc',
  'bcc',
  'replyto',
  'telephone',
  'phone',
  'adresse',
  'address',
  'cin',
  'ssn',
  'nationalid',
  'dateofbirth',
  'datenaissance',
  // Rémunération
  'salaire',
  'salary',
  'remuneration',
  'bonus',
  'prime',
  'iban',
  'bic',
  'rib',
  // Connexion base
  'databaseurl',
  'databaseurltest',
  'connectionstring',
];

export const REDACTED = '[masqué]';

/**
 * Forme masquée d'une adresse électronique, pour les journaux (HRP-029, CA-5).
 *
 * `alice@exemple.tn` devient `a***e@exemple.tn` : assez pour reconnaître un
 * envoi au milieu d'une file, pas assez pour reconstituer l'adresse. Le
 * domaine est conservé — c'est lui qui sert au diagnostic d'un rejet.
 *
 * À utiliser **à la place** de l'adresse, jamais à côté.
 */
export function maskEmail(email: string): string {
  const arobase = email.lastIndexOf('@');
  if (arobase < 1) return REDACTED;

  const local = email.slice(0, arobase);
  const domaine = email.slice(arobase);

  if (local.length <= 2) return `${local[0] ?? ''}***${domaine}`;
  return `${local[0]}***${local[local.length - 1]}${domaine}`;
}

const MAX_DEPTH = 8;

function normalise(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const sensitiveSet = new Set(SENSITIVE_KEYS.map(normalise));

export function isSensitiveKey(key: string): boolean {
  return sensitiveSet.has(normalise(key));
}

/**
 * Renvoie une copie de `value` dont tout champ sensible est remplacé par
 * `[masqué]`, à n'importe quelle profondeur. Les cycles et les structures trop
 * profondes sont coupés plutôt que de faire échouer la journalisation.
 */
export function redact<T>(value: T): unknown {
  return redactAt(value, 0, new WeakSet<object>());
}

function redactAt(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[profondeur max]';
  if (seen.has(value)) return '[cycle]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactAt(item, depth + 1, seen));
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    output[key] = isSensitiveKey(key) ? REDACTED : redactAt(child, depth + 1, seen);
  }
  return output;
}

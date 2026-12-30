import { z } from 'zod';

/**
 * Schéma unique de la configuration (HRP-003).
 *
 * Toute variable attendue par une application est déclarée ici. Une variable
 * absente ou mal formée arrête l'application au démarrage, avec un message qui
 * nomme la variable et la contrainte violée — jamais sa valeur.
 *
 * `.env.example` est le miroir versionné de ce schéma : un test automatisé
 * vérifie que les deux listes de clés sont identiques (CA-3).
 */

const postgresUrl = z
  .string()
  .min(1)
  .refine((value) => /^postgres(ql)?:\/\//.test(value), {
    message: 'doit être une URL PostgreSQL (postgresql://…)',
  });

const httpUrl = z
  .string()
  .min(1)
  .refine((value) => /^https?:\/\//.test(value), {
    message: 'doit être une URL HTTP(S) absolue',
  });

/** Variables dont la valeur est un secret : jamais journalisée, jamais affichée. */
export const SECRET_ENV_KEYS = [
  'DATABASE_URL',
  'DATABASE_URL_TEST',
  'DIRECT_URL',
  'SESSION_SECRET',
  'MFA_ENCRYPTION_KEY',
  'STOCKAGE_CLE',
] as const satisfies readonly string[];

export const nodeEnvSchema = z.enum(['development', 'test', 'production']);

/** Champs partagés par toutes les applications. */
const baseShape = {
  NODE_ENV: nodeEnvSchema.default('development'),
  APP_URL: httpUrl,
  API_URL: httpUrl,
} as const;

/** Configuration de l'API : accès base de données et secret de session. */
/**
 * Transport des courriels (HRP-029).
 *
 * `fichier` écrit dans un dossier local et **n'envoie rien** : c'est le seul
 * transport admis en développement et en test (CA-2). `fournisseur` désigne le
 * service transactionnel réel, qui sera branché à la mise en service.
 */
export const mailTransportSchema = z.enum(['fichier', 'fournisseur']);

export const serverEnvSchema = z.object({
  ...baseShape,
  DATABASE_URL: postgresUrl,
  DATABASE_URL_TEST: postgresUrl,
  /**
   * Chaîne _direct_ de l'hébergeur (`HRP-138`, `CA-3`), lue par le CLI Prisma
   * pour les migrations ; `DATABASE_URL` est alors la chaîne _pooled_.
   * Facultative : en local, les deux sont la même instance.
   */
  DIRECT_URL: postgresUrl.optional(),
  /**
   * Nombre de mandataires devant l'API (`HRP-101`, `HRP-138`).
   *
   * **Un nombre, jamais `true`** : `true` ferait confiance à tout
   * `X-Forwarded-For`, et la limitation de débit par adresse se contournerait
   * en l'écrivant soi-même. `0` (défaut, poste local) : aucun mandataire.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  /**
   * Domaine sous lequel chaque entreprise a son sous-domaine
   * (`<slug>.<DOMAINE_PLATEFORME>`, `HRP-013`). **Absent : aucune entreprise
   * n'est lue dans l'hôte**, le slug vient du formulaire. Sans lui, n'importe
   * quel hôte à trois étiquettes — `hrpapi-production.up.railway.app` — était
   * pris pour une entreprise inexistante, et toute connexion échouait.
   */
  DOMAINE_PLATEFORME: z.preprocess(
    (valeur) => (typeof valeur === 'string' && valeur.trim() === '' ? undefined : valeur),
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, {
        message: 'doit être un nom de domaine, sans schéma ni chemin (ex. rh.exemple.tn)',
      })
      .optional(),
  ),
  SESSION_SECRET: z.string().min(32, { message: 'doit contenir au moins 32 caractères' }),
  /**
   * Clé de chiffrement des secrets TOTP au repos (HRP-015) : 32 octets en
   * hexadécimal.
   *
   * Elle est **distincte** de `SESSION_SECRET`. La dériver de lui aurait fait
   * d'une rotation de secret de session — opération banale — la perte du
   * second facteur de tous les comptes. Perdre cette clé-ci oblige chacun à
   * reconfigurer son application d'authentification ; la divulguer rend les
   * secrets de la base rejouables.
   */
  MFA_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, { message: 'doit être 32 octets en hexadécimal (64 caractères)' }),
  /**
   * Clé de chiffrement des fichiers au repos (HRP-044) : 32 octets en
   * hexadécimal.
   *
   * **Distincte** de `MFA_ENCRYPTION_KEY` et de `SESSION_SECRET`, et pour la
   * même raison qu'elles le sont entre elles : une rotation ne doit pas
   * emporter un domaine qui n'a rien demandé. La perdre rend les fichiers
   * déposés illisibles ; la divulguer les rend lisibles à qui tient une
   * sauvegarde de disque.
   *
   * La signature des liens en est **dérivée** et ne l'utilise jamais telle
   * quelle : deux usages d'une même clé brute finissent par se contaminer.
   */
  STOCKAGE_CLE: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, { message: 'doit être 32 octets en hexadécimal (64 caractères)' }),
  /** Dossier du stockage local, relatif à la racine du dépôt. */
  STOCKAGE_DIR: z.string().min(1).default('.stockage'),
  /**
   * Tâches planifiées (départs, congés, rappels, rétention…). `non` par
   * défaut : elles réveillent la base à heure fixe, ce qu'un hébergeur facture.
   */
  TACHES_DE_FOND: z.enum(['oui', 'non']).default('non'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  MAIL_TRANSPORT: mailTransportSchema.default('fichier'),
  /** Expéditeur affiché. Format `Nom <adresse>` ou adresse seule. */
  MAIL_FROM: z.string().min(3).default('PeopleX <no-reply@plateforme-rh.local>'),
  /** Dossier du transport `fichier`, relatif à la racine du dépôt. */
  MAIL_DEV_DIR: z.string().min(1).default('.mail-dev'),
  /**
   * Clé API du fournisseur (Brevo), exigée par `MAIL_TRANSPORT=fournisseur`.
   * Vide par défaut : le transport `fichier` n'en a pas besoin, et le serveur
   * refuse de démarrer en `fournisseur` sans elle.
   */
  MAIL_API_KEY: z.string().default(''),
});

/**
 * Configuration du web : aucune chaîne de connexion, aucun secret de session.
 * Le front n'a pas à connaître la base ; lui donner `DATABASE_URL` reviendrait
 * à risquer de l'exposer au navigateur.
 */
export const webEnvSchema = z.object({
  ...baseShape,
  WEB_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  /**
   * Relais de l'API par le serveur web (`/api/v1/*` → `API_URL`).
   *
   * Le cookie de session est `SameSite=Lax` et sans attribut `Domain` : il
   * n'appartient qu'à l'hôte de l'API. Quand le web et l'API vivent sur deux
   * sites distincts — `*.vercel.app` et `*.up.railway.app` —, le navigateur ne
   * le joint à aucun appel et le filtre du web ne le voit jamais. Relayer
   * l'API par le web en fait un cookie de premier niveau, sans relâcher
   * `SameSite`. `0` (défaut, poste local) : appel direct, même site.
   */
  API_RELAIS: z.enum(['0', '1']).default('0'),
});

/** Union de toutes les clés attendues, source du contrôle de `.env.example`. */
export const ALL_ENV_KEYS: readonly string[] = [
  ...new Set([...Object.keys(serverEnvSchema.shape), ...Object.keys(webEnvSchema.shape)]),
].sort();

export type MailTransportName = z.infer<typeof mailTransportSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;
export type NodeEnv = z.infer<typeof nodeEnvSchema>;

/**
 * Codes d'erreur stables de l'API (HRP-007).
 *
 * L'API ne renvoie jamais de phrase française figée : elle renvoie un `code`
 * et des paramètres. La traduction se fait côté web (HRP-006), à partir de ce
 * code. Un code ne change jamais de sens une fois publié.
 */
export const ERROR_CODES = {
  /** 400 — requête mal formée (JSON illisible, paramètre non interprétable). */
  BAD_REQUEST: 'BAD_REQUEST',
  /** 401 — aucune session valide. */
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  /** 403 — session valide, permission absente. */
  FORBIDDEN: 'FORBIDDEN',
  /**
   * 403 — l'entreprise est suspendue (`HRP-021`).
   *
   * Code distinct de `FORBIDDEN`, et c'est tout l'intérêt : « vous n'avez pas
   * le droit » et « votre entreprise est suspendue » appellent deux réactions
   * opposées — la première, prévenir son administrateur ; la seconde,
   * prévenir l'éditeur. Un code unique forcerait l'utilisateur à deviner
   * laquelle, et l'écran à n'afficher que le plus vague des deux messages.
   */
  TENANT_SUSPENDED: 'TENANT_SUSPENDED',
  /**
   * 403 — le module n'est pas compris dans l'offre de l'entreprise
   * (`HRP-021`). Ni un droit manquant, ni une panne : une fonctionnalité non
   * souscrite, dont l'écran peut dire qu'elle s'ajoute au contrat.
   */
  MODULE_INACTIVE: 'MODULE_INACTIVE',
  /**
   * 404 — ressource introuvable **ou hors périmètre du tenant**.
   * Une ressource appartenant à un autre tenant renvoie ce code et jamais 403 :
   * répondre 403 révélerait son existence (HRP-011).
   */
  NOT_FOUND: 'NOT_FOUND',
  /**
   * 405 — méthode refusée sur un espace déclaré en lecture seule : l'API de
   * service (`HRP-134`, `CA-8`). Distinct de 404 : la ressource existe, c'est
   * l'écriture qui n'existe pas.
   */
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  /** 409 — conflit métier (état incompatible, unicité violée). */
  CONFLICT: 'CONFLICT',
  /** 422 — le corps ou les paramètres violent le schéma de validation. */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** 429 — trop de requêtes. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** 500 — erreur non interceptée. Aucun détail n'est divulgué. */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /**
   * 503 — la base qui porte l'entreprise ne peut pas la servir (`HRP-136`) :
   * bascule en cours, base en retard de migration, routage impossible. Le
   * motif voyage dans `details` ; c'est un refus déclaré, jamais un repli.
   */
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Statut HTTP associé à chaque code. Table unique, pas de choix par endpoint. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  [ERROR_CODES.BAD_REQUEST]: 400,
  [ERROR_CODES.UNAUTHENTICATED]: 401,
  [ERROR_CODES.FORBIDDEN]: 403,
  [ERROR_CODES.TENANT_SUSPENDED]: 403,
  [ERROR_CODES.MODULE_INACTIVE]: 403,
  [ERROR_CODES.NOT_FOUND]: 404,
  [ERROR_CODES.METHOD_NOT_ALLOWED]: 405,
  [ERROR_CODES.CONFLICT]: 409,
  [ERROR_CODES.VALIDATION_FAILED]: 422,
  [ERROR_CODES.RATE_LIMITED]: 429,
  [ERROR_CODES.INTERNAL_ERROR]: 500,
  [ERROR_CODES.SERVICE_UNAVAILABLE]: 503,
};

/** Détail d'une erreur de validation, champ par champ. */
export interface ApiErrorDetail {
  /** Chemin du champ fautif, notation pointée (`site.timezone`). */
  field: string;
  /** Contrainte violée, sous forme de code traduisible. */
  rule: string;
  /** Paramètres de la contrainte (`{ min: 32 }`), jamais la valeur reçue. */
  params?: Record<string, string | number | boolean>;
}

/**
 * Format d'erreur unique de l'API. Toute réponse d'erreur, quelle qu'en soit
 * l'origine, a exactement cette forme — c'est ce qui permet au web d'afficher
 * n'importe quelle erreur sans traitement particulier par écran.
 */
export interface ApiErrorBody {
  code: ErrorCode;
  /** Message technique en anglais, destiné aux journaux. Jamais affiché tel quel. */
  message: string;
  details?: ApiErrorDetail[];
  /** Identifiant de corrélation, à rapprocher des journaux serveur (HRP-008). */
  traceId: string;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['code'] === 'string' &&
    typeof candidate['message'] === 'string' &&
    typeof candidate['traceId'] === 'string'
  );
}

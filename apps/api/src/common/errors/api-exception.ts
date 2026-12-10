import { ERROR_CODES, ERROR_STATUS, type ApiErrorDetail, type ErrorCode } from '@hrp/shared';

/**
 * Exception métier de l'API (HRP-007).
 *
 * Porte un code stable et, éventuellement, le détail par champ. Le message
 * reste technique et anglais : il part dans les journaux, pas à l'écran. La
 * phrase française est construite côté web à partir du code (HRP-006).
 */
export class ApiException extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details: ApiErrorDetail[] | undefined;

  constructor(code: ErrorCode, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.name = 'ApiException';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }

  /**
   * Ressource introuvable **ou** appartenant à un autre tenant : dans les deux
   * cas 404. Répondre 403 révélerait l'existence de la ressource (HRP-011).
   */
  static notFound(resource: string): ApiException {
    return new ApiException(ERROR_CODES.NOT_FOUND, `${resource} not found or out of scope`);
  }

  /**
   * Droit refusé, avec éventuellement la **règle** qui l'a refusé.
   *
   * Le détail n'est pas une fuite : un 403 dit déjà que la ressource existe,
   * et nommer la règle est ce qui permet à l'écran de dire « ce n'est pas la
   * bonne porte » plutôt que « accès refusé » (`HRP-063`).
   */
  static forbidden(message = 'Permission denied', details?: ApiErrorDetail[]): ApiException {
    return new ApiException(ERROR_CODES.FORBIDDEN, message, details);
  }

  /**
   * Entreprise suspendue (`HRP-021`, CA-1). Code distinct de `forbidden` : ce
   * n'est pas un droit qui manque, et l'utilisateur n'a rien à demander à son
   * administrateur.
   */
  static tenantSuspendu(message = 'Tenant is suspended', details?: ApiErrorDetail[]): ApiException {
    return new ApiException(ERROR_CODES.TENANT_SUSPENDED, message, details);
  }

  /** Module non compris dans l'offre de l'entreprise (`HRP-021`). */
  static moduleInactif(module: string): ApiException {
    return new ApiException(ERROR_CODES.MODULE_INACTIVE, `Module ${module} is not subscribed`, [
      { field: 'module', rule: 'module-non-souscrit', params: { module } },
    ]);
  }

  static unauthenticated(message = 'Authentication required'): ApiException {
    return new ApiException(ERROR_CODES.UNAUTHENTICATED, message);
  }

  static conflict(message: string, details?: ApiErrorDetail[]): ApiException {
    return new ApiException(ERROR_CODES.CONFLICT, message, details);
  }

  static validation(details: ApiErrorDetail[]): ApiException {
    return new ApiException(ERROR_CODES.VALIDATION_FAILED, 'Request validation failed', details);
  }

  static badRequest(message: string): ApiException {
    return new ApiException(ERROR_CODES.BAD_REQUEST, message);
  }
}

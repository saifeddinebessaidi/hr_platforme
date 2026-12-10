import { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';
import { NOTIFICATION_TYPES, type NotificationType } from './catalog';

/**
 * Contrat de l'écran `PLT-NOT-001` (HRP-030).
 *
 * Aucun identifiant de destinataire n'y figure, nulle part : il est déduit de
 * la session (`RG-SEC-02`). Un paramètre « pour qui ? » serait l'outil rêvé
 * pour lire la boîte de quelqu'un d'autre.
 */

/** Filtres de `GET /api/v1/notifications`. */
export const notificationsQuerySchema = paginationQuerySchema.extend({
  /** `true` pour n'obtenir que les non lues. */
  nonLues: z
    .enum(['true', 'false'])
    .optional()
    .transform((valeur) => valeur === 'true'),
});

export type NotificationsQueryInput = z.infer<typeof notificationsQuerySchema>;

export interface NotificationResponse {
  id: string;
  type: string;
  /** Clé de traduction : le message est rendu ici, jamais stocké (HRP-028). */
  messageKey: string;
  variables: Record<string, string | number> | null;
  resourceType: string;
  resourceId: string | null;
  /** ISO 8601, en UTC. */
  createdAt: string;
  /** `null` = non lue. C'est ce que compte la pastille. */
  readAt: string | null;
}

/** Réponse de `GET /api/v1/notifications`. */
export interface NotificationsPage {
  items: NotificationResponse[];
  total: number;
  page: number;
  pageSize: number;
  /**
   * Non lues, **toutes pages confondues**. Rendu par la même requête que la
   * liste : la pastille se rafraîchit toutes les 60 secondes, et un second
   * aller-retour pour un seul entier doublerait ce trafic sans rien apprendre.
   */
  nonLues: number;
}

/** Réponse de `PATCH /api/v1/notifications/:id/lue`. */
export interface NotificationOuverteResponse extends NotificationResponse {
  /** `false` : ressource disparue ou sortie du périmètre (`HRP-028`, CA-5). */
  accessible: boolean;
  /** Clé du message affiché à la place du lien, quand elle est inaccessible. */
  messageIndisponible?: string;
}

/** Réponse de `POST /api/v1/notifications/tout-lire`. */
export interface ToutLireResponse {
  marquees: number;
}

/**
 * Chemin de l'écran qui traite une ressource notifiée.
 *
 * Déclaré ici plutôt que dans l'écran : c'est le web **et** le courriel de
 * rappel (`HRP-029`) qui doivent y mener, et deux tables de correspondance
 * divergeraient. Les écrans visés arrivent avec leurs modules ; en attendant,
 * le lien est juste, mais la page n'existe pas encore.
 */
const CHEMINS: Readonly<Record<string, (id: string) => string>> = {
  demande_conge: (id) => `/conges/demandes/${id}`,
  campagne: (id) => `/performance/campagnes/${id}`,
  evaluation: (id) => `/performance/evaluations/${id}`,
  candidature: (id) => `/postes/candidatures/${id}`,
  recommandation_prime: (id) => `/primes/recommandations/${id}`,
  prime: (id) => `/primes/${id}`,
  lot_prime: () => '/primes/circuit',
  objectifs_employe: (id) => `/employes/${id}`,
  mes_objectifs: () => '/moi/objectifs',
  delegation_conges: () => '/conges/equipe',
  delegation_equipe: () => '/conges',
  planification_prime: (id) => `/primes/planification?campagne=${id}`,
};

/**
 * Lien vers la ressource d'une notification, ou `null` quand elle n'en a pas.
 *
 * `null` plutôt qu'une chaîne vide : un lien qui ne mène nulle part est plus
 * difficile à repérer à l'écran qu'un lien absent.
 */
export function lienNotification(resourceType: string, resourceId: string | null): string | null {
  if (!resourceId) return null;
  return CHEMINS[resourceType]?.(resourceId) ?? null;
}

/** Les types du catalogue mènent tous quelque part : vérifié par un test. */
export const TYPES_AVEC_LIEN: readonly NotificationType[] = Object.values(NOTIFICATION_TYPES);

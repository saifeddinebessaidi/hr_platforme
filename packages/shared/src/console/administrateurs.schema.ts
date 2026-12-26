import { z } from 'zod';
import { EMAIL_MAX_LENGTH } from '../auth/login.schema';
import { ROLES } from '../auth/permissions';
import type { UserStatut } from '../users/utilisateurs.schema';
import { motifSchema } from './abonnement.schema';

/**
 * Console opérateur — administrateurs d'une entreprise cliente.
 *
 * Désigné depuis la console, un administrateur reçoit **les deux** rôles : le
 * Propriétaire tient les comptes et l'abonnement mais ne configure ni la
 * structure ni les congés. Seul, il ouvrait une entreprise qu'il ne pouvait
 * pas mettre en route.
 */
export const ROLES_ADMINISTRATEUR_PRINCIPAL = [ROLES.OWNER, ROLES.TENANT_ADMIN] as const;

export const designerAdministrateurSchema = z
  .object({ email: z.email().max(EMAIL_MAX_LENGTH) })
  .strict();

export type DesignerAdministrateurInput = z.infer<typeof designerAdministrateurSchema>;

export const retirerAdministrateurSchema = z.object({ motif: motifSchema }).strict();

export type RetirerAdministrateurInput = z.infer<typeof retirerAdministrateurSchema>;

/** Un compte d'administration. Ni nom, ni dossier : l'éditeur n'en lit pas. */
export interface AdministrateurEntreprise {
  id: string;
  email: string;
  statut: UserStatut;
  /** Détient les deux rôles ; sinon, l'un des deux seulement. */
  roles: readonly string[];
  derniereConnexion: string | null;
  /** Fin de validité de la dernière invitation, passée ou non. `null` hors attente. */
  invitationExpireLe: string | null;
}

export const CHAMPS_ADMINISTRATEUR_ENTREPRISE: readonly (keyof AdministrateurEntreprise)[] = [
  'id',
  'email',
  'statut',
  'roles',
  'derniereConnexion',
  'invitationExpireLe',
];

/** Refus : l'entreprise n'aurait plus aucun administrateur, même invité. */
export const REFUS_SEUL_ADMINISTRATEUR = 'seul-administrateur';
/** Refus : le compte est désactivé ; seule l'entreprise peut le réactiver. */
export const REFUS_COMPTE_DESACTIVE = 'compte-desactive';

/** Chiffres d'en-tête de la console. */
export interface SyntheseConsole {
  total: number;
  actives: number;
  suspendues: number;
  creeesCeMois: number;
}

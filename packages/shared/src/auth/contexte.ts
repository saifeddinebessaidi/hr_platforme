/**
 * Contexte de l'utilisateur connecté (HRP-031).
 *
 * Ce que le web a besoin de savoir, en **un seul appel**, pour décider ce
 * qu'il affiche : qui est connecté, à quel titre, dans quelle entreprise, et
 * avec quelles permissions effectives.
 *
 * Il n'autorise rien. Les permissions qu'il transporte servent à **masquer**
 * ce qui ne sert à rien d'afficher ; le serveur refuse de toute façon
 * (`HRP-017`). Un navigateur qui s'en fabriquerait une copie généreuse ne
 * gagnerait que des écrans vides et des 403.
 */

import type { Permission, Scope } from './permissions';

/** L'entreprise de l'acteur. Nulle pour un opérateur plateforme (`HRP-022`). */
export interface EntrepriseContexte {
  id: string;
  nom: string;
  slug: string;
}

/**
 * Permissions effectives, permission → portée la plus large accordée.
 *
 * Un objet et non un tableau : la question que le web pose cent fois par
 * rendu est « détient-il celle-ci ? », et la portée est là pour les écrans
 * qui adaptent leur libellé selon qu'on voit son équipe ou l'entreprise.
 */
export type PermissionsEffectives = Readonly<Partial<Record<Permission, Scope>>>;

export interface ContexteUtilisateur {
  userId: string;
  roles: readonly string[];
  permissions: PermissionsEffectives;
  entreprise: EntrepriseContexte | null;
  /** Destination décidée par le serveur (`HRP-013`), jamais par le navigateur. */
  destination: string;
  /** Configuration de second facteur imposée et non faite (`HRP-015`, CA-5). */
  mfaSetupRequired: boolean;
}

/** Codes de permission détenus, pour les appelants qui n'ont que faire des portées. */
export function permissionsDetenues(contexte: ContexteUtilisateur): readonly string[] {
  return Object.keys(contexte.permissions);
}

import { Algorithm, hash } from '@node-rs/argon2';
import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL, TENANT_VOISIN } from './tenants';

/**
 * Comptes de démonstration (HRP-012, HRP-013).
 *
 * Ils existent pour qu'on puisse **se connecter** à l'application en local et
 * constater à l'œil nu l'isolation tenant : la même adresse existe dans les
 * deux entreprises, et n'ouvre pas la même session.
 *
 * Les rôles n'existent pas encore (`HRP-016`) : tous ces comptes sont, pour
 * l'instant, de simples comptes actifs. Le fragment sera complété — et non
 * remplacé — quand les attributions arriveront.
 *
 * **Ces mots de passe sont publics** : ils sont dans le dépôt. Le fragment
 * refuse donc de s'appliquer hors développement et hors test, plutôt que de
 * compter sur le fait que personne ne lancera `db:seed` en production.
 */

/** Mot de passe commun aux comptes de démonstration. 12 caractères minimum. */
const MOT_DE_PASSE_DEMO = 'demo-plateforme-rh-2026';

interface CompteDemo {
  tenantId: string | null;
  email: string;
  /** Rôle visé, purement documentaire tant que `HRP-016` n'existe pas. */
  role: string;
}

const COMPTES: CompteDemo[] = [
  // Entreprise principale.
  { tenantId: TENANT_PRINCIPAL, email: 'admin@medina-textile.tn', role: 'tenant_admin' },
  { tenantId: TENANT_PRINCIPAL, email: 'rh@medina-textile.tn', role: 'hr_manager' },
  { tenantId: TENANT_PRINCIPAL, email: 'manager@medina-textile.tn', role: 'manager' },
  { tenantId: TENANT_PRINCIPAL, email: 'employe@medina-textile.tn', role: 'employee' },

  // Entreprise voisine : même adresse que ci-dessus, compte distinct. C'est la
  // démonstration visible de l'unicité par `(tenant_id, email)` (HRP-012).
  { tenantId: TENANT_VOISIN, email: 'admin@medina-textile.tn', role: 'tenant_admin' },
  { tenantId: TENANT_VOISIN, email: 'employe@atlas-logistique.tn', role: 'employee' },

  // Opérateur plateforme : aucune entreprise, donc aucun accès RH (HRP-022).
  { tenantId: null, email: 'operateur@plateforme-rh.tn', role: 'operator' },
];

export const usersFragment = defineFragment({
  key: 'users',
  label: `Comptes de démonstration (${COMPTES.length})`,
  data: COMPTES,
  apply: async (context, data) => {
    if (process.env['NODE_ENV'] === 'production') {
      throw new Error(
        'Les comptes de démonstration portent des mots de passe publics : ' +
          'leur application est refusée hors développement.',
      );
    }

    // Une seule empreinte calculée puis réutilisée : Argon2 est coûteux par
    // construction, et sept hachages identiques n'apportent rien.
    const passwordHash = await hash(MOT_DE_PASSE_DEMO, {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    for (const compte of data) {
      // Pas d'`upsert` sur `(tenant_id, email)` : la clé composée ne sait pas
      // viser un tenant nul, en SQL `tenant_id = NULL` ne vaut jamais vrai.
      // La recherche passe donc par `findFirst`, comme à la connexion.
      const existant = await context.user.findFirst({
        where: { tenantId: compte.tenantId, email: compte.email },
        select: { id: true },
      });

      if (existant) {
        await context.user.update({
          where: { id: existant.id },
          data: { passwordHash, status: 'ACTIVE' },
        });
      } else {
        await context.user.create({
          data: {
            tenantId: compte.tenantId,
            email: compte.email,
            passwordHash,
            status: 'ACTIVE',
          },
        });
      }
    }
  },
});

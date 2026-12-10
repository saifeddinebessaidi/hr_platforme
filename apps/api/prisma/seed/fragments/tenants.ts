import { defineFragment } from '../runner';

/**
 * Les deux entreprises de démonstration (HRP-002, HRP-010).
 *
 * Deux et non une : l'isolation tenant doit pouvoir s'éprouver **à l'œil nu**
 * autant que par les tests. La seconde entreprise reste volontairement petite,
 * son rôle est de servir de voisin dont on ne doit jamais voir les données.
 *
 * Les identifiants sont figés : les tests d'isolation (`HRP-011`, `HRP-032`)
 * s'y réfèrent, et un identifiant tiré au hasard à chaque seed les rendrait
 * impossibles à écrire.
 */
export const TENANT_PRINCIPAL = '01930000-0000-7000-8000-000000000001';
export const TENANT_VOISIN = '01930000-0000-7000-8000-000000000002';

interface TenantDemo {
  id: string;
  name: string;
  /// Identifiant d'URL, résout l'entreprise à la connexion (HRP-013).
  slug: string;
  legalId: string;
  country: string;
  defaultTimeZone: string;
  currency: string;
}

const TENANTS: TenantDemo[] = [
  {
    id: TENANT_PRINCIPAL,
    name: 'Medina Textile',
    slug: 'medina-textile',
    legalId: '1234567/A/M/000',
    country: 'TN',
    defaultTimeZone: 'Africa/Tunis',
    currency: 'TND',
  },
  {
    id: TENANT_VOISIN,
    name: 'Atlas Logistique',
    slug: 'atlas-logistique',
    legalId: '7654321/B/M/000',
    country: 'TN',
    defaultTimeZone: 'Africa/Tunis',
    currency: 'TND',
  },
];

export const tenantsFragment = defineFragment({
  key: 'tenants',
  label: 'Entreprises de démonstration (2)',
  data: TENANTS,
  apply: async (context, data) => {
    // `upsert` sur l'identifiant : rejouer le seed met à jour, ne duplique pas.
    for (const tenant of data) {
      await context.tenant.upsert({
        where: { id: tenant.id },
        create: tenant,
        update: {
          name: tenant.name,
          slug: tenant.slug,
          legalId: tenant.legalId,
          country: tenant.country,
          defaultTimeZone: tenant.defaultTimeZone,
          currency: tenant.currency,
        },
      });
    }
  },
});

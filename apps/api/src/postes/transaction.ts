import type { PrismaService } from '../prisma/prisma.service';

/**
 * Le client d'une transaction ouverte, pour les écritures composées du
 * domaine des postes (`HRP-114`).
 *
 * Nommé une fois plutôt que réécrit à chaque signature : c'est le type que
 * `employes/evenements.ts` déclare déjà pour la même raison (`HRP-088`).
 */
export type ClientTransactionPoste = Parameters<
  Parameters<PrismaService['db']['$transaction']>[0]
>[0];

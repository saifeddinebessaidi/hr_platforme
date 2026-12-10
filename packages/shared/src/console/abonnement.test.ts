import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  DOMAINS,
  PERMISSIONS,
  isPlatformPermission,
  permissionDomain,
} from '../auth/permissions';
import {
  LIMITE_EMPLOYES_ATTEINTE,
  MODULES_OPTIONNELS,
  MODULES_PAR_DEFAUT,
  changerOffreSchema,
  changerStatutSchema,
  estModuleOptionnel,
  limiteEmployesAtteinte,
  moduleRequisPour,
} from './abonnement.schema';

/**
 * Offre d'abonnement (HRP-021) — le niveau unitaire demandé par le ticket.
 *
 * Ce qui est vérifié ici n'est pas qu'une addition fonctionne, mais trois
 * décisions : le plafond refuse à partir de l'égalité et non au-delà, le
 * socle n'est jamais fermable, et aucun motif vide ne passe.
 */

describe('limiteEmployesAtteinte (CA-4)', () => {
  it('refuse le 51ᵉ employé d’une offre à 50', () => {
    expect(limiteEmployesAtteinte(50, 49)).toBe(false);
    // 50 actifs : le suivant serait le 51ᵉ. C'est ici que le refus tombe, et
    // non à 51 — attendre 51 reviendrait à autoriser le 51ᵉ.
    expect(limiteEmployesAtteinte(50, 50)).toBe(true);
    expect(limiteEmployesAtteinte(50, 51)).toBe(true);
  });

  it('ne refuse jamais sans plafond', () => {
    expect(limiteEmployesAtteinte(null, 0)).toBe(false);
    expect(limiteEmployesAtteinte(null, 1_000_000)).toBe(false);
  });

  it('refuse tout sur une offre à zéro place', () => {
    // Le schéma interdit zéro, mais la fonction est appelée avec ce qui est en
    // base : une offre à zéro doit refuser, pas ouvrir.
    expect(limiteEmployesAtteinte(0, 0)).toBe(true);
  });

  it('expose un code de règle stable pour l’écran', () => {
    expect(LIMITE_EMPLOYES_ATTEINTE).toBe('limite-employes-atteinte');
  });
});

describe('modules', () => {
  it('rattache chaque permission à son module, ou au socle', () => {
    for (const permission of ALL_PERMISSIONS) {
      const module = moduleRequisPour(permission);
      if (module === null) continue;
      expect(module).toBe(permissionDomain(permission));
    }
  });

  it('ne ferme jamais le socle', () => {
    // Si l'un de ces domaines devenait optionnel, une entreprise pourrait
    // perdre l'accès à ses propres comptes et à son journal : la suspension
    // déguisée en offre.
    for (const domaine of [
      DOMAINS.MOI,
      DOMAINS.ORGANISATION,
      DOMAINS.EMPLOYES,
      DOMAINS.ADMINISTRATION,
      DOMAINS.SECURITE,
      DOMAINS.PLATEFORME,
    ]) {
      expect(estModuleOptionnel(domaine)).toBe(false);
    }
  });

  it('n’enferme aucune permission d’exploitation derrière un module', () => {
    // L'offre d'un client ne doit pas pouvoir fermer la console de l'éditeur.
    const plateforme = ALL_PERMISSIONS.filter(isPlatformPermission);
    expect(plateforme.map(moduleRequisPour).every((module) => module === null)).toBe(true);
    expect(moduleRequisPour(PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE)).toBeNull();
  });

  it('ouvre tous les modules par défaut', () => {
    expect([...MODULES_PAR_DEFAUT].sort()).toEqual([...MODULES_OPTIONNELS].sort());
  });
});

describe('motif obligatoire (CA-5)', () => {
  it('rejette un motif vide ou symbolique', () => {
    expect(changerStatutSchema.safeParse({ statut: 'SUSPENDED' }).success).toBe(false);
    expect(changerStatutSchema.safeParse({ statut: 'SUSPENDED', motif: '   ' }).success).toBe(
      false,
    );
    expect(changerStatutSchema.safeParse({ statut: 'SUSPENDED', motif: 'x' }).success).toBe(false);
  });

  it('accepte un motif réel et le détoure', () => {
    const resultat = changerStatutSchema.parse({
      statut: 'SUSPENDED',
      motif: '  impayé depuis 90 jours  ',
    });
    expect(resultat.motif).toBe('impayé depuis 90 jours');
  });

  it('n’expose pas l’archivage, hors périmètre du ticket', () => {
    expect(
      changerStatutSchema.safeParse({ statut: 'ARCHIVED', motif: 'fin de contrat' }).success,
    ).toBe(false);
  });
});

describe('changement d’offre', () => {
  it('accepte une offre sans plafond et sans module', () => {
    const resultat = changerOffreSchema.parse({
      maxEmployes: null,
      modulesActifs: [],
      motif: 'offre socle négociée',
    });
    expect(resultat.maxEmployes).toBeNull();
    expect(resultat.modulesActifs).toEqual([]);
  });

  it('refuse un plafond nul ou négatif, et un module inconnu', () => {
    const base = { modulesActifs: [], motif: 'changement d’offre annuel' };
    expect(changerOffreSchema.safeParse({ ...base, maxEmployes: 0 }).success).toBe(false);
    expect(changerOffreSchema.safeParse({ ...base, maxEmployes: -1 }).success).toBe(false);
    expect(changerOffreSchema.safeParse({ ...base, maxEmployes: 1.5 }).success).toBe(false);
    expect(
      changerOffreSchema.safeParse({
        maxEmployes: 50,
        modulesActifs: ['employes'],
        motif: 'changement d’offre annuel',
      }).success,
    ).toBe(false);
  });
});

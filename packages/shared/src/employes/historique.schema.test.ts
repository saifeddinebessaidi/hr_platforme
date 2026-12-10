import { describe, expect, it } from 'vitest';
import {
  exigeLaPermissionSalaire,
  historiqueAffiche,
  type EntreeHistorique,
} from './historique.schema';

/**
 * Durées de position et classement (HRP-043, CA-3).
 *
 * Fonction pure : la durée d'une carrière doit s'éprouver sans base — c'est
 * elle que `HRP-110` consommera pour l'ancienneté dans le poste.
 */

let suivant = 0;

function entree(partiel: Partial<EntreeHistorique> = {}): EntreeHistorique {
  suivant += 1;
  return {
    id: `h-${String(suivant).padStart(3, '0')}`,
    employeId: 'e-1',
    type: 'POSTE',
    avant: 'Développeuse',
    apres: 'Ingénieure',
    dateEffet: '2026-03-01',
    motif: null,
    acteurUserId: 'u-1',
    applique: true,
    corrigee: false,
    motifCorrection: null,
    ...partiel,
  };
}

describe('classement et durées (CA-3)', () => {
  it('classe par date d’effet décroissante', () => {
    const affiche = historiqueAffiche(
      [entree({ dateEffet: '2024-01-01' }), entree({ dateEffet: '2026-01-01' })],
      '2026-06-01',
    );

    expect(affiche.map((ligne) => ligne.dateEffet)).toEqual(['2026-01-01', '2024-01-01']);
  });

  it('compte la durée jusqu’au changement suivant du même type', () => {
    const affiche = historiqueAffiche(
      [
        entree({ type: 'POSTE', dateEffet: '2024-01-01' }),
        entree({ type: 'POSTE', dateEffet: '2024-01-31' }),
      ],
      '2024-02-10',
    );

    // La plus récente court jusqu'à aujourd'hui, la précédente s'arrête à elle.
    expect(affiche[0]?.dureeJours).toBe(10);
    expect(affiche[1]?.dureeJours).toBe(30);
  });

  it('compte les durées **par type**', () => {
    // Un changement de département ne met pas fin à l'ancienneté dans le
    // poste : c'est cette lecture-là que `HRP-110` consomme.
    const affiche = historiqueAffiche(
      [
        entree({ type: 'POSTE', dateEffet: '2024-01-01' }),
        entree({ type: 'DEPARTEMENT', dateEffet: '2024-06-01' }),
      ],
      '2024-07-01',
    );

    const poste = affiche.find((ligne) => ligne.type === 'POSTE');
    expect(poste?.dureeJours).toBe(182);
  });

  it('n’attribue aucune durée à un changement à venir (CA-2)', () => {
    const affiche = historiqueAffiche([entree({ dateEffet: '2026-12-01' })], '2026-06-01');

    // Une position qui n'a pas commencé n'a pas de durée.
    expect(affiche[0]?.dureeJours).toBeNull();
  });

  it('exclut une entrée corrigée du calcul sans la retirer (CA-5)', () => {
    const affiche = historiqueAffiche(
      [
        entree({ type: 'POSTE', dateEffet: '2024-01-01' }),
        entree({ type: 'POSTE', dateEffet: '2024-03-01', corrigee: true }),
      ],
      '2024-04-01',
    );

    // L'entrée fausse reste affichée…
    expect(affiche).toHaveLength(2);
    expect(affiche[0]?.dureeJours).toBeNull();
    // …mais ne découpe pas une période qui n'a jamais été interrompue.
    expect(affiche[1]?.dureeJours).toBe(91);
  });

  it('ne modifie pas la liste reçue', () => {
    const entrees = [entree({ dateEffet: '2024-01-01' }), entree({ dateEffet: '2026-01-01' })];
    historiqueAffiche(entrees, '2026-06-01');

    expect(entrees[0]?.dateEffet).toBe('2024-01-01');
  });
});

describe('filtrage par permission (CA-4)', () => {
  it('ne soumet que le salaire à sa permission', () => {
    expect(exigeLaPermissionSalaire('SALAIRE')).toBe(true);
    expect(exigeLaPermissionSalaire('POSTE')).toBe(false);
    expect(exigeLaPermissionSalaire('DEPARTEMENT')).toBe(false);
  });
});

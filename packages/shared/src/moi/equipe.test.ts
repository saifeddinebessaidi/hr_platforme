import { describe, expect, it } from 'vitest';
import { composerEquipe, type ContexteEquipe, type DossierEquipe } from './equipe';

/**
 * Composition de « mon équipe » (HRP-071, `CA-1`, `CA-2`, `CA-5`).
 *
 * Les trois cas que la spécification nomme — un employé ordinaire, un
 * employé qui est aussi manager, un employé sans manager — s'éprouvent ici
 * sans base : c'est une règle d'appartenance, pas une requête.
 */

const ligne = (
  id: string,
  managerId: string | null,
  modifications: Partial<DossierEquipe> = {},
): DossierEquipe => ({
  id,
  nom: `Témoin ${id}`,
  poste: 'Ingénieure',
  emailPro: `${id}@a.tn`,
  managerId,
  ...modifications,
});

const moi = (modifications: Partial<ContexteEquipe> = {}): ContexteEquipe => ({
  id: 'moi',
  managerId: 'chef',
  departement: 'Produit',
  ...modifications,
});

describe('composerEquipe — CA-1 : un employé ordinaire', () => {
  const lignes = [
    ligne('chef', 'grand-chef'),
    ligne('moi', 'chef'),
    ...['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => ligne(id, 'chef')),
  ];

  it('rend le manager et les cinq collègues — six personnes', () => {
    const equipe = composerEquipe(moi(), lignes, new Set());

    expect(equipe.manager?.employeId).toBe('chef');
    expect(equipe.collegues).toHaveLength(5);
    expect(1 + equipe.collegues.length).toBe(6);
  });

  it('ne me compte pas parmi mes collègues', () => {
    const equipe = composerEquipe(moi(), lignes, new Set());
    expect(equipe.collegues.map((c) => c.employeId)).not.toContain('moi');
  });

  it('n’a ni section de collaborateurs ni repli', () => {
    const equipe = composerEquipe(moi(), lignes, new Set());
    expect(equipe.collaborateurs).toEqual([]);
    expect(equipe.repli).toBeNull();
  });
});

describe('composerEquipe — CA-2 : un employé qui est aussi manager', () => {
  const lignes = [
    ligne('chef', 'grand-chef'),
    ligne('moi', 'chef'),
    ligne('pair', 'chef'),
    ligne('x1', 'moi'),
    ligne('x2', 'moi'),
  ];

  it('sépare les pairs des collaborateurs', () => {
    const equipe = composerEquipe(moi(), lignes, new Set());

    expect(equipe.collegues.map((c) => c.employeId)).toEqual(['pair']);
    expect(equipe.collaborateurs.map((c) => c.employeId)).toEqual(['x1', 'x2']);
  });

  it('ne fait figurer personne deux fois', () => {
    const equipe = composerEquipe(moi(), lignes, new Set());
    const tous = [
      ...(equipe.manager ? [equipe.manager.employeId] : []),
      ...equipe.collegues.map((c) => c.employeId),
      ...equipe.collaborateurs.map((c) => c.employeId),
    ];
    expect(new Set(tous).size).toBe(tous.length);
  });
});

describe('composerEquipe — CA-5 : sans manager', () => {
  const lignes = [ligne('moi', null), ligne('voisin', null), ligne('x1', 'moi')];

  it('rend le département et **nomme** le repli', () => {
    const equipe = composerEquipe(moi({ managerId: null }), lignes, new Set());

    expect(equipe.manager).toBeNull();
    expect(equipe.repli).toBe('DEPARTEMENT');
    expect(equipe.departement).toBe('Produit');
    expect(equipe.collegues.map((c) => c.employeId)).toEqual(['voisin']);
  });

  it('garde ses collaborateurs hors de la liste du département', () => {
    // Sans quoi un responsable de département se verrait proposer ses
    // propres collaborateurs comme des pairs.
    const equipe = composerEquipe(moi({ managerId: null }), lignes, new Set());
    expect(equipe.collaborateurs.map((c) => c.employeId)).toEqual(['x1']);
    expect(equipe.collegues.map((c) => c.employeId)).not.toContain('x1');
  });
});

describe('composerEquipe — CA-4 : l’absence du jour', () => {
  it('signale l’absent sans rien dire de plus', () => {
    const lignes = [ligne('chef', 'grand-chef'), ligne('moi', 'chef'), ligne('c1', 'chef')];
    const equipe = composerEquipe(moi(), lignes, new Set(['c1']));

    const collegue = equipe.collegues[0];
    expect(collegue?.absent).toBe(true);
    // La projection est close : aucun type, aucun motif, aucune date.
    expect(Object.keys(collegue ?? {})).toEqual([
      'employeId',
      'nom',
      'poste',
      'emailPro',
      'absent',
    ]);
  });

  it('ne signale rien quand personne n’est absent', () => {
    const lignes = [ligne('chef', 'grand-chef'), ligne('c1', 'chef')];
    const equipe = composerEquipe(moi(), lignes, new Set());
    expect(equipe.manager?.absent).toBe(false);
  });
});

describe('composerEquipe — CA-3 : la projection ne porte pas de statut', () => {
  it('ne laisse passer aucune clé non déclarée', () => {
    const lignes = [
      ligne('chef', 'grand-chef'),
      // Une ligne qui porterait davantage : la composition n'en recopie rien.
      { ...ligne('c1', 'chef'), statut: 'NOTICE', telephone: '+216 20 000 000' } as DossierEquipe,
    ];
    const equipe = composerEquipe(moi(), lignes, new Set());

    expect(equipe.collegues[0]).not.toHaveProperty('statut');
    expect(equipe.collegues[0]).not.toHaveProperty('telephone');
  });
});

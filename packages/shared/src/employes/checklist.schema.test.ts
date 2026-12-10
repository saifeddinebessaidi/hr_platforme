import { describe, expect, it } from 'vitest';
import { ROLES } from '../auth/permissions';
import {
  MODELES_PAR_DEFAUT,
  calculerEcheance,
  peutCocher,
  resoudreResponsable,
  tacheModeleSchema,
} from './checklist.schema';

/**
 * Checklists (HRP-055). Ce que `Comment tester` demande en unitaire : le
 * calcul des échéances et la résolution rôle → personne.
 */

const MANAGER = '11111111-1111-4111-8111-111111111111';
const RH = '22222222-2222-4222-8222-222222222222';
const AUTRE = '33333333-3333-4333-8333-333333333333';

describe('calculerEcheance', () => {
  it('ajoute le décalage en jours civils', () => {
    expect(calculerEcheance('2026-03-10', 0)).toBe('2026-03-10');
    expect(calculerEcheance('2026-03-10', 5)).toBe('2026-03-15');
  });

  it('accepte un décalage négatif : « trois jours avant l’arrivée »', () => {
    expect(calculerEcheance('2026-03-10', -3)).toBe('2026-03-07');
  });

  it('franchit les mois et les années', () => {
    expect(calculerEcheance('2026-12-30', 5)).toBe('2027-01-04');
    expect(calculerEcheance('2026-01-02', -5)).toBe('2025-12-28');
  });

  it('compte le 29 février d’une année bissextile', () => {
    expect(calculerEcheance('2028-02-28', 1)).toBe('2028-02-29');
    expect(calculerEcheance('2027-02-28', 1)).toBe('2027-03-01');
  });

  it('ne dérive pas au passage à l’heure d’été', () => {
    // 29 mars 2026 : changement d'heure en Europe. En jours civils, rien ne
    // bouge — ce qui ne serait pas le cas d'un calcul en heure locale.
    expect(calculerEcheance('2026-03-28', 1)).toBe('2026-03-29');
    expect(calculerEcheance('2026-03-28', 2)).toBe('2026-03-30');
  });
});

describe('resoudreResponsable (CA-2)', () => {
  const contexte = {
    managerId: MANAGER,
    titulaires: { [ROLES.HR_MANAGER]: [RH, AUTRE] },
  };

  it('résout le rôle Manager sur le manager direct, pas sur un manager quelconque', () => {
    expect(resoudreResponsable({ role: ROLES.MANAGER, responsableId: null }, contexte)).toBe(
      MANAGER,
    );
  });

  it('résout un rôle RH sur le premier titulaire, dans un ordre stable', () => {
    expect(resoudreResponsable({ role: ROLES.HR_MANAGER, responsableId: null }, contexte)).toBe(RH);
  });

  it('une personne nommée l’emporte sur le rôle', () => {
    expect(resoudreResponsable({ role: ROLES.HR_MANAGER, responsableId: AUTRE }, contexte)).toBe(
      AUTRE,
    );
  });

  it('rend null plutôt que de choisir au hasard quand le rôle n’a pas de titulaire', () => {
    expect(
      resoudreResponsable({ role: ROLES.HR_OFFICER, responsableId: null }, contexte),
    ).toBeNull();
  });

  it('rend null quand l’employé n’a pas de manager', () => {
    expect(
      resoudreResponsable(
        { role: ROLES.MANAGER, responsableId: null },
        { managerId: null, titulaires: {} },
      ),
    ).toBeNull();
  });
});

describe('peutCocher (CA-5)', () => {
  const tache = { responsableId: MANAGER, automatique: false };

  it('le responsable coche la sienne', () => {
    expect(peutCocher(tache, { employeId: MANAGER, estRh: false })).toBe(true);
  });

  it('un autre ne coche pas celle du voisin', () => {
    expect(peutCocher(tache, { employeId: AUTRE, estRh: false })).toBe(false);
  });

  it('les RH soldent une checklist dont le responsable n’est plus là', () => {
    expect(
      peutCocher({ responsableId: null, automatique: false }, { employeId: AUTRE, estRh: true }),
    ).toBe(true);
  });

  it('personne ne coche une tâche automatique, RH compris', () => {
    expect(
      peutCocher(
        { responsableId: MANAGER, automatique: true },
        { employeId: MANAGER, estRh: true },
      ),
    ).toBe(false);
  });

  it('un compte sans dossier employé ne coche rien', () => {
    expect(peutCocher(tache, { employeId: null, estRh: false })).toBe(false);
  });
});

describe('tacheModeleSchema', () => {
  it('exige un rôle ou une personne, exactement un des deux', () => {
    const base = { libelle: 'Préparer le poste', decalageJours: 0 };

    expect(tacheModeleSchema.safeParse({ ...base, role: ROLES.MANAGER }).success).toBe(true);
    expect(tacheModeleSchema.safeParse({ ...base, responsableId: RH }).success).toBe(true);
    // Une tâche sans responsable n'est la tâche de personne.
    expect(tacheModeleSchema.safeParse(base).success).toBe(false);
    expect(
      tacheModeleSchema.safeParse({ ...base, role: ROLES.MANAGER, responsableId: RH }).success,
    ).toBe(false);
  });

  it('refuse un rôle hors de la liste close', () => {
    expect(
      tacheModeleSchema.safeParse({ libelle: 'x', decalageJours: 0, role: ROLES.AUDITOR }).success,
    ).toBe(false);
    expect(
      tacheModeleSchema.safeParse({ libelle: 'x', decalageJours: 0, role: ROLES.OPERATOR }).success,
    ).toBe(false);
  });

  it('borne le décalage', () => {
    expect(
      tacheModeleSchema.safeParse({ libelle: 'x', decalageJours: 9999, role: ROLES.MANAGER })
        .success,
    ).toBe(false);
  });
});

describe('MODELES_PAR_DEFAUT', () => {
  it('propose les deux modèles, tous responsables désignés', () => {
    for (const taches of Object.values(MODELES_PAR_DEFAUT)) {
      expect(taches.length).toBeGreaterThan(0);
      for (const tache of taches) {
        expect(tache.role !== null || tache.responsableId !== null).toBe(true);
      }
    }
  });
});

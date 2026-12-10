import { describe, expect, it } from 'vitest';
import {
  CODE_STRUCTURE_MAX,
  codeStructureSchema,
  creerDepartementSchema,
  creerGradeSchema,
  creerSiteSchema,
  modifierDepartementSchema,
  modifierSiteSchema,
} from './structure.schema';

/**
 * Contrats de saisie de la structure organisationnelle (HRP-033).
 *
 * Ce qui se vérifie ici tient à ce que l'écran de `HRP-034` et l'API
 * partagent ces schémas : une règle écrite une seule fois ne peut pas diverger
 * entre les deux.
 */

const SITE = {
  code: 'tunis',
  nom: 'Siège de Tunis',
  pays: 'tn',
  ville: 'Tunis',
  fuseau: 'Africa/Tunis',
};

describe('code de structure', () => {
  it('normalise en majuscules', () => {
    expect(codeStructureSchema.parse('  tunis ')).toBe('TUNIS');
  });

  it('accepte tiret et souligné', () => {
    expect(codeStructureSchema.parse('rh_paris-01')).toBe('RH_PARIS-01');
  });

  it('refuse un code vide, trop long ou ponctué', () => {
    expect(codeStructureSchema.safeParse('').success).toBe(false);
    expect(codeStructureSchema.safeParse('a'.repeat(CODE_STRUCTURE_MAX + 1)).success).toBe(false);
    expect(codeStructureSchema.safeParse('rh paris').success).toBe(false);
    expect(codeStructureSchema.safeParse('-rh').success).toBe(false);
  });
});

describe('site — CA-4', () => {
  it('exige le fuseau horaire', () => {
    const { fuseau: _fuseau, ...sansFuseau } = SITE;
    expect(creerSiteSchema.safeParse(sansFuseau).success).toBe(false);
  });

  it('refuse un fuseau que le moteur ne connaît pas', () => {
    expect(creerSiteSchema.safeParse({ ...SITE, fuseau: 'Mars/Olympus' }).success).toBe(false);
  });

  it('accepte un fuseau IANA et normalise le pays', () => {
    expect(creerSiteSchema.parse(SITE)).toMatchObject({
      code: 'TUNIS',
      pays: 'TN',
      fuseau: 'Africa/Tunis',
    });
  });

  it('ne laisse pas renommer le code après coup', () => {
    // Le code est la référence stable que citent les dossiers et les fichiers
    // d'import : il n'est pas dans le schéma de modification, et une tentative
    // est ignorée plutôt que de délier silencieusement ce qui le cite.
    expect(modifierSiteSchema.parse({ code: 'AUTRE', nom: 'Tunis' })).toEqual({ nom: 'Tunis' });
  });
});

describe('département', () => {
  it('accepte une racine sans parent', () => {
    expect(creerDepartementSchema.parse({ code: 'DIR', nom: 'Direction' })).toMatchObject({
      code: 'DIR',
    });
  });

  it('refuse un parent qui n’est pas un identifiant', () => {
    expect(
      creerDepartementSchema.safeParse({ code: 'DIR', nom: 'Direction', parentId: 'racine' })
        .success,
    ).toBe(false);
  });

  it('laisse détacher explicitement', () => {
    expect(modifierDepartementSchema.parse({ parentId: null })).toEqual({ parentId: null });
  });
});

describe('grade', () => {
  const GRADE = { code: 'G4', nom: 'Senior', niveau: 4 };

  it('transporte la fourchette en chaîne décimale', () => {
    expect(
      creerGradeSchema.parse({ ...GRADE, salaireMin: '2500.10', salaireMax: '4200.20' }),
    ).toMatchObject({ salaireMin: '2500.10', salaireMax: '4200.20' });
  });

  it('refuse un nombre à virgule flottante', () => {
    // `0.1 + 0.2` ne fait pas `0.3` : une fourchette salariale ne voyage pas
    // en `number`.
    expect(creerGradeSchema.safeParse({ ...GRADE, salaireMin: 2500.1 }).success).toBe(false);
  });

  it('refuse plus de deux décimales et un montant négatif', () => {
    expect(creerGradeSchema.safeParse({ ...GRADE, salaireMin: '2500.123' }).success).toBe(false);
    expect(creerGradeSchema.safeParse({ ...GRADE, salaireMin: '-1' }).success).toBe(false);
  });

  it('refuse une fourchette à l’envers', () => {
    const resultat = creerGradeSchema.safeParse({
      ...GRADE,
      salaireMin: '4200.00',
      salaireMax: '2500.00',
    });
    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.path).toEqual(['salaireMax']);
  });

  it('refuse un rang hors bornes ou décimal', () => {
    expect(creerGradeSchema.safeParse({ ...GRADE, niveau: 0 }).success).toBe(false);
    expect(creerGradeSchema.safeParse({ ...GRADE, niveau: 1000 }).success).toBe(false);
    expect(creerGradeSchema.safeParse({ ...GRADE, niveau: 2.5 }).success).toBe(false);
  });
});

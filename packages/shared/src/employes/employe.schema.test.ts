import { describe, expect, it } from 'vitest';
import { CHAMPS_EMPLOYE_OUVRABLES } from './champs.schema';
import {
  CLES_COORDONNEES,
  EMPLOYE_STATUTS,
  REFUS_EMPLOYE,
  STATUT_INITIAL,
  STATUT_TERMINAL,
  changerStatutEmployeSchema,
  compteDansLEffectif,
  creerEmployeSchema,
  modifierEmployeSchema,
  transitionAutorisee,
  transitionsDepuis,
  type EmployeStatut,
} from './employe.schema';

/**
 * L'entité Employé (HRP-036).
 *
 * La machine à états s'éprouve **sans base** : elle décide de l'éligibilité
 * aux campagnes, de l'affichage dans l'organigramme et de l'activité du
 * compte, et une règle de cette portée doit pouvoir être relue d'un coup
 * d'œil. Les contraintes que seule PostgreSQL peut tenir — unicité par
 * entreprise, refus d'un rattachement archivé — sont dans
 * `employes.int.spec.ts`.
 */

const VALIDE = {
  matricule: 'e-001',
  prenom: 'Amina',
  nom: 'Ben Salah',
  emailPro: 'amina@entreprise.tn',
  poste: 'Développeuse',
  departementId: '01930000-0000-7000-8000-0000000000d1',
  siteId: '01930000-0000-7000-8000-0000000000e1',
  dateEmbauche: '2026-03-01',
};

describe('machine à états (RG-EMP-01, CA-1, CA-2)', () => {
  it('ne connaît que quatre statuts', () => {
    expect(EMPLOYE_STATUTS).toEqual(['PRE_ONBOARDING', 'ACTIVE', 'NOTICE', 'LEFT']);
  });

  it('autorise chaque pas en avant du cycle de vie', () => {
    expect(transitionAutorisee('PRE_ONBOARDING', 'ACTIVE')).toBe(true);
    expect(transitionAutorisee('ACTIVE', 'NOTICE')).toBe(true);
    expect(transitionAutorisee('NOTICE', 'LEFT')).toBe(true);
  });

  it('CA-2 — refuse « parti » vers « actif »', () => {
    expect(transitionAutorisee('LEFT', 'ACTIVE')).toBe(false);
    expect(transitionsDepuis('LEFT')).toEqual([]);
  });

  it('refuse **tout** retour en arrière, pas seulement celui du critère', () => {
    // C'est l'intérêt d'un ordre plutôt que d'une table de couples : on ne
    // peut pas oublier un cas.
    expect(transitionAutorisee('NOTICE', 'ACTIVE')).toBe(false);
    expect(transitionAutorisee('ACTIVE', 'PRE_ONBOARDING')).toBe(false);
    expect(transitionAutorisee('LEFT', 'NOTICE')).toBe(false);
  });

  it('refuse la transition vers soi-même : il n’y a rien à consigner', () => {
    for (const statut of EMPLOYE_STATUTS) {
      expect(transitionAutorisee(statut, statut)).toBe(false);
    }
  });

  it('laisse partir une recrue qui ne s’est jamais présentée', () => {
    // Sans ce saut, il faudrait inscrire au journal une activité qui n'a pas
    // eu lieu pour pouvoir enregistrer un départ qui, lui, a eu lieu.
    expect(transitionAutorisee('PRE_ONBOARDING', 'LEFT')).toBe(true);
    expect(transitionAutorisee('ACTIVE', 'LEFT')).toBe(true);
  });

  it('ne compte pas un parti dans l’effectif, mais compte un pré-intégration', () => {
    expect(compteDansLEffectif('LEFT')).toBe(false);
    expect(compteDansLEffectif(STATUT_INITIAL)).toBe(true);
    expect(compteDansLEffectif('NOTICE')).toBe(true);
  });

  it('nomme un statut initial et un statut terminal cohérents avec l’ordre', () => {
    expect(STATUT_INITIAL).toBe(EMPLOYE_STATUTS[0]);
    expect(STATUT_TERMINAL).toBe(EMPLOYE_STATUTS[EMPLOYE_STATUTS.length - 1]);
    expect(transitionsDepuis(STATUT_INITIAL)).toEqual(['ACTIVE', 'NOTICE', 'LEFT']);
  });
});

describe('changement de statut', () => {
  it('exige une date de départ pour un départ', () => {
    const resultat = changerStatutEmployeSchema.safeParse({ statut: 'LEFT' });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_EMPLOYE.DATE_SORTIE_REQUISE);
  });

  it('refuse une date de départ sur un statut qui n’en porte pas', () => {
    const resultat = changerStatutEmployeSchema.safeParse({
      statut: 'ACTIVE',
      dateSortie: '2026-06-30',
    });

    expect(resultat.success).toBe(false);
    expect(resultat.error?.issues[0]?.message).toBe(REFUS_EMPLOYE.DATE_SORTIE_INATTENDUE);
  });

  it('accepte un départ daté', () => {
    expect(
      changerStatutEmployeSchema.safeParse({ statut: 'LEFT', dateSortie: '2026-06-30' }).success,
    ).toBe(true);
  });
});

describe('création d’un dossier', () => {
  it('normalise le matricule, comme les codes de structure', () => {
    expect(creerEmployeSchema.parse(VALIDE).matricule).toBe('E-001');
  });

  it('n’accepte ni statut ni compte en entrée', () => {
    const resultat = creerEmployeSchema.parse({
      ...VALIDE,
      statut: 'ACTIVE',
      userId: '01930000-0000-7000-8000-0000000000c1',
    }) as Record<string, unknown>;

    // Un dossier naît en pré-intégration, et le lien au compte passe par
    // l'invitation (`HRP-038`), jamais par un champ de formulaire.
    expect(resultat['statut']).toBeUndefined();
    expect(resultat['userId']).toBeUndefined();
  });

  it('accepte au plus un manager, et pas d’équipe en entrée', () => {
    const sansManager = creerEmployeSchema.parse(VALIDE);
    expect(sansManager.managerId).toBeUndefined();

    const avecManager = creerEmployeSchema.parse({
      ...VALIDE,
      managerId: '01930000-0000-7000-8000-0000000000a1',
    });
    expect(typeof avecManager.managerId).toBe('string');
  });

  it('exige un département et un site, le grade restant facultatif', () => {
    const { departementId: _d, ...sansDepartement } = VALIDE;
    expect(creerEmployeSchema.safeParse(sansDepartement).success).toBe(false);
    expect(creerEmployeSchema.safeParse(VALIDE).success).toBe(true);
  });

  it('refuse une date d’embauche qui n’est pas une date civile', () => {
    expect(
      creerEmployeSchema.safeParse({ ...VALIDE, dateEmbauche: '2026-03-01T09:00:00Z' }).success,
    ).toBe(false);
  });

  it('ne laisse modifier ni le matricule, ni la date d’embauche, ni le statut', () => {
    const resultat = modifierEmployeSchema.parse({
      poste: 'Lead',
      matricule: 'AUTRE',
      dateEmbauche: '2020-01-01',
      statut: 'LEFT',
    }) as Record<string, unknown>;

    expect(resultat['matricule']).toBeUndefined();
    expect(resultat['dateEmbauche']).toBeUndefined();
    expect(resultat['statut']).toBeUndefined();
  });
});

describe('cohérence avec la liste blanche de HRP-035', () => {
  /**
   * Le test qui justifie l'export de `CLES_COORDONNEES`.
   *
   * `HRP-035` ouvre des champs **de ce dossier** à la saisie de l'employé. Si
   * les deux listes divergent, une case cochée dans `CFG-SET-001` n'ouvre
   * rien du tout — une panne silencieuse, découverte par un employé qui
   * n'arrive pas à corriger son adresse.
   */
  it('ouvre exactement les champs que le dossier porte', () => {
    expect([...CLES_COORDONNEES].sort()).toEqual([...CHAMPS_EMPLOYE_OUVRABLES].sort());
  });
});

describe('statuts : exhaustivité', () => {
  it('range chaque statut, sans trou ni doublon', () => {
    const rangs = EMPLOYE_STATUTS.map(
      (statut: EmployeStatut) =>
        EMPLOYE_STATUTS.filter((autre) => transitionAutorisee(autre, statut)).length,
    );

    // Chaque statut est atteignable depuis exactement les statuts qui le
    // précèdent : 0 pour le premier, 3 pour le dernier.
    expect(rangs).toEqual([0, 1, 2, 3]);
  });
});

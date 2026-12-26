import { describe, expect, it } from 'vitest';
import {
  CODE_ROLE,
  PERMISSION_IRREPARABLE,
  codeDeRole,
  confirmationManquante,
  diffPermissions,
  diffVide,
  dupliquerRoleSchema,
  majPermissionsSchema,
  permissionsDOrigine,
  rangerParDomaine,
  resteUnConfigurateur,
  roleModifiable,
  sensiblesAjoutees,
  type PermissionMatrice,
  type RolePorteur,
} from './matrice';
import { PERMISSIONS, ROLES, type Permission } from './permissions';

const P = PERMISSIONS;

describe('diffPermissions', () => {
  it('nomme ce qui entre et ce qui sort', () => {
    const diff = diffPermissions(
      [P.EMPLOYES_FICHE_CONSULTER, P.CONGES_DEMANDE_VALIDER],
      [P.EMPLOYES_FICHE_CONSULTER, P.EMPLOYES_SALAIRE_CONSULTER],
    );

    expect(diff.ajoutees).toEqual([P.EMPLOYES_SALAIRE_CONSULTER]);
    expect(diff.retirees).toEqual([P.CONGES_DEMANDE_VALIDER]);
  });

  /*
   * L'ordre est celui du catalogue, pas celui de la requête : c'est lui que
   * l'aperçu et l'entrée d'audit relisent, et deux diffs identiques doivent
   * se comparer.
   */
  it('range dans l’ordre du catalogue, quel que soit celui de la requête', () => {
    const avant: Permission[] = [];
    const apres = [P.SECURITE_JOURNAL_CONSULTER, P.MOI_DOSSIER_CONSULTER];

    expect(diffPermissions(avant, apres).ajoutees).toEqual([
      P.MOI_DOSSIER_CONSULTER,
      P.SECURITE_JOURNAL_CONSULTER,
    ]);
    expect(diffPermissions(avant, [...apres].reverse()).ajoutees).toEqual([
      P.MOI_DOSSIER_CONSULTER,
      P.SECURITE_JOURNAL_CONSULTER,
    ]);
  });

  it('dit qu’un jeu inchangé n’a rien à écrire', () => {
    const jeu = [P.EMPLOYES_FICHE_CONSULTER];
    expect(diffVide(diffPermissions(jeu, [...jeu]))).toBe(true);
  });
});

describe('permissions sensibles — CA-3', () => {
  it('ne retient que celles qu’on ajoute', () => {
    const diff = diffPermissions([P.EMPLOYES_SALAIRE_MODIFIER], [P.EMPLOYES_SALAIRE_CONSULTER]);

    // Retirer `salaire.modifier` ne se confirme pas : refermer une porte ne
    // met personne en danger.
    expect(sensiblesAjoutees(diff)).toEqual([P.EMPLOYES_SALAIRE_CONSULTER]);
  });

  it('ignore une permission ordinaire', () => {
    const diff = diffPermissions([], [P.EMPLOYES_FICHE_CONSULTER]);
    expect(sensiblesAjoutees(diff)).toEqual([]);
  });

  it('exige que chaque sensible soit nommée, pas un drapeau global', () => {
    const diff = diffPermissions([], [P.EMPLOYES_SALAIRE_CONSULTER, P.PRIMES_PRIME_APPROUVER]);

    expect(confirmationManquante(diff, [P.EMPLOYES_SALAIRE_CONSULTER])).toEqual([
      P.PRIMES_PRIME_APPROUVER,
    ]);
    expect(
      confirmationManquante(diff, [P.EMPLOYES_SALAIRE_CONSULTER, P.PRIMES_PRIME_APPROUVER]),
    ).toEqual([]);
  });

  it('ne réclame rien quand aucune sensible n’est ajoutée', () => {
    expect(confirmationManquante(diffPermissions([], [P.MOI_DOSSIER_CONSULTER]), [])).toEqual([]);
  });
});

describe('resteUnConfigurateur — CA-4', () => {
  const admin: RolePorteur = {
    roleId: 'r-admin',
    permissions: [PERMISSION_IRREPARABLE],
    comptesActifs: 1,
  };
  const employe: RolePorteur = {
    roleId: 'r-employe',
    permissions: [P.MOI_DOSSIER_CONSULTER],
    comptesActifs: 12,
  };

  it('refuse de retirer la clé au dernier rôle qui la porte', () => {
    expect(resteUnConfigurateur([admin, employe], 'r-admin', [P.MOI_DOSSIER_CONSULTER])).toBe(
      false,
    );
  });

  it('laisse faire quand un autre rôle actif la porte encore', () => {
    const second: RolePorteur = {
      roleId: 'r-admin-2',
      permissions: [PERMISSION_IRREPARABLE],
      comptesActifs: 1,
    };

    expect(resteUnConfigurateur([admin, second], 'r-admin', [])).toBe(true);
  });

  /*
   * Le point de `HRP-024` repris ici : un rôle que personne n'occupe ne
   * rouvre rien. Le compter ferait passer pour administrable une entreprise
   * dont le seul administrateur n'a jamais accepté son invitation.
   */
  it('ne compte pas un rôle sans compte actif', () => {
    const fantome: RolePorteur = {
      roleId: 'r-fantome',
      permissions: [PERMISSION_IRREPARABLE],
      comptesActifs: 0,
    };

    expect(resteUnConfigurateur([admin, fantome], 'r-admin', [])).toBe(false);
  });

  /*
   * La règle est un invariant de population, pas une interdiction
   * d'auto-retrait : la même panne commise sur le rôle du voisin verrouille
   * l'entreprise tout autant.
   */
  it('refuse aussi quand la clé est retirée au rôle d’un autre', () => {
    const autreAdmin: RolePorteur = {
      roleId: 'r-autre',
      permissions: [PERMISSION_IRREPARABLE],
      comptesActifs: 2,
    };

    expect(resteUnConfigurateur([autreAdmin, employe], 'r-autre', [])).toBe(false);
  });

  it('laisse le rôle modifié garder la clé', () => {
    expect(resteUnConfigurateur([admin, employe], 'r-admin', [PERMISSION_IRREPARABLE])).toBe(true);
  });
});

describe('rangerParDomaine', () => {
  const ligne = (code: Permission, domaine: string): PermissionMatrice => ({
    code,
    libelle: code,
    domaine: domaine as PermissionMatrice['domaine'],
    sensible: false,
  });

  it('range dans l’ordre déclaré et écarte les domaines vides', () => {
    const groupes = rangerParDomaine([
      ligne(P.SECURITE_JOURNAL_CONSULTER, 'securite'),
      ligne(P.MOI_DOSSIER_CONSULTER, 'moi'),
    ]);

    expect(groupes.map((groupe) => groupe.code)).toEqual(['moi', 'securite']);
    expect(groupes).toHaveLength(2);
  });
});

describe('schémas', () => {
  it('refuse un paramètre que personne ne lit', () => {
    const refus = majPermissionsSchema.safeParse({ permissions: [], confirme: true });
    expect(refus.success).toBe(false);
  });

  it('donne une confirmation vide par défaut', () => {
    expect(majPermissionsSchema.parse({ permissions: [] }).confirmerSensibles).toEqual([]);
  });

  it('refuse une permission inconnue', () => {
    expect(majPermissionsSchema.safeParse({ permissions: ['employes.tout.voir'] }).success).toBe(
      false,
    );
  });

  it('refuse un code de rôle en majuscules ou avec un espace', () => {
    expect(dupliquerRoleSchema.safeParse({ code: 'RH_Local', libelle: 'RH local' }).success).toBe(
      false,
    );
    expect(dupliquerRoleSchema.safeParse({ code: 'rh local', libelle: 'RH local' }).success).toBe(
      false,
    );
    expect(dupliquerRoleSchema.safeParse({ code: 'rh_local', libelle: 'RH local' }).success).toBe(
      true,
    );
  });
});

describe('Rôles ajustables', () => {
  it.each([
    [ROLES.HR_MANAGER, true, true],
    [ROLES.MANAGER, true, true],
    [ROLES.OWNER, true, false],
    [ROLES.TENANT_ADMIN, true, false],
    // Ses droits viennent du catalogue : les modifier en base ne ferait rien.
    [ROLES.EMPLOYEE, true, false],
    ['rh_local', false, true],
  ])('%s (fourni : %s) → modifiable : %s', (code, systeme, attendu) => {
    expect(roleModifiable({ code, systeme })).toBe(attendu);
  });

  it('ne connaît de jeu d’origine que pour un rôle fourni', () => {
    expect(permissionsDOrigine({ code: ROLES.HR_MANAGER, systeme: true })).toContain(
      PERMISSIONS.CONGES_DEMANDE_VALIDER,
    );
    expect(permissionsDOrigine({ code: 'rh_local', systeme: false })).toBeNull();
  });
});

describe('codeDeRole', () => {
  it.each([
    ['Chargée de paie', [], 'chargee_de_paie'],
    ['RH local', ['rh_local', 'rh_local_2'], 'rh_local_3'],
    ['2e niveau', [], 'role_2e_niveau'],
    ['R', [], 'role_r'],
    ['é'.repeat(120), [], 'e'.repeat(55)],
  ])('%s', (libelle, pris, attendu) => {
    const code = codeDeRole(libelle, pris);
    expect(code).toBe(attendu);
    expect(code).toMatch(CODE_ROLE);
  });

  it('rend un code valide même pour un nom sans lettre latine', () => {
    expect(codeDeRole('محاسب', [])).toMatch(CODE_ROLE);
  });
});

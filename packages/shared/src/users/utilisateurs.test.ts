import { describe, expect, it } from 'vitest';
import {
  CHAMPS_UTILISATEUR_ADMIN,
  GARDE_DERNIER_ADMINISTRATEUR,
  GARDE_DERNIER_PROPRIETAIRE,
  STATUTS_PILOTABLES_UTILISATEUR,
  changerRolesSchema,
  changerStatutUtilisateurSchema,
  utilisateursQuerySchema,
  verifierInvariantsAdministration,
  type CompteAdministrable,
} from './utilisateurs.schema';
import { ROLES } from '../auth/permissions';

/**
 * Garde-fous d'administration (HRP-024, CA-2).
 *
 * Une entreprise qui se verrouille elle-même est une panne dont on ne sort pas
 * par l'écran : il faut l'éditeur, une connexion à la base, et une confiance
 * qu'on vient d'entamer. D'où des règles pures, éprouvées ici cas par cas.
 */

const proprietaire: CompteAdministrable = {
  userId: 'u-proprio',
  statut: 'ACTIVE',
  roles: [ROLES.OWNER],
};
const administrateur: CompteAdministrable = {
  userId: 'u-admin',
  statut: 'ACTIVE',
  roles: [ROLES.TENANT_ADMIN],
};
const salarie: CompteAdministrable = {
  userId: 'u-salarie',
  statut: 'ACTIVE',
  roles: [ROLES.EMPLOYEE],
};

describe('Garde-fous d’administration', () => {
  describe('dernier Propriétaire', () => {
    it('refuse au dernier Propriétaire de se retirer son rôle', () => {
      const refus = verifierInvariantsAdministration(
        [proprietaire, administrateur, salarie],
        { userId: 'u-proprio', roles: [ROLES.EMPLOYEE] },
        'u-proprio',
      );

      expect(refus).toEqual({ regle: GARDE_DERNIER_PROPRIETAIRE, surSoiMeme: true });
    });

    /**
     * La règle porte sur la **population**, pas sur l'acteur : la même panne
     * commise sur le compte du voisin doit être refusée de la même façon.
     */
    it('refuse à un administrateur de retirer le rôle du dernier Propriétaire', () => {
      const refus = verifierInvariantsAdministration(
        [proprietaire, administrateur],
        { userId: 'u-proprio', roles: [] },
        'u-admin',
      );

      expect(refus).toEqual({ regle: GARDE_DERNIER_PROPRIETAIRE, surSoiMeme: false });
    });

    it('refuse de désactiver le dernier Propriétaire', () => {
      const refus = verifierInvariantsAdministration([proprietaire, administrateur], {
        userId: 'u-proprio',
        statut: 'DISABLED',
      });

      expect(refus?.regle).toBe(GARDE_DERNIER_PROPRIETAIRE);
    });

    it('laisse passer quand un autre Propriétaire actif reste', () => {
      const second: CompteAdministrable = {
        userId: 'u-proprio-2',
        statut: 'ACTIVE',
        roles: [ROLES.OWNER],
      };

      expect(
        verifierInvariantsAdministration([proprietaire, second], {
          userId: 'u-proprio',
          roles: [ROLES.EMPLOYEE],
        }),
      ).toBeNull();
    });

    /**
     * Un Propriétaire qui n'a jamais accepté son invitation ne peut rouvrir
     * l'accès de personne : il ne tient aucun invariant.
     */
    it('ne compte pas un Propriétaire encore invité', () => {
      const invite: CompteAdministrable = {
        userId: 'u-proprio-2',
        statut: 'INVITED',
        roles: [ROLES.OWNER],
      };

      expect(
        verifierInvariantsAdministration([proprietaire, invite], {
          userId: 'u-proprio',
          statut: 'DISABLED',
        })?.regle,
      ).toBe(GARDE_DERNIER_PROPRIETAIRE);
    });
  });

  describe('dernier administrateur', () => {
    it('refuse de retirer le dernier rôle d’administration', () => {
      const refus = verifierInvariantsAdministration(
        [{ userId: 'u-admin', statut: 'ACTIVE', roles: [ROLES.TENANT_ADMIN] }, salarie],
        { userId: 'u-admin', roles: [ROLES.HR_MANAGER] },
        'u-admin',
      );

      expect(refus).toEqual({ regle: GARDE_DERNIER_ADMINISTRATEUR, surSoiMeme: true });
    });

    /**
     * Perdre le dernier Propriétaire, c'est aussi perdre le dernier
     * administrateur. C'est le Propriétaire qu'il faut nommer : le message
     * doit dire ce qu'on vient de casser, pas sa conséquence la plus large.
     */
    it('nomme le Propriétaire plutôt que l’administrateur quand les deux tombent', () => {
      const refus = verifierInvariantsAdministration([proprietaire], {
        userId: 'u-proprio',
        roles: [],
      });

      expect(refus?.regle).toBe(GARDE_DERNIER_PROPRIETAIRE);
    });

    it('laisse un administrateur se retirer son rôle s’il en reste un autre', () => {
      const second: CompteAdministrable = {
        userId: 'u-admin-2',
        statut: 'ACTIVE',
        roles: [ROLES.TENANT_ADMIN],
      };

      expect(
        verifierInvariantsAdministration([proprietaire, administrateur, second], {
          userId: 'u-admin',
          roles: [ROLES.EMPLOYEE],
        }),
      ).toBeNull();
    });
  });

  /**
   * Une entreprise qui vient de naître n'a qu'un Propriétaire `invité`
   * (`HRP-020`). Le garde-fou y bloquerait toute attribution de rôle, pour
   * protéger un invariant qui n'est pas encore tenu.
   */
  it('n’empêche rien dans une entreprise dont le Propriétaire n’a pas encore accepté', () => {
    const population: CompteAdministrable[] = [
      { userId: 'u-proprio', statut: 'INVITED', roles: [ROLES.OWNER] },
      { userId: 'u-rh', statut: 'ACTIVE', roles: [ROLES.HR_MANAGER] },
    ];

    expect(
      verifierInvariantsAdministration(population, {
        userId: 'u-rh',
        roles: [ROLES.HR_OFFICER],
      }),
    ).toBeNull();
  });

  it('ne laisse pas repasser un compte au statut « invité »', () => {
    expect(STATUTS_PILOTABLES_UTILISATEUR).toEqual(['ACTIVE', 'DISABLED']);
    expect(changerStatutUtilisateurSchema.safeParse({ statut: 'INVITED' }).success).toBe(false);
    expect(changerStatutUtilisateurSchema.safeParse({ statut: 'DISABLED' }).success).toBe(true);
  });
});

describe('Contrats de l’écran d’administration', () => {
  it('accepte un jeu de rôles vide : retirer tous ses rôles reste un geste légitime', () => {
    expect(changerRolesSchema.safeParse({ roles: [] }).success).toBe(true);
  });

  it('traite une recherche blanche comme absente', () => {
    const query = utilisateursQuerySchema.parse({ recherche: '   ' });
    expect(query.recherche).toBeUndefined();
  });

  it('n’expose aucun secret dans la ligne affichée', () => {
    expect(CHAMPS_UTILISATEUR_ADMIN).not.toContain('passwordHash');
    expect(CHAMPS_UTILISATEUR_ADMIN).not.toContain('mfaSecret');
    expect(CHAMPS_UTILISATEUR_ADMIN).toContain('roles');
    expect(CHAMPS_UTILISATEUR_ADMIN).toContain('derniereConnexion');
  });
});

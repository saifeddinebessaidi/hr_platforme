import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, SYSTEM_ROLES } from '../auth/permissions';
import { computeEffectiveRights, platformOperatorRights } from '../auth/rights';
import { SCOPES } from '../auth/permissions';
import { NAVIGATION, navigationCoherente, navigationPour, permissionDuChemin } from './menu';

/**
 * Navigation dérivée des permissions (HRP-031).
 *
 * Éprouvée comme une fonction pure, combinaison de rôles par combinaison :
 * c'est la règle qui décide de ce que chacun voit en arrivant, et elle doit
 * pouvoir se lire sans navigateur.
 */

/** Permissions effectives d'un cumul de rôles système, rôle Employé compris. */
function permissionsDeRoles(...codes: readonly string[]): readonly string[] {
  const attributions = codes.map((code) => {
    const role = SYSTEM_ROLES.find((definition) => definition.code === code);
    return {
      roleCode: code,
      scope: role?.defaultScope ?? SCOPES.PROPRE,
      permissions: role?.permissions ?? [],
    };
  });

  return [...computeEffectiveRights(attributions).keys()];
}

const idsDe = (permissions: readonly string[]): readonly string[] =>
  navigationPour(permissions).map((entree) => entree.id);

describe('descripteur de navigation', () => {
  it('n’adosse chaque entrée qu’à une permission du catalogue', () => {
    expect(navigationCoherente()).toBe(true);
  });

  it('ne déclare aucun identifiant ni aucun chemin en double', () => {
    expect(new Set(NAVIGATION.map((entree) => entree.id)).size).toBe(NAVIGATION.length);
    expect(new Set(NAVIGATION.map((entree) => entree.href)).size).toBe(NAVIGATION.length);
  });

  /**
   * `null` ouvre une entrée à tout le monde : la liste doit rester courte et
   * explicite, sinon le refus par défaut se perd entrée après entrée.
   */
  it('ne laisse sans permission que le tableau de bord et les notifications', () => {
    const ouvertes = NAVIGATION.filter((entree) => entree.permissionRequise === null).map(
      (entree) => entree.id,
    );

    expect(ouvertes).toEqual(['tableauDeBord', 'notifications']);
  });

  it('retrouve la permission qui ouvre un chemin', () => {
    expect(permissionDuChemin('/parametres/journal-audit')).toBe(
      PERMISSIONS.SECURITE_JOURNAL_CONSULTER,
    );
    expect(permissionDuChemin('/tableau-de-bord')).toBeNull();
    // Un chemin hors navigation se distingue d'une entrée ouverte à tous.
    expect(permissionDuChemin('/console/entreprises')).toBeUndefined();
  });
});

describe('CA-1 — une permission absente masque son entrée', () => {
  it('masque les paramètres de congés à qui ne peut pas les configurer', () => {
    const sansConfiguration = permissionsDeRoles(ROLES.EMPLOYEE);

    expect(sansConfiguration).not.toContain(PERMISSIONS.CONGES_POLITIQUE_CONFIGURER);
    expect(idsDe(sansConfiguration)).not.toContain('parametresConges');
  });

  it('la montre au responsable RH, qui la détient', () => {
    const rh = permissionsDeRoles(ROLES.HR_MANAGER);

    expect(rh).toContain(PERMISSIONS.CONGES_POLITIQUE_CONFIGURER);
    expect(idsDe(rh)).toContain('parametresConges');
  });
});

describe('CA-2 — un employé sans autre rôle', () => {
  const employe = permissionsDeRoles(ROLES.EMPLOYEE);

  it('voit son espace, ses congés, sa performance et ses notifications', () => {
    expect(idsDe(employe)).toEqual([
      'tableauDeBord',
      'monEspace',
      'notifications',
      'conges',
      'performance',
      // `HRP-125` — `moi.primes.consulter` est accordée à tous : la
      // politique d'entreprise, fermée par défaut, ferme l'écran par la
      // **forme** (`MesPrimes` fermé n'a aucun champ de montant), et l'écran
      // dit pourquoi plutôt que de disparaître (`HRP-069`).
      'mesPrimes',
      // `HRP-126` — lire ses objectifs et renseigner leur avancement.
      'mesObjectifs',
      // `HRP-112` — **« Postes » a disparu, « Postes ouverts » l'a
      // remplacée**, et c'est la décision que `HRP-108` renvoyait ici.
      // `postes.demande.consulter` ouvrait `POS-LST-001` à un salarié qui
      // n'y lisait, sous sa portée `propre`, que les demandes dont il est
      // manager recruteur — presque jamais rien. Ce qu'il vient chercher
      // est le marché interne (`POS-INT-001`), désigné par
      // `postes.candidature.soumettre`.
      'postesOuverts',
    ]);
  });

  it('ne voit ni annuaire, ni rapports, ni paramètres, ni journal d’audit', () => {
    const vues = idsDe(employe);

    for (const masquee of [
      'employes',
      'rapports',
      'parametres',
      'parametresUtilisateurs',
      'parametresRoles',
      'journalAudit',
    ]) {
      expect(vues).not.toContain(masquee);
    }
  });
});

describe('CA-3 — cumul de rôles', () => {
  const manager = permissionsDeRoles(ROLES.MANAGER);
  const rh = permissionsDeRoles(ROLES.HR_MANAGER);
  const cumul = permissionsDeRoles(ROLES.MANAGER, ROLES.HR_MANAGER);

  it('rend l’union des deux jeux d’entrées', () => {
    const attendu = new Set([...idsDe(manager), ...idsDe(rh)]);
    expect(new Set(idsDe(cumul))).toEqual(attendu);
  });

  it('ne rend aucun doublon', () => {
    const vues = idsDe(cumul);
    expect(new Set(vues).size).toBe(vues.length);
  });

  it('conserve l’ordre d’affichage déclaré, quel que soit le cumul', () => {
    const rangs = idsDe(cumul).map((id) => NAVIGATION.findIndex((entree) => entree.id === id));
    expect(rangs).toEqual([...rangs].sort((a, b) => a - b));
  });
});

describe('cas limites', () => {
  it('ne rend que les entrées ouvertes à tous quand aucune permission n’est détenue', () => {
    expect(idsDe([])).toEqual(['tableauDeBord', 'notifications']);
  });

  /**
   * Un opérateur plateforme n'a aucune permission RH : il ne doit rien voir de
   * l'application cliente. Sa console a son propre gabarit (`HRP-019`).
   */
  it('ne montre aucune entrée RH à un opérateur plateforme', () => {
    // Ses droits réels, et non ceux d'un rôle cumulé au rôle Employé : un
    // opérateur n'est l'employé d'aucune entreprise (`HRP-022`).
    const operateur = [...platformOperatorRights().keys()];

    expect(idsDe(operateur)).toEqual(['tableauDeBord', 'notifications']);
  });

  it('ignore une permission inconnue plutôt que d’ouvrir une entrée', () => {
    expect(idsDe(['conges.demande.tout_faire'])).toEqual(['tableauDeBord', 'notifications']);
  });
});

import { PERMISSIONS, type ApercuMatrice, type MatriceRoles, type RoleMatrice } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { MatriceRolesEcran } from './matrice-roles';
import { render, screen, within } from '@/test/render';

/**
 * Écran `CFG-ROL-001` — matrice rôles et permissions (`HRP-098`).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : la grille et la
 * portée (`CA-1`), le rôle système fermé mais duplicable (`CA-2`), la
 * confirmation nommée d'une permission sensible (`CA-3`), l'aperçu sans
 * lequel rien ne s'enregistre (`CA-5`), et la lecture seule de qui ne fait
 * que consulter.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { permissions } = vi.hoisted(() => ({ permissions: vi.fn() }));
vi.mock('@/components/layout/contexte-utilisateur', () => ({ usePermissions: permissions }));

const ADMIN: RoleMatrice = {
  id: 'r-admin',
  code: 'tenant_admin',
  libelle: 'Administrateur',
  systeme: true,
  porteesAutorisees: ['ENTREPRISE'],
  porteeParDefaut: 'ENTREPRISE',
  permissions: [PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER],
  comptesActifs: 1,
  attributions: 1,
};

const PERSONNALISE: RoleMatrice = {
  id: 'r-custom',
  code: 'rh_local',
  libelle: 'RH local',
  systeme: false,
  porteesAutorisees: ['DEPARTEMENT', 'ENTREPRISE'],
  porteeParDefaut: 'DEPARTEMENT',
  permissions: [PERMISSIONS.EMPLOYES_FICHE_CONSULTER],
  comptesActifs: 3,
  attributions: 4,
};

const MATRICE: MatriceRoles = {
  domaines: [
    {
      code: 'employes',
      libelle: 'Employés',
      permissions: [
        {
          code: PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
          libelle: 'Consulter une fiche employé',
          domaine: 'employes',
          sensible: false,
        },
        {
          code: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
          libelle: 'Consulter un salaire',
          domaine: 'employes',
          sensible: true,
        },
      ],
    },
    {
      code: 'administration',
      libelle: 'Administration',
      permissions: [
        {
          code: PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER,
          libelle: 'Configurer les rôles',
          domaine: 'administration',
          sensible: true,
        },
      ],
    },
  ],
  roles: [ADMIN, PERSONNALISE],
};

const APERCU: ApercuMatrice = {
  roleId: PERSONNALISE.id,
  comptesConcernes: 3,
  ajoutees: [
    {
      code: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
      libelle: 'Consulter un salaire',
      domaine: 'employes',
      sensible: true,
    },
  ],
  retirees: [],
  aConfirmer: [PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
  verrouillerait: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue(
    new Set([
      PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER,
      PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER,
    ]),
  );
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin.includes('/apercu')) return Promise.resolve(APERCU);
    if (chemin === '/roles/matrice') return Promise.resolve(MATRICE);
    return Promise.resolve({});
  });
});

describe('CFG-ROL-001', () => {
  it('range les permissions par domaine et montre la portée du rôle — CA-1', async () => {
    render(<MatriceRolesEcran />);
    const table = await screen.findByRole('table');

    expect(within(table).getByRole('columnheader', { name: /Administrateur/ })).toHaveTextContent(
      'Entreprise',
    );
    expect(within(table).getByText('RH local')).toBeInTheDocument();
    expect(within(table).getByText('Employés')).toBeInTheDocument();
    expect(within(table).getByText('Administration')).toBeInTheDocument();
    expect(
      within(table).getByRole('rowheader', { name: /Consulter un salaire/ }),
    ).toHaveTextContent('sensible');
  });

  it('coche ce que chaque rôle accorde, et ferme toutes les cases au repos', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');

    const fiche = screen.getByRole('checkbox', {
      name: 'Consulter une fiche employé — RH local',
    });
    expect(fiche).toBeChecked();
    // Tant qu'aucune colonne n'est ouverte, rien n'est modifiable : la
    // matrice se lit avant de s'éditer.
    expect(fiche).toBeDisabled();
  });

  it('refuse l’édition d’un rôle système et propose de le dupliquer — CA-2', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');

    await userEvent.click(screen.getByRole('button', { name: 'Voir' }));

    expect(screen.getByText(/ne se modifie pas/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dupliquer pour personnaliser' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Configurer les rôles — Administrateur' }),
    ).toBeDisabled();
  });

  /*
   * `CA-5` — le bouton d'enregistrement n'existe pas avant l'aperçu : un
   * aperçu qu'on peut sauter n'est pas un aperçu (`HRP-057`).
   */
  it('n’offre l’enregistrement qu’après l’aperçu — CA-5', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));

    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Aperçu de l’impact' }));

    expect(await screen.findByText(/3 compte\(s\) concerné\(s\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeInTheDocument();
  });

  it('exige de confirmer chaque permission sensible — CA-3', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    await userEvent.click(screen.getByRole('button', { name: 'Aperçu de l’impact' }));

    const enregistrer = await screen.findByRole('button', { name: 'Enregistrer' });
    expect(enregistrer).toBeDisabled();
    expect(screen.getByText(/données confidentielles/)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('checkbox', { name: /J’accorde employes.salaire.consulter/ }),
    );
    expect(enregistrer).toBeEnabled();
  });

  it('envoie le jeu complet et les codes confirmés — CA-3, CA-7', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Consulter un salaire — RH local' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Aperçu de l’impact' }));
    await userEvent.click(
      await screen.findByRole('checkbox', { name: /J’accorde employes.salaire.consulter/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

    const appel = apiFetch.mock.calls.find(
      (args: unknown[]) => args[0] === '/roles/r-custom/permissions',
    );
    expect(appel).toBeDefined();
    const corps = JSON.parse(String((appel?.[1] as { body: string }).body)) as {
      permissions: string[];
      confirmerSensibles: string[];
    };
    expect(corps.permissions.sort()).toEqual([
      PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
      PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    ]);
    expect(corps.confirmerSensibles).toEqual([PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER]);
  });

  it('périme l’aperçu dès qu’on retouche la grille', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Modifier' }));
    await userEvent.click(screen.getByRole('button', { name: 'Aperçu de l’impact' }));
    await screen.findByRole('button', { name: 'Enregistrer' });

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Consulter une fiche employé — RH local' }),
    );

    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
  });

  it('n’ouvre aucune édition à qui ne fait que consulter', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER]));
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');

    expect(screen.queryByRole('button', { name: 'Modifier' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Voir' })).not.toBeInTheDocument();
  });

  it('filtre les lignes par la recherche', async () => {
    render(<MatriceRolesEcran />);
    await screen.findByRole('table');

    await userEvent.type(screen.getByLabelText('Rechercher une permission'), 'salaire');

    expect(screen.getByText('Consulter un salaire')).toBeInTheDocument();
    expect(screen.queryByText('Configurer les rôles')).not.toBeInTheDocument();
    // Un domaine vidé par la recherche ne s'affiche pas.
    expect(screen.queryByText('Administration')).not.toBeInTheDocument();
  });

  it('ne pose aucune violation d’accessibilité', async () => {
    const { container } = render(<MatriceRolesEcran />);
    await screen.findByRole('table');

    attendreAucuneViolation(container, 'CFG-ROL-001');
  });
});

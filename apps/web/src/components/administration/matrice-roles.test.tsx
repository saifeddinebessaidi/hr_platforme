import {
  PERMISSIONS,
  ROLES,
  type ApercuMatrice,
  type MatriceRoles,
  type RoleMatrice,
} from '@hrp/shared';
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
  ajuste: false,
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
  ajuste: false,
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

const RESPONSABLE: RoleMatrice = {
  ...PERSONNALISE,
  id: 'r-rh',
  code: ROLES.HR_MANAGER,
  libelle: 'Responsable RH',
  systeme: true,
  comptesActifs: 1,
};

const avecRoles = (...roles: RoleMatrice[]): void => {
  apiFetch.mockImplementation((chemin: string) =>
    Promise.resolve(chemin.includes('/apercu') ? APERCU : { ...MATRICE, roles }),
  );
};

/** Ouvre le rôle personnalisé, dans la vue par rôle. */
async function ouvrirRhLocal(): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: /RH local/ }));
}

const appelDe = (chemin: string): unknown =>
  (apiFetch.mock.calls.find((args: unknown[]) => args[0] === chemin)?.[1] as { body?: unknown })
    ?.body;

describe('CFG-ROL-001', () => {
  it('ouvre sur le Responsable RH, modifiable sans passer par une copie', async () => {
    avecRoles(ADMIN, RESPONSABLE, PERSONNALISE);
    render(<MatriceRolesEcran />);

    expect(await screen.findByRole('heading', { name: 'Responsable RH' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Consulter une fiche employé' })).toBeEnabled();
  });

  it('range les permissions par domaine et montre la portée du rôle — CA-1', async () => {
    render(<MatriceRolesEcran />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Vue d’ensemble' }));
    const table = await screen.findByRole('table');

    expect(within(table).getByRole('columnheader', { name: /Administrateur/ })).toHaveTextContent(
      'Entreprise',
    );
    expect(within(table).getByText('RH local')).toBeInTheDocument();
    expect(within(table).getByText('Employés')).toBeInTheDocument();
    expect(
      within(table).getByRole('rowheader', { name: /Consulter un salaire/ }),
    ).toHaveTextContent('sensible');
    const fiche = within(table).getByRole('checkbox', {
      name: 'Consulter une fiche employé — RH local',
    });
    expect(fiche).toBeChecked();
    expect(fiche).toBeDisabled();
  });

  it('verrouille le rôle Administrateur et propose d’en tirer un autre — CA-2', async () => {
    render(<MatriceRolesEcran />);
    await userEvent.click(await screen.findByRole('button', { name: /Administrateur/ }));

    expect(screen.getByRole('note')).toHaveTextContent(/verrouillé/);
    expect(screen.getByRole('button', { name: 'Créer à partir de ce rôle' })).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Configurer les rôles (sensible)' }),
    ).toBeDisabled();
  });

  it('n’enregistre qu’après l’aperçu et la confirmation nommée — CA-3, CA-5, CA-7', async () => {
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();
    await userEvent.click(screen.getByRole('checkbox', { name: /Consulter un salaire/ }));

    expect(screen.getByText('1 changement non enregistré')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Vérifier avant d’enregistrer' }));

    const enregistrer = await screen.findByRole('button', { name: 'Enregistrer' });
    expect(screen.getByText(/3 comptes concernés/)).toBeInTheDocument();
    expect(screen.getByText(/données confidentielles/)).toBeInTheDocument();
    expect(enregistrer).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'J’accorde Consulter un salaire' }));
    await userEvent.click(enregistrer);

    // L'objet lui-même : une chaîne serait encodée deux fois par `apiFetch`.
    const corps = appelDe('/roles/r-custom/permissions') as Record<string, string[]>;
    expect([...corps['permissions']!].sort()).toEqual([
      PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
      PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    ]);
    expect(corps['confirmerSensibles']).toEqual([PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER]);
    expect(await screen.findByText('Permissions enregistrées.')).toBeInTheDocument();
  });

  it('périme l’aperçu dès qu’on retouche la saisie', async () => {
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();
    await userEvent.click(screen.getByRole('checkbox', { name: /Consulter un salaire/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Vérifier avant d’enregistrer' }));
    await screen.findByRole('button', { name: 'Enregistrer' });

    await userEvent.click(screen.getByRole('checkbox', { name: 'Consulter une fiche employé' }));

    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
  });

  it('coche un domaine entier, puis rend la saisie d’origine', async () => {
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();

    await userEvent.click(screen.getByRole('button', { name: 'Tout cocher : Employés' }));
    expect(screen.getByRole('checkbox', { name: /Consulter un salaire/ })).toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.getByRole('checkbox', { name: /Consulter un salaire/ })).not.toBeChecked();
  });

  it('rétablit les droits d’origine d’un rôle ajusté', async () => {
    avecRoles({ ...RESPONSABLE, ajuste: true, permissions: [] });
    render(<MatriceRolesEcran />);
    expect(await screen.findByText('Ajusté')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Rétablir les droits d’origine' }));

    expect(screen.getByRole('checkbox', { name: 'Consulter une fiche employé' })).toBeChecked();
  });

  it('crée un rôle depuis un autre, sous un nom libre', async () => {
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();
    await userEvent.click(screen.getByRole('button', { name: 'Nouveau rôle' }));
    const dialogue = await screen.findByRole('dialog');
    const nom = within(dialogue).getByLabelText(/Nom du rôle/);

    await userEvent.type(nom, 'rh LOCAL');
    await userEvent.click(within(dialogue).getByRole('button', { name: 'Créer le rôle' }));
    expect(within(dialogue).getByText('Un rôle porte déjà ce nom.')).toBeInTheDocument();
    expect(appelDe('/roles/r-custom/dupliquer')).toBeUndefined();

    await userEvent.clear(nom);
    await userEvent.type(nom, 'Chargée de paie');
    await userEvent.click(within(dialogue).getByRole('button', { name: 'Créer le rôle' }));

    expect(appelDe('/roles/r-custom/dupliquer')).toEqual({
      code: 'chargee_de_paie',
      libelle: 'Chargée de paie',
    });
  });

  it('supprime un rôle créé par l’entreprise après confirmation, jamais un rôle fourni', async () => {
    avecRoles(RESPONSABLE, PERSONNALISE);
    render(<MatriceRolesEcran />);
    await screen.findByRole('heading', { name: 'Responsable RH' });
    expect(screen.queryByRole('button', { name: 'Supprimer' })).not.toBeInTheDocument();

    await ouvrirRhLocal();
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }),
    );

    expect(apiFetch).toHaveBeenCalledWith('/roles/r-custom', { method: 'DELETE' });
  });

  it('n’ouvre aucune édition à qui ne fait que consulter', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER]));
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();

    expect(screen.getByRole('checkbox', { name: 'Consulter une fiche employé' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Nouveau rôle' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tout cocher/ })).not.toBeInTheDocument();
  });

  it('filtre par la recherche, sans tenir compte des accents', async () => {
    render(<MatriceRolesEcran />);
    await ouvrirRhLocal();

    await userEvent.type(screen.getByLabelText('Rechercher une permission'), 'EMPLOYÉ');

    expect(screen.getByText('Consulter une fiche employé')).toBeInTheDocument();
    expect(screen.queryByText('Configurer les rôles')).not.toBeInTheDocument();
    // Un domaine vidé par la recherche ne s'affiche pas.
    expect(screen.queryByText('Administration')).not.toBeInTheDocument();
  });

  it('ne pose aucune violation d’accessibilité, dans les deux vues', async () => {
    const { container } = render(<MatriceRolesEcran />);
    await ouvrirRhLocal();
    attendreAucuneViolation(container, 'CFG-ROL-001');

    await userEvent.click(screen.getByRole('tab', { name: 'Vue d’ensemble' }));
    attendreAucuneViolation(container, 'CFG-ROL-001');
  });
});

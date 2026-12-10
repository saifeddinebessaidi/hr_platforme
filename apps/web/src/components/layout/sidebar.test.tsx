import { PERMISSIONS, SCOPES, type ContexteUtilisateur } from '@hrp/shared';
import type * as ClientApi from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FournisseurContexte } from './contexte-utilisateur';
import { MenuParametres } from './menu-parametres';
import { SidebarNav } from './sidebar';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@/test/render';

/**
 * Navigation dérivée des permissions (HRP-031).
 *
 * Le filtrage lui-même est éprouvé sans navigateur dans `@hrp/shared`. Ce qui
 * se vérifie ici est ce que le composant en fait : il lit le contexte, il ne
 * montre rien tant qu'il ne l'a pas, et il n'invente aucune entrée quand
 * l'appel échoue.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('next/navigation', () => ({ usePathname: () => '/tableau-de-bord' }));

function contexte(permissions: Record<string, string>): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['employee'],
    permissions: permissions as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/moi',
    mfaSetupRequired: false,
  };
}

const EMPLOYE = contexte({
  [PERMISSIONS.MOI_DOSSIER_CONSULTER]: SCOPES.PROPRE,
  [PERMISSIONS.CONGES_DEMANDE_CONSULTER]: SCOPES.PROPRE,
});

const RESPONSABLE_RH = contexte({
  ...EMPLOYE.permissions,
  [PERMISSIONS.EMPLOYES_FICHE_CONSULTER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.CONGES_POLITIQUE_CONSULTER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.SECURITE_JOURNAL_CONSULTER]: SCOPES.ENTREPRISE,
});

const afficher = (): ReturnType<typeof render> =>
  render(
    <FournisseurContexte>
      <SidebarNav />
    </FournisseurContexte>,
  );

describe('Navigation principale', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  // CA-1
  it('masque les paramètres de congés à qui ne peut pas les consulter', async () => {
    apiFetch.mockResolvedValue(EMPLOYE);
    afficher();

    expect(await screen.findByRole('link', { name: 'Mon espace' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Paramètres des congés' })).not.toBeInTheDocument();
  });

  it('la range sous l’engrenage de l’en-tête, et non dans la barre latérale', async () => {
    apiFetch.mockResolvedValue(RESPONSABLE_RH);
    afficher();

    await screen.findByRole('link', { name: 'Mon espace' });
    expect(screen.queryByRole('link', { name: 'Paramètres des congés' })).not.toBeInTheDocument();

    render(
      <FournisseurContexte>
        <MenuParametres />
      </FournisseurContexte>,
    );
    const utilisateur = userEvent.setup();
    await utilisateur.click(await screen.findByRole('button', { name: 'Paramètres' }));

    expect(screen.getByRole('link', { name: 'Paramètres des congés' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Journal d'audit" })).toBeInTheDocument();
  });

  it('ne montre pas l’engrenage à qui n’a aucune entrée de configuration', async () => {
    apiFetch.mockResolvedValue(EMPLOYE);
    render(
      <FournisseurContexte>
        <MenuParametres />
      </FournisseurContexte>,
    );

    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Paramètres' })).not.toBeInTheDocument();
  });

  // CA-2
  it('ne montre à un employé que ce à quoi il a droit', async () => {
    apiFetch.mockResolvedValue(EMPLOYE);
    afficher();

    await screen.findByRole('link', { name: 'Mon espace' });

    for (const masquee of ['Employés', 'Rapports', 'Paramètres', "Journal d'audit"]) {
      expect(screen.queryByRole('link', { name: masquee })).not.toBeInTheDocument();
    }
  });

  it('montre le tableau de bord à tout le monde, et laisse les notifications à l’en-tête', async () => {
    apiFetch.mockResolvedValue(contexte({}));
    afficher();

    expect(await screen.findByRole('link', { name: 'Tableau de bord' })).toBeInTheDocument();
    // La pastille de l'en-tête les porte : les doubler dans le menu ferait deux portes.
    expect(screen.queryByRole('link', { name: 'Notifications' })).not.toBeInTheDocument();
  });

  /**
   * Afficher tout le menu puis en retirer la moitié donnerait à voir, une
   * fraction de seconde, des écrans auxquels l'utilisateur n'a pas droit.
   */
  it('n’affiche aucune entrée tant que le contexte n’est pas arrivé', () => {
    apiFetch.mockReturnValue(new Promise(() => undefined));
    afficher();

    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('n’invente aucune entrée quand le contexte ne peut pas être lu', async () => {
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');
    apiFetch.mockRejectedValue(new ApiError('INTERNAL_ERROR', 'boom', 500));
    afficher();

    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  /**
   * `/tableau-de-bord` est la page courante : une seule entrée doit la
   * revendiquer, sinon un lecteur d'écran annonce deux « page courante ».
   */
  it('ne marque qu’une seule entrée comme page courante', async () => {
    apiFetch.mockResolvedValue(RESPONSABLE_RH);
    afficher();

    await screen.findByRole('link', { name: 'Tableau de bord' });

    const courantes = screen
      .getAllByRole('link')
      .filter((lien) => lien.getAttribute('aria-current') === 'page');

    expect(courantes).toHaveLength(1);
    expect(courantes[0]).toHaveAccessibleName('Tableau de bord');
  });
});

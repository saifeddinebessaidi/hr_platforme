import {
  PERMISSIONS,
  SCOPES,
  type ContexteUtilisateur,
  type FicheAnnuaire,
  type Paginated,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { Annuaire } from './annuaire';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `EMP-DIR-001` (HRP-041).
 *
 * Ce qui se vérifie ici est que **l'état de l'écran vit dans l'URL** : les
 * filtres y sont lus au montage (`CA-6`) et réécrits à chaque changement. Un
 * état local passerait les mêmes tests d'affichage et perdrait la touche
 * « précédent » du navigateur, le partage d'un lien et le retour sur l'écran.
 */

const { apiFetch, apiTelecharger } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiTelecharger: vi.fn(),
}));
const { replace, parametres } = vi.hoisted(() => ({
  replace: vi.fn(),
  parametres: { valeur: new URLSearchParams() },
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, apiTelecharger };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => parametres.valeur,
}));

const LIGNE: FicheAnnuaire = {
  id: 'e-1',
  prenom: 'Amina',
  nom: 'Ben Salah',
  poste: 'Développeuse',
  emailPro: 'amina@a.tn',
  departementId: 'd-1',
  siteId: 's-1',
  managerId: null,
};

function contexte(permissions: readonly string[]): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['hr_manager'],
    permissions: Object.fromEntries(
      permissions.map((permission) => [permission, SCOPES.ENTREPRISE]),
    ) as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

function router(
  page: Partial<Paginated<FicheAnnuaire>> = {},
  droits: readonly string[] = [],
): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    if (chemin.startsWith('/annuaire'))
      return Promise.resolve({
        items: [LIGNE],
        total: 1,
        page: 1,
        pageSize: 25,
        ...page,
      } satisfies Paginated<FicheAnnuaire>);
    if (chemin.startsWith('/sites')) return Promise.resolve([{ id: 's-1', nom: 'Siège' }]);
    if (chemin.startsWith('/departements')) return Promise.resolve([{ id: 'd-1', nom: 'Tech' }]);
    return Promise.resolve([]);
  });
}

/** Chemins d'annuaire demandés à l'API, dans l'ordre. */
const appelsAnnuaire = (): string[] =>
  apiFetch.mock.calls.map(([chemin]) => chemin as string).filter((c) => c.startsWith('/annuaire'));

describe('Annuaire', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiTelecharger.mockReset();
    replace.mockReset();
    parametres.valeur = new URLSearchParams();
  });

  it('affiche une ligne avec son lien de fiche et son adresse', async () => {
    router();
    render(<Annuaire />);

    expect(await screen.findByRole('link', { name: 'Amina Ben Salah' })).toHaveAttribute(
      'href',
      '/employes/e-1',
    );
    // « Tech » paraît deux fois : dans la ligne, et comme option du filtre.
    await waitFor(() => expect(screen.getAllByText('Tech').length).toBeGreaterThan(0));
    expect(screen.getByRole('link', { name: 'amina@a.tn' })).toHaveAttribute(
      'href',
      'mailto:amina@a.tn',
    );
  });

  // -------------------------------------------------------------------------
  // CA-6 — les filtres vivent dans l'URL
  // -------------------------------------------------------------------------

  describe('CA-6 — les filtres sont restaurés au retour', () => {
    it('relit les filtres de l’URL au montage et les envoie à l’API', async () => {
      parametres.valeur = new URLSearchParams(
        'recherche=benoit&departementId=d-1&tri=poste&sens=desc&page=3',
      );
      router();
      render(<Annuaire />);

      await waitFor(() => expect(appelsAnnuaire()).toHaveLength(1));
      const demande = appelsAnnuaire()[0] as string;
      expect(demande).toContain('recherche=benoit');
      expect(demande).toContain('departementId=d-1');
      expect(demande).toContain('tri=poste');
      expect(demande).toContain('sens=desc');
      expect(demande).toContain('page=3');

      // Et le champ de recherche repart garni : un filtre appliqué qu'on ne
      // voit pas est un filtre qu'on croit absent.
      expect(screen.getByLabelText('Rechercher')).toHaveValue('benoit');
    });

    it('réécrit l’URL plutôt que de garder un état local', async () => {
      router();
      render(<Annuaire />);
      await screen.findByRole('link', { name: 'Amina Ben Salah' });

      await userEvent.selectOptions(screen.getByLabelText('Département'), 'd-1');

      expect(replace).toHaveBeenCalledWith(
        expect.stringContaining('departementId=d-1'),
        expect.anything(),
      );
    });

    it('ramène à la première page quand un filtre change', async () => {
      parametres.valeur = new URLSearchParams('page=4');
      router({ page: 4 });
      render(<Annuaire />);
      await screen.findByRole('link', { name: 'Amina Ben Salah' });

      await userEvent.selectOptions(screen.getByLabelText('Site'), 's-1');

      // Rester sur la page 4 d'une liste qui n'en compte plus qu'une affiche
      // un vide qui se lit comme une panne.
      expect(replace).toHaveBeenCalledWith(expect.stringContaining('page=1'), expect.anything());
    });
  });

  // -------------------------------------------------------------------------
  // Recherche
  // -------------------------------------------------------------------------

  it('n’interroge pas le serveur à chaque frappe', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    router();
    render(<Annuaire />);
    await screen.findByRole('link', { name: 'Amina Ben Salah' });

    await userEvent.type(screen.getByLabelText('Rechercher'), 'ben');
    expect(replace).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(400);
    expect(replace).toHaveBeenCalledWith(
      expect.stringContaining('recherche=ben'),
      expect.anything(),
    );
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Export — HRP-042
  // -------------------------------------------------------------------------

  describe('export', () => {
    it('ne propose rien sans la permission', async () => {
      router({}, []);
      render(
        <FournisseurContexte>
          <Annuaire />
        </FournisseurContexte>,
      );
      await screen.findByRole('link', { name: 'Amina Ben Salah' });

      expect(screen.queryByRole('button', { name: 'Exporter (CSV)' })).not.toBeInTheDocument();
    });

    it('emporte les filtres de l’écran, jamais la seule page affichée', async () => {
      parametres.valeur = new URLSearchParams('siteId=s-1&recherche=ben&page=3');
      router({}, [PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER]);
      render(
        <FournisseurContexte>
          <Annuaire />
        </FournisseurContexte>,
      );

      await userEvent.click(await screen.findByRole('button', { name: 'Exporter (CSV)' }));

      const [chemin, nom] = apiTelecharger.mock.calls[0] ?? [];
      expect(chemin).toContain('/annuaire/export?');
      expect(chemin).toContain('siteId=s-1');
      expect(chemin).toContain('recherche=ben');
      expect(nom).toBe('annuaire.csv');
    });
  });
});

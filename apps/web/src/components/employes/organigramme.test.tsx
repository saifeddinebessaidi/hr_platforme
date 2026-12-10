import type { FicheOrganigramme, Paginated } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { Organigramme } from './organigramme';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `EMP-ORG-001` (HRP-049).
 *
 * Ce qui se vérifie ici est que **l'état vit dans l'URL** (`CA-1`, `CA-4`) :
 * filtres et tri survivent au rafraîchissement, et une vue se partage par un
 * lien.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const { replace, parametres } = vi.hoisted(() => ({
  replace: vi.fn(),
  parametres: { valeur: new URLSearchParams() },
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => parametres.valeur,
}));

const LIGNE: FicheOrganigramme = {
  id: 'e-1',
  prenom: 'Amina',
  nom: 'Ben Salah',
  poste: 'Développeuse',
  emailPro: 'amina@a.tn',
  departementId: 'd-1',
  siteId: 's-1',
  statut: 'ACTIVE',
  managerId: 'm-1',
  managerNom: 'Sami Trabelsi',
};

function router(items: FicheOrganigramme[] = [LIGNE]): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin.startsWith('/organigramme/tableau'))
      return Promise.resolve({
        items,
        total: items.length,
        page: 1,
        pageSize: 25,
      } satisfies Paginated<FicheOrganigramme>);
    if (chemin.startsWith('/sites')) return Promise.resolve([{ id: 's-1', nom: 'Tunis' }]);
    if (chemin.startsWith('/departements')) return Promise.resolve([{ id: 'd-1', nom: 'Produit' }]);
    if (chemin.startsWith('/annuaire'))
      return Promise.resolve({ items: [], total: 0, page: 1, pageSize: 100 });
    return Promise.resolve([]);
  });
}

const appels = (): string[] =>
  apiFetch.mock.calls
    .map(([chemin]) => chemin as string)
    .filter((chemin) => chemin.startsWith('/organigramme/tableau'));

describe('Organigramme', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    replace.mockReset();
    parametres.valeur = new URLSearchParams();
  });

  it('affiche la structure : poste, département, manager, statut', async () => {
    router();
    render(<Organigramme />);

    expect(await screen.findByRole('link', { name: 'Amina Ben Salah' })).toBeInTheDocument();
    expect(screen.getByText('Sami Trabelsi')).toBeInTheDocument();
    // « Actif » paraît deux fois : dans la ligne, et comme option du filtre.
    expect(screen.getAllByText('Actif').length).toBeGreaterThan(1);
    await waitFor(() => expect(screen.getAllByText('Produit').length).toBeGreaterThan(0));
  });

  it('relit filtres et tri depuis l’URL (CA-1, CA-4)', async () => {
    parametres.valeur = new URLSearchParams(
      'departementId=d-1&managerId=m-1&statut=LEFT&tri=statut&sens=desc&page=2',
    );
    router();
    render(<Organigramme />);

    await waitFor(() => expect(appels()).toHaveLength(1));
    const demande = appels()[0] as string;
    expect(demande).toContain('departementId=d-1');
    expect(demande).toContain('managerId=m-1');
    expect(demande).toContain('statut=LEFT');
    expect(demande).toContain('tri=statut');
    expect(demande).toContain('page=2');
  });

  it('combine les filtres et les retire un par un (CA-2)', async () => {
    parametres.valeur = new URLSearchParams('departementId=d-1&siteId=s-1');
    router();
    render(<Organigramme />);
    await screen.findByRole('link', { name: 'Amina Ben Salah' });

    // Retirer le site ne doit pas emporter le département.
    await userEvent.selectOptions(screen.getByLabelText('Site'), '');

    const ecrit = replace.mock.calls[0]?.[0] as string;
    expect(ecrit).toContain('departementId=d-1');
    expect(ecrit).not.toContain('siteId=');
  });

  it('propose « en poste » par défaut, les partis sur demande (CA-3)', async () => {
    router();
    render(<Organigramme />);

    const statut = (await screen.findByLabelText('Statut')) as HTMLSelectElement;
    // Le défaut n'est pas « tous » : un organigramme qui montrerait les
    // sortants ferait assigner des tâches à qui n'est plus là.
    expect(statut.value).toBe('');
    expect(screen.getByRole('option', { name: 'En poste' })).toBeInTheDocument();

    await userEvent.selectOptions(statut, 'LEFT');
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('statut=LEFT'), expect.anything());
  });

  it('ramène à la première page quand un filtre change', async () => {
    parametres.valeur = new URLSearchParams('page=4');
    router();
    render(<Organigramme />);
    await screen.findByRole('link', { name: 'Amina Ben Salah' });

    await userEvent.selectOptions(screen.getByLabelText('Département'), 'd-1');

    expect(replace).toHaveBeenCalledWith(expect.stringContaining('page=1'), expect.anything());
  });

  // -------------------------------------------------------------------------
  // HRP-054 — l'alternative tabulaire doit être une vraie table
  // -------------------------------------------------------------------------

  describe('HRP-054 — accessibilité de la vue tableau', () => {
    it('est une table nommée, aux filtres étiquetés et au tri annoncé', async () => {
      router();
      render(<Organigramme />);
      await screen.findByRole('table');

      // C'est l'alternative que `NFR-ACC-01` exige : si elle n'est pas
      // lisible au lecteur d'écran, l'arbre n'en a pas.
      expect(screen.getByRole('table')).toHaveAccessibleName();

      for (const champ of ['Rechercher', 'Poste', 'Département', 'Site', 'Manager', 'Statut']) {
        expect(screen.getByLabelText(champ)).toBeInTheDocument();
      }

      const colonneNom = screen.getByRole('columnheader', { name: /Nom/ });
      expect(colonneNom).toHaveAttribute('aria-sort');
    });
  });
});

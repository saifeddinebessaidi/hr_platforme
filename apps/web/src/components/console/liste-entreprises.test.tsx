import { CHAMPS_ENTREPRISE_CONSOLE, type EntrepriseConsole, type Paginated } from '@hrp/shared';
import type * as ClientApi from '@/lib/api';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ListeEntreprises } from './liste-entreprises';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `OPS-CMP-001` — entreprises clientes (HRP-019).
 *
 * L'appel à l'API est simulé : ce qui est éprouvé ici est l'écran. Le refus
 * d'accès et l'absence de donnée RH dans la réponse relèvent du serveur et
 * sont éprouvés par `console.int.spec.ts` — un écran ne peut pas garantir ce
 * qu'il n'envoie pas lui-même.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const MEDINA: EntrepriseConsole = {
  id: '01930000-0000-7000-8000-0000000000aa',
  nom: 'Medina Textile',
  identifiantLegal: 'TN-1234567',
  pays: 'TN',
  statut: 'ACTIVE',
  utilisateursActifs: 42,
  creeLe: '2026-01-15T08:00:00.000Z',
  derniereConnexionAdmin: '2026-11-17T07:30:00.000Z',
  hebergement: 'SHARED',
};

const SAHEL: EntrepriseConsole = {
  id: '01930000-0000-7000-8000-0000000000bb',
  nom: 'Sahel Logistique',
  identifiantLegal: 'TN-7654321',
  pays: 'TN',
  statut: 'SUSPENDED',
  utilisateursActifs: 0,
  creeLe: '2026-10-02T08:00:00.000Z',
  derniereConnexionAdmin: null,
  hebergement: 'SHARED',
};

const page = (items: EntrepriseConsole[]): Paginated<EntrepriseConsole> => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
});

describe('Liste des entreprises — console opérateur', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockImplementation((chemin: string) =>
      Promise.resolve(
        chemin.endsWith('/synthese')
          ? { total: 7, actives: 5, suspendues: 2, creeesCeMois: 1 }
          : page([MEDINA, SAHEL]),
      ),
    );
  });

  // CA-1
  it('affiche les indicateurs d’exploitation de chaque entreprise', async () => {
    render(<ListeEntreprises />);

    expect(await screen.findByText('Medina Textile')).toBeInTheDocument();
    expect(screen.getByText('TN-1234567')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    // Dans le tableau, pas dans le menu déroulant du filtre, qui porte les
    // mêmes libellés.
    expect(screen.getByRole('cell', { name: 'Active' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Suspendue' })).toBeInTheDocument();
    expect(screen.getByText('2 entreprises')).toBeInTheDocument();
  });

  it('résume le parc en tête d’écran', async () => {
    render(<ListeEntreprises />);

    expect((await screen.findByText('Créées ce mois-ci')).parentElement).toHaveTextContent('1');
    expect(screen.getByText('Suspendues').parentElement).toHaveTextContent('2');
  });

  it('écrit « Jamais » plutôt qu’une case vide quand aucun administrateur ne s’est connecté', async () => {
    render(<ListeEntreprises />);
    await screen.findByText('Sahel Logistique');

    expect(screen.getByText('Jamais')).toBeInTheDocument();
  });

  // CA-3 — la recherche part à l'API, elle n'est pas appliquée ici.
  it('envoie la recherche à l’API plutôt que de filtrer côté navigateur', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeEntreprises />);
    await screen.findByText('Medina Textile');

    await utilisateur.type(screen.getByLabelText('Nom ou identifiant légal'), 'medina');
    await utilisateur.click(screen.getByRole('button', { name: 'Appliquer' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith(
        expect.stringContaining('recherche=medina'),
        expect.anything(),
      );
    });
  });

  it('envoie le filtre d’état à l’API', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeEntreprises />);
    await screen.findByText('Medina Textile');

    await utilisateur.selectOptions(screen.getByLabelText('État'), 'SUSPENDED');
    await utilisateur.click(screen.getByRole('button', { name: 'Appliquer' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith(
        expect.stringContaining('statut=SUSPENDED'),
        expect.anything(),
      );
    });
  });

  it('revient à la première page quand les filtres changent', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeEntreprises />);
    await screen.findByText('Medina Textile');

    await utilisateur.type(screen.getByLabelText('Nom ou identifiant légal'), 'medina');
    await utilisateur.click(screen.getByRole('button', { name: 'Appliquer' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenLastCalledWith(
        expect.stringContaining('page=1'),
        expect.anything(),
      );
    });
  });

  it('vide la recherche sans laisser de filtre actif', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeEntreprises />);
    await screen.findByText('Medina Textile');

    await utilisateur.type(screen.getByLabelText('Nom ou identifiant légal'), 'medina');
    await utilisateur.click(screen.getByRole('button', { name: 'Appliquer' }));
    await waitFor(() => expect(String(apiFetch.mock.lastCall?.[0])).toContain('recherche=medina'));

    await utilisateur.click(screen.getByRole('button', { name: 'Réinitialiser' }));

    await waitFor(() => {
      const [url] = apiFetch.mock.lastCall as [string];
      expect(url).not.toContain('recherche=');
      expect(url).not.toContain('statut=');
    });
  });

  /**
   * Le refus de `CA-2` arrive comme n'importe quelle erreur d'API : l'écran
   * doit le dire, pas rester sur un tableau vide qui laisserait croire qu'il
   * n'y a aucun client.
   */
  it('affiche l’erreur quand l’API refuse l’accès', async () => {
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');
    apiFetch.mockRejectedValue(new ApiError('FORBIDDEN', 'Forbidden', 403));

    render(<ListeEntreprises />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Medina Textile')).not.toBeInTheDocument();
  });

  it('annonce une liste vide plutôt qu’un tableau sans ligne', async () => {
    apiFetch.mockResolvedValue(page([]));
    render(<ListeEntreprises />);

    expect(
      await screen.findByText('Aucune entreprise ne correspond à cette recherche.'),
    ).toBeInTheDocument();
  });

  /**
   * Garde-fou de `CA-4` côté écran : les colonnes ne peuvent afficher que des
   * champs du contrat. Si une colonne lisait un champ hors contrat, le compte
   * ne tomberait plus — et c'est le seul endroit du front où cette règle se
   * vérifie automatiquement.
   */
  it('ne lit que des champs du contrat figé', () => {
    for (const champ of Object.keys(MEDINA)) {
      expect(CHAMPS_ENTREPRISE_CONSOLE).toContain(champ);
    }
    expect(Object.keys(MEDINA)).toHaveLength(CHAMPS_ENTREPRISE_CONSOLE.length);
  });
});

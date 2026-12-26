import type { ChangementDossier } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { ChangementEnAttente, FileChangements } from './changements-dossier';
import { render, screen, waitFor } from '@/test/render';

/**
 * Quatre yeux, côté écran.
 *
 * L'écran ne décide rien — `actions` vient du serveur. Ce qui se vérifie ici :
 * qu'il **montre** ce que le serveur permet, qu'il **dit** pourquoi le
 * demandeur n'a pas de bouton, et qu'un rejet ne part pas sans motif.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

function changement(surcharge: Partial<ChangementDossier> = {}): ChangementDossier {
  return {
    id: 'c-1',
    employe: { id: 'e-1', prenom: 'Amina', nom: 'Ben Salah', matricule: 'E-001' },
    statut: 'EN_ATTENTE',
    lignes: [
      { champ: 'poste', avant: 'Développeuse', apres: 'Architecte' },
      { champ: 'managerId', avant: 'Sami Trabelsi', apres: null },
    ],
    dateEffet: null,
    motifDemande: null,
    demandeur: { id: 'u-1', nom: 'Rania Haddad' },
    decideur: null,
    decideLe: null,
    motifRejet: null,
    creeLe: '2026-12-01T09:00:00.000Z',
    actions: { decider: true, annuler: false, motif: 'AUTORISE' },
    ...surcharge,
  };
}

describe('FileChangements', () => {
  beforeEach(() => apiFetch.mockReset());

  it('montre l’avant et l’après, puis approuve', async () => {
    apiFetch.mockImplementation((_chemin: string, appel?: { method?: string }) =>
      Promise.resolve(
        appel?.method === 'POST' ? changement({ statut: 'APPROUVEE' }) : [changement()],
      ),
    );
    render(<FileChangements />);

    expect(await screen.findByText('poste : Développeuse → Architecte')).toBeInTheDocument();
    expect(screen.getByText('manager : Sami Trabelsi → aucun')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Approuver' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/employes/changements/c-1/approuver', {
        method: 'POST',
        body: {},
      }),
    );
    expect(await screen.findByText('Changement approuvé et appliqué.')).toBeInTheDocument();
  });

  it('le demandeur n’a pas de bouton, et l’écran dit pourquoi', async () => {
    apiFetch.mockResolvedValue([
      changement({ actions: { decider: false, annuler: true, motif: 'PROPRE_DEMANDE' } }),
    ]);
    render(<FileChangements />);

    expect(
      await screen.findByText('C’est votre demande : un autre responsable doit la trancher.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approuver' })).not.toBeInTheDocument();
  });

  it('un rejet ne part pas sans un motif de dix caractères', async () => {
    apiFetch.mockImplementation((_chemin: string, appel?: { method?: string }) =>
      Promise.resolve(
        appel?.method === 'POST' ? changement({ statut: 'REJETEE' }) : [changement()],
      ),
    );
    render(<FileChangements />);

    await userEvent.click(await screen.findByRole('button', { name: 'Rejeter' }));
    const confirmer = screen.getByRole('button', { name: 'Confirmer le rejet' });
    await userEvent.type(screen.getByLabelText(/Motif du rejet/), 'court');
    expect(confirmer).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/Motif du rejet/), ' mais justifié');
    await userEvent.click(confirmer);
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/employes/changements/c-1/rejeter', {
        method: 'POST',
        body: { motif: 'court mais justifié' },
      }),
    );
  });
});

describe('ChangementEnAttente', () => {
  beforeEach(() => apiFetch.mockReset());

  it('ne rend rien quand rien n’attend', async () => {
    apiFetch.mockResolvedValue({ changement: null });
    const { container } = render(<ChangementEnAttente employeId="e-1" />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('le demandeur retire sa demande depuis le dossier', async () => {
    let retiree = false;
    apiFetch.mockImplementation((_chemin: string, appel?: { method?: string }) => {
      if (appel?.method === 'POST') {
        retiree = true;
        return Promise.resolve(changement({ statut: 'ANNULEE' }));
      }
      return Promise.resolve({
        changement: retiree
          ? null
          : changement({ actions: { decider: false, annuler: true, motif: 'PROPRE_DEMANDE' } }),
      });
    });
    render(<ChangementEnAttente employeId="e-1" />);

    expect(
      await screen.findByRole('heading', { name: 'Un changement attend d’être approuvé' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ouvrir la file d’approbation' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Retirer ma demande' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Un changement attend d’être approuvé' }),
      ).toBeNull(),
    );
    expect(apiFetch).toHaveBeenCalledWith('/employes/changements/c-1/annuler', {
      method: 'POST',
      body: {},
    });
  });
});

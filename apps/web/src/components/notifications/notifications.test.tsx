import type { NotificationResponse, NotificationsPage } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListeNotifications } from './liste-notifications';
import { INTERVALLE_RAFRAICHISSEMENT_MS, PastilleNotifications } from './pastille-notifications';
import type * as ClientApi from '@/lib/api';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `PLT-NOT-001` et sa pastille (HRP-030).
 *
 * L'API est simulée : ce qui est éprouvé ici est l'écran — le message rendu
 * depuis sa clé, le marquage, et le compteur de l'en-tête.
 */

const { apiFetch, push } = vi.hoisted(() => ({ apiFetch: vi.fn(), push: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const NON_LUE: NotificationResponse = {
  id: 'n-1',
  type: 'conges.demande.a_valider',
  messageKey: 'notifications.types.congesDemandeAValider',
  variables: { demandeur: 'Alice', debut: '1er décembre', fin: '5 décembre' },
  resourceType: 'demande_conge',
  resourceId: 'demande-1',
  createdAt: '2026-11-18T09:00:00.000Z',
  readAt: null,
};

const page = (items: NotificationResponse[], nonLues = items.length): NotificationsPage => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
  nonLues,
});

describe('Liste des notifications', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    push.mockReset();
    apiFetch.mockResolvedValue(page([NON_LUE]));
  });

  it('rend la phrase depuis la clé et les variables (CA-3 de HRP-028)', async () => {
    render(<ListeNotifications />);

    expect(
      await screen.findByText('Alice demande un congé du 1er décembre au 5 décembre.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Non lue')).toBeInTheDocument();
  });

  it('ouvre la notification puis navigue vers la ressource (CA-2)', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeNotifications />);
    await screen.findByText('Non lue');

    apiFetch.mockImplementation((chemin: string) =>
      chemin.includes('/lue')
        ? Promise.resolve({ ...NON_LUE, readAt: '2026-11-18T10:00:00.000Z', accessible: true })
        : Promise.resolve(page([{ ...NON_LUE, readAt: '2026-11-18T10:00:00.000Z' }], 0)),
    );

    await utilisateur.click(screen.getByRole('button', { name: 'Ouvrir' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/conges/demandes/demande-1'));
  });

  it('ne navigue nulle part quand la ressource n’est plus accessible (CA-5 de HRP-028)', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeNotifications />);
    await screen.findByText('Non lue');

    apiFetch.mockImplementation((chemin: string) =>
      chemin.includes('/lue')
        ? Promise.resolve({ ...NON_LUE, accessible: false })
        : Promise.resolve(page([NON_LUE], 0)),
    );

    await utilisateur.click(screen.getByRole('button', { name: 'Ouvrir' }));

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/notifications/n-1/lue', {
        method: 'PATCH',
      }),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it('marque tout comme lu (CA-3)', async () => {
    const utilisateur = userEvent.setup();
    render(<ListeNotifications />);
    await screen.findByText('Non lue');

    await utilisateur.click(screen.getByRole('button', { name: 'Tout marquer comme lu' }));

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/notifications/tout-lire', { method: 'POST' }),
    );
  });

  it('désactive « tout marquer » quand il n’y a rien à marquer', async () => {
    apiFetch.mockResolvedValue(page([], 0));
    render(<ListeNotifications />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Tout marquer comme lu' })).toBeDisabled(),
    );
  });

  it('affiche un état vide explicite (CA-5)', async () => {
    apiFetch.mockResolvedValue(page([]));
    render(<ListeNotifications />);

    expect(
      await screen.findByText('Vous n’avez aucune notification. Tout est à jour.'),
    ).toBeInTheDocument();
  });
});

describe('Pastille de l’en-tête (CA-1)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('affiche le nombre exact de non lues', async () => {
    apiFetch.mockResolvedValue(page([], 3));
    render(<PastilleNotifications />);

    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Notifications : 3 non lues' })).toBeInTheDocument();
  });

  it('n’affiche aucune pastille à zéro', async () => {
    apiFetch.mockResolvedValue(page([], 0));
    render(<PastilleNotifications />);

    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('plafonne l’affichage au-delà de 99', async () => {
    apiFetch.mockResolvedValue(page([], 150));
    render(<PastilleNotifications />);

    expect(await screen.findByText('99+')).toBeInTheDocument();
  });

  it('se rafraîchit toutes les 60 secondes', async () => {
    apiFetch.mockResolvedValue(page([], 1));
    render(<PastilleNotifications />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(INTERVALLE_RAFRAICHISSEMENT_MS);

    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('n’interroge pas depuis un onglet masqué, et se met à jour au retour', async () => {
    apiFetch.mockResolvedValue(page([], 1));
    const masque = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(<PastilleNotifications />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(INTERVALLE_RAFRAICHISSEMENT_MS * 3);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    masque.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(apiFetch).toHaveBeenCalledTimes(2);
    masque.mockRestore();
  });

  it('reste silencieuse quand l’API échoue : une pastille est un confort', async () => {
    apiFetch.mockRejectedValue(new Error('réseau'));
    render(<PastilleNotifications />);

    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

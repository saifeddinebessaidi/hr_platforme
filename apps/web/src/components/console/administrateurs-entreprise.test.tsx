import { REFUS_SEUL_ADMINISTRATEUR, type AdministrateurEntreprise } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ClientApi from '@/lib/api';
import { render, screen, waitFor, within } from '@/test/render';
import { AdministrateursEntreprise } from './administrateurs-entreprise';

/** Console opérateur — qui administre l'entreprise cliente. */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const CHEMIN = '/console/entreprises/e-1/administrateurs';

const LEILA: AdministrateurEntreprise = {
  id: 'u-1',
  email: 'leila@medina.tn',
  statut: 'ACTIVE',
  roles: ['owner'],
  derniereConnexion: null,
  invitationExpireLe: null,
};
const KARIM: AdministrateurEntreprise = {
  id: 'u-2',
  email: 'karim@medina.tn',
  statut: 'INVITED',
  roles: ['owner', 'tenant_admin'],
  derniereConnexion: null,
  invitationExpireLe: '2020-01-01T00:00:00.000Z',
};

const ecritures = (): unknown[][] =>
  apiFetch.mock.calls.filter(
    ([, options]) => (options as { method?: string } | undefined)?.method !== undefined,
  );

describe('AdministrateursEntreprise', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue([LEILA, KARIM]);
  });

  it('montre chaque compte avec son état, invitation périmée comprise', async () => {
    render(<AdministrateursEntreprise entrepriseId="e-1" />);

    const lignes = await screen.findAllByRole('listitem');
    expect(lignes[0]).toHaveTextContent(/leila@medina\.tn.*Actif.*Propriétaire.*Jamais connecté/);
    expect(lignes[1]).toHaveTextContent(/Invitation expirée/);
  });

  it('désigne une adresse, et refuse une saisie invalide sans appeler le serveur', async () => {
    const utilisateur = userEvent.setup();
    render(<AdministrateursEntreprise entrepriseId="e-1" />);
    await screen.findAllByRole('listitem');

    await utilisateur.type(screen.getByLabelText(/nouvel administrateur/i), 'pas-une-adresse');
    await utilisateur.click(screen.getByRole('button', { name: 'Désigner' }));
    expect(screen.getByText('Saisissez une adresse valide.')).toBeInTheDocument();
    expect(ecritures()).toHaveLength(0);

    await utilisateur.clear(screen.getByLabelText(/nouvel administrateur/i));
    await utilisateur.type(screen.getByLabelText(/nouvel administrateur/i), 'Sonia@medina.tn');
    await utilisateur.click(screen.getByRole('button', { name: 'Désigner' }));
    await waitFor(() =>
      expect(ecritures()).toEqual([
        [CHEMIN, { method: 'POST', body: { email: 'sonia@medina.tn' } }],
      ]),
    );
  });

  it('renvoie l’invitation et complète les droits d’un ancien Propriétaire', async () => {
    const utilisateur = userEvent.setup();
    render(<AdministrateursEntreprise entrepriseId="e-1" />);

    await utilisateur.click(await screen.findByRole('button', { name: /renvoyer.*karim/i }));
    await utilisateur.click(await screen.findByRole('button', { name: /donner tous.*leila/i }));

    expect(ecritures().map(([, options]) => (options as { body: unknown }).body)).toEqual([
      { email: 'karim@medina.tn' },
      { email: 'leila@medina.tn' },
    ]);
  });

  it('exige un motif pour retirer, et explique le refus du seul administrateur', async () => {
    const utilisateur = userEvent.setup();
    render(<AdministrateursEntreprise entrepriseId="e-1" />);

    await utilisateur.click(await screen.findByRole('button', { name: /retirer leila/i }));
    const dialogue = await screen.findByRole('dialog');
    await utilisateur.click(within(dialogue).getByRole('button', { name: 'Retirer' }));
    expect(within(dialogue).getByText(/au moins 10 caractères\.$/)).toBeInTheDocument();
    expect(ecritures()).toHaveLength(0);

    apiFetch.mockRejectedValueOnce(
      new ClientApi.ApiError('CONFLICT', 'x', 409, [
        { field: 'userId', rule: REFUS_SEUL_ADMINISTRATEUR },
      ]),
    );
    await utilisateur.type(within(dialogue).getByLabelText(/motif/i), 'A quitté l’entreprise');
    await utilisateur.click(within(dialogue).getByRole('button', { name: 'Retirer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/désignez-en un autre/i);
    expect(ecritures()[0]).toEqual([
      `${CHEMIN}/u-1`,
      { method: 'DELETE', body: { motif: 'A quitté l’entreprise' } },
    ]);
  });
});

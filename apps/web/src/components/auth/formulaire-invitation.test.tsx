import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormulaireInvitation } from './formulaire-invitation';
import { render, screen, waitFor } from '@/test/render';

/**
 * Acceptation d'une invitation (HRP-023, CA-2 et CA-3).
 */

const replace = vi.fn();
const refresh = vi.fn();
let parametres = new URLSearchParams('jeton=jeton-de-test');

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  useSearchParams: () => parametres,
}));

function reponse(status: number, corps?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

const MOT_DE_PASSE = 'un-mot-de-passe-valable';

describe('FormulaireInvitation', () => {
  beforeEach(() => {
    replace.mockClear();
    parametres = new URLSearchParams('jeton=jeton-de-test');
  });

  afterEach(() => vi.unstubAllGlobals());

  const remplir = async (
    utilisateur: ReturnType<typeof userEvent.setup>,
    motDePasse = MOT_DE_PASSE,
    confirmation = MOT_DE_PASSE,
  ) => {
    await utilisateur.type(screen.getByLabelText(/^mot de passe/i), motDePasse);
    await utilisateur.type(screen.getByLabelText(/confirmer le mot de passe/i), confirmation);
    await utilisateur.click(screen.getByRole('button', { name: /activer mon accès/i }));
  };

  it('n’envoie que le jeton et le mot de passe, et suit la destination du serveur', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValue(reponse(200, { statut: 'session', destination: '/tableau-de-bord' }));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireInvitation />);
    await remplir(utilisateur);

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/tableau-de-bord'));

    const [url, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/auth/invitation/accepter');
    // Ni adresse, ni rôle : le jeton les porte déjà.
    expect(JSON.parse(options.body as string)).toEqual({
      jeton: 'jeton-de-test',
      motDePasse: MOT_DE_PASSE,
    });
  });

  it('traduit le 409 en lien périmé, sans deviner lequel des trois cas (CA-3)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Invitation link is no longer usable',
          traceId: 't',
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireInvitation />);
    await remplir(utilisateur);

    const alerte = await screen.findByRole('alert');
    expect(alerte).toHaveTextContent(/n’est plus utilisable/i);
    expect(alerte).toHaveTextContent(/demandez un nouvel envoi/i);
    expect(replace).not.toHaveBeenCalled();
  });

  it('refuse deux saisies différentes sans appeler l’API', async () => {
    const fetchSimule = vi.fn();
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireInvitation />);
    await remplir(utilisateur, MOT_DE_PASSE, 'autre-chose-entierement');

    expect(screen.getByLabelText(/confirmer le mot de passe/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(fetchSimule).not.toHaveBeenCalled();
  });

  it('annonce la longueur minimale avant l’aller-retour', async () => {
    const fetchSimule = vi.fn();
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireInvitation />);
    await remplir(utilisateur, 'court', 'court');

    expect(await screen.findByRole('alert')).toHaveTextContent(/au moins 12 caractères/i);
    expect(fetchSimule).not.toHaveBeenCalled();
  });

  it('écarte un lien sans jeton plutôt que d’afficher un formulaire inutile', () => {
    parametres = new URLSearchParams();
    render(<FormulaireInvitation />);

    expect(screen.getByRole('alert')).toHaveTextContent(/incomplet ou abîmé/i);
    expect(screen.queryByLabelText(/^mot de passe/i)).not.toBeInTheDocument();
  });
});

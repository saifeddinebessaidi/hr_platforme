import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@/test/render';
import { FormulaireNouveauMotDePasse } from './formulaire-nouveau-mot-de-passe';

/**
 * Définition d'un nouveau mot de passe (HRP-014, CA-2, CA-3).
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

describe('FormulaireNouveauMotDePasse', () => {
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
    await utilisateur.type(screen.getByLabelText(/^nouveau mot de passe/i), motDePasse);
    await utilisateur.type(screen.getByLabelText(/confirmer le mot de passe/i), confirmation);
    await utilisateur.click(screen.getByRole('button', { name: /enregistrer le mot de passe/i }));
  };

  it('envoie le jeton et le mot de passe, puis renvoie vers la connexion', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(204));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireNouveauMotDePasse />);
    await remplir(utilisateur);

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/connexion?reinitialise=1'));

    const [url, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/auth/password/reset');
    expect(JSON.parse(options.body as string)).toEqual({
      token: 'jeton-de-test',
      password: MOT_DE_PASSE,
    });
  });

  /**
   * CA-2 et CA-3 — l'API renvoie le même 409 pour un lien inconnu, expiré ou
   * déjà servi. Cet écran le traduit en invitation à refaire la demande.
   */
  it('invite à refaire la demande quand le lien n’est plus utilisable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Reset link is no longer usable',
          traceId: 't',
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireNouveauMotDePasse />);
    await remplir(utilisateur);

    const alerte = await screen.findByRole('alert');
    expect(alerte).toHaveTextContent(/n'est plus utilisable/i);
    expect(alerte).toHaveTextContent(/demander un nouveau lien/i);
    expect(replace).not.toHaveBeenCalled();
  });

  it('refuse deux saisies différentes sans appeler l’API', async () => {
    const fetchSimule = vi.fn();
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireNouveauMotDePasse />);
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
    render(<FormulaireNouveauMotDePasse />);
    await remplir(utilisateur, 'court', 'court');

    expect(await screen.findByRole('alert')).toHaveTextContent(/au moins 12 caractères/i);
    expect(fetchSimule).not.toHaveBeenCalled();
  });

  it('écarte un lien sans jeton plutôt que d’afficher un formulaire inutile', () => {
    parametres = new URLSearchParams();
    render(<FormulaireNouveauMotDePasse />);

    expect(screen.getByRole('alert')).toHaveTextContent(/incomplet ou abîmé/i);
    expect(screen.queryByLabelText(/^nouveau mot de passe/i)).toBeNull();
  });

  it('confie les champs au gestionnaire de mots de passe du navigateur', () => {
    render(<FormulaireNouveauMotDePasse />);
    for (const libelle of [/^nouveau mot de passe/i, /confirmer le mot de passe/i]) {
      const champ = screen.getByLabelText(libelle);
      expect(champ).toHaveAttribute('type', 'password');
      expect(champ).toHaveAttribute('autocomplete', 'new-password');
    }
  });
});

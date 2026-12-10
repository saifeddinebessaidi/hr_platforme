import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@/test/render';
import { FormulaireMotDePasseOublie } from './formulaire-mot-de-passe-oublie';

/**
 * Demande de réinitialisation (HRP-014, CA-1).
 *
 * Ce qui se vérifie ici tient en une phrase : **la confirmation ne dit jamais
 * si le compte existe**.
 */
function reponse(status: number, corps?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

describe('FormulaireMotDePasseOublie', () => {
  afterEach(() => vi.unstubAllGlobals());

  const demander = async (adresse = 'alice@exemple.tn') => {
    const utilisateur = userEvent.setup();
    render(<FormulaireMotDePasseOublie />);
    await utilisateur.type(screen.getByLabelText(/adresse électronique/i), adresse);
    await utilisateur.click(screen.getByRole('button', { name: /envoyer le lien/i }));
    return utilisateur;
  };

  it('envoie la demande et affiche la confirmation', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(204));
    vi.stubGlobal('fetch', fetchSimule);

    await demander();

    expect(await screen.findByRole('status')).toHaveTextContent(/demande enregistrée/i);
    const [url, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/auth/password/forgot');
    expect(options.credentials).toBe('include');
  });

  /**
   * CA-1 — l'API répond 204 dans tous les cas. L'écran ne doit donc produire
   * qu'un seul message, formulé au conditionnel.
   */
  it('affiche la même confirmation, au conditionnel, quelle que soit l’adresse', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(204)));

    await demander('inconnue@exemple.tn');

    const confirmation = await screen.findByRole('status');
    expect(confirmation).toHaveTextContent(/si un compte existe/i);
    expect(confirmation.textContent).not.toMatch(/n'existe pas|introuvable|aucun compte/i);
  });

  it('transmet le slug d’entreprise lorsqu’il est saisi', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(204));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireMotDePasseOublie />);
    await utilisateur.type(screen.getByLabelText(/entreprise/i), 'Medina-Textile');
    await utilisateur.type(screen.getByLabelText(/adresse électronique/i), 'alice@exemple.tn');
    await utilisateur.click(screen.getByRole('button', { name: /envoyer le lien/i }));

    const [, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(options.body as string)).toEqual({
      entreprise: 'medina-textile',
      email: 'alice@exemple.tn',
    });
  });

  it('refuse une adresse mal formée sans appeler l’API', async () => {
    const fetchSimule = vi.fn();
    vi.stubGlobal('fetch', fetchSimule);

    await demander('pas-une-adresse');

    const champ = screen.getByLabelText(/adresse électronique/i);
    expect(champ).toHaveAttribute('aria-invalid', 'true');
    expect(fetchSimule).not.toHaveBeenCalled();
  });

  it('signale une panne réseau, qui n’est pas un cas métier', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await demander();

    expect(await screen.findByRole('alert')).toHaveTextContent(/serveur est injoignable/i);
  });

  it('atteint les champs et l’action au clavier', async () => {
    const utilisateur = userEvent.setup();
    render(<FormulaireMotDePasseOublie />);

    await utilisateur.tab();
    expect(screen.getByLabelText(/entreprise/i)).toHaveFocus();
    await utilisateur.tab();
    expect(screen.getByLabelText(/adresse électronique/i)).toHaveFocus();
    await utilisateur.tab();
    expect(screen.getByRole('button', { name: /envoyer le lien/i })).toHaveFocus();
  });
});

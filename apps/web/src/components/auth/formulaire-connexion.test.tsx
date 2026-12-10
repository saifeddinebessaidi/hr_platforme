import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@/test/render';
import { FormulaireConnexion } from './formulaire-connexion';

/**
 * Écran de connexion `PLT-LOG-001` (HRP-013).
 *
 * Les critères vérifiés ici sont ceux qui vivent dans le navigateur :
 * la neutralité du message (CA-2, CA-3), la navigation au clavier et
 * l'annonce des erreurs au lecteur d'écran (CA-5).
 */

const replace = vi.fn();
const refresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
}));

/** Réponse d'API minimale, au format du contrat (ADR 0002). */
function reponse(status: number, corps: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

describe('FormulaireConnexion', () => {
  beforeEach(() => {
    replace.mockClear();
    refresh.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const remplir = async (utilisateur: ReturnType<typeof userEvent.setup>) => {
    await utilisateur.type(screen.getByLabelText(/adresse électronique/i), 'alice@exemple.tn');
    await utilisateur.type(screen.getByLabelText(/mot de passe/i), 'mot-de-passe-valide');
  };

  // CA-1 : la destination vient du serveur, le navigateur s'y rend.
  it('suit la destination renvoyée par le serveur', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValue(reponse(200, { statut: 'session', destination: '/moi' }));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/moi'));

    // Le cookie de session n'est lisible par aucun script : la requête doit
    // donc explicitement embarquer les identifiants d'origine.
    const [, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(options.credentials).toBe('include');
  });

  it('transmet le slug d’entreprise lorsqu’il est saisi', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValue(reponse(200, { statut: 'session', destination: '/moi' }));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await utilisateur.type(screen.getByLabelText(/entreprise/i), 'Medina-Textile');
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    await waitFor(() => expect(replace).toHaveBeenCalled());
    const [, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    // Normalisé par le schéma partagé : la casse saisie ne doit pas empêcher
    // la connexion.
    expect(JSON.parse(options.body as string)).toMatchObject({ entreprise: 'medina-textile' });
  });

  // HRP-015, CA-3 : le mot de passe reconnu ne vaut pas connexion.
  describe('second facteur', () => {
    it('passe à la saisie du code sans naviguer nulle part', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(200, { statut: 'mfa-requise' })));

      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);
      await remplir(utilisateur);
      await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

      expect(await screen.findByLabelText(/code de vérification/i)).toBeInTheDocument();
      // Aucune session n'existe : rien ne doit être atteint.
      expect(replace).not.toHaveBeenCalled();
    });

    it('suit la destination renvoyée après vérification du code', async () => {
      const fetchSimule = vi
        .fn()
        .mockResolvedValueOnce(reponse(200, { statut: 'mfa-requise' }))
        .mockResolvedValueOnce(reponse(200, { destination: '/moi' }));
      vi.stubGlobal('fetch', fetchSimule);

      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);
      await remplir(utilisateur);
      await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

      await utilisateur.type(await screen.findByLabelText(/code de vérification/i), '123456');
      await utilisateur.click(screen.getByRole('button', { name: /^vérifier$/i }));

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/moi'));

      const [chemin, options] = fetchSimule.mock.calls[1] as [string, RequestInit];
      expect(chemin).toContain('/auth/mfa/challenge');
      // L'épreuve vit dans un cookie `httpOnly` : le corps ne porte que le code.
      expect(JSON.parse(options.body as string)).toEqual({ code: '123456' });
      expect(options.credentials).toBe('include');
    });

    it('refuse un code faux sans dire si c’est le code ou l’épreuve qui est en cause', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(reponse(200, { statut: 'mfa-requise' }))
          .mockResolvedValueOnce(
            reponse(401, {
              code: 'UNAUTHENTICATED',
              message: 'Invalid credentials',
              traceId: 'trace-3',
            }),
          ),
      );

      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);
      await remplir(utilisateur);
      await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

      await utilisateur.type(await screen.findByLabelText(/code de vérification/i), '000000');
      await utilisateur.click(screen.getByRole('button', { name: /^vérifier$/i }));

      const alerte = await screen.findByRole('alert');
      expect(alerte).toHaveTextContent(/n'est pas valable/i);
      expect(replace).not.toHaveBeenCalled();
    });

    it('ne laisse pas partir une saisie manifestement trop courte', async () => {
      const fetchSimule = vi.fn().mockResolvedValueOnce(reponse(200, { statut: 'mfa-requise' }));
      vi.stubGlobal('fetch', fetchSimule);

      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);
      await remplir(utilisateur);
      await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

      await utilisateur.type(await screen.findByLabelText(/code de vérification/i), '123');
      await utilisateur.click(screen.getByRole('button', { name: /^vérifier$/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/six chiffres/i);
      expect(fetchSimule).toHaveBeenCalledTimes(1);
    });
  });

  // CA-2 et CA-3 : le message ne dit jamais si l'adresse existe.
  it('affiche « Identifiants incorrects » sur un refus, sans rien de plus', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(401, {
          code: 'UNAUTHENTICATED',
          message: 'Invalid credentials',
          traceId: 'trace-1',
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    const alerte = await screen.findByRole('alert');
    expect(alerte).toHaveTextContent('Identifiants incorrects');
    expect(alerte.textContent).not.toMatch(/adresse|compte|existe|désactiv/i);
    expect(replace).not.toHaveBeenCalled();
  });

  it('distingue la limitation de débit, qui n’est pas un refus d’identifiants', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          reponse(429, { code: 'RATE_LIMITED', message: 'Too many', traceId: 'trace-2' }),
        ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/trop de tentatives/i);
  });

  it('explique la suspension de l’entreprise au lieu de parler d’identifiants (HRP-021, CA-1)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(403, {
          code: 'TENANT_SUSPENDED',
          message: 'Tenant is suspended',
          traceId: 'trace-3',
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    // Sans ce message, l'utilisateur part réinitialiser un mot de passe qui
    // fonctionne parfaitement.
    const alerte = await screen.findByRole('alert');
    expect(alerte).toHaveTextContent(/suspendu/i);
    expect(alerte).not.toHaveTextContent(/identifiants incorrects/i);
  });

  it('signale une panne réseau plutôt que des identifiants invalides', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const utilisateur = userEvent.setup();
    render(<FormulaireConnexion />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/serveur est injoignable/i);
  });

  // CA-5 : navigation au clavier et annonce des erreurs.
  describe('CA-5 — accessibilité', () => {
    it('atteint tous les champs et l’action au clavier, dans l’ordre', async () => {
      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);

      await utilisateur.tab();
      expect(screen.getByLabelText(/entreprise/i)).toHaveFocus();
      await utilisateur.tab();
      expect(screen.getByLabelText(/adresse électronique/i)).toHaveFocus();
      await utilisateur.tab();
      expect(screen.getByLabelText(/mot de passe/i)).toHaveFocus();
      await utilisateur.tab();
      expect(screen.getByRole('button', { name: /se connecter/i })).toHaveFocus();
    });

    it('lie l’erreur de champ au champ et l’annonce', async () => {
      const fetchSimule = vi.fn();
      vi.stubGlobal('fetch', fetchSimule);

      const utilisateur = userEvent.setup();
      render(<FormulaireConnexion />);

      await utilisateur.type(screen.getByLabelText(/adresse électronique/i), 'pas-une-adresse');
      await utilisateur.type(screen.getByLabelText(/mot de passe/i), 'quelque-chose');
      await utilisateur.click(screen.getByRole('button', { name: /se connecter/i }));

      const champ = screen.getByLabelText(/adresse électronique/i);
      expect(champ).toHaveAttribute('aria-invalid', 'true');

      const message = screen.getByRole('alert');
      expect(message).toHaveTextContent(/adresse électronique valide/i);
      expect(champ.getAttribute('aria-describedby')).toContain(message.id);

      // Une saisie manifestement invalide ne part pas sur le réseau.
      expect(fetchSimule).not.toHaveBeenCalled();
    });

    it('marque l’adresse et le mot de passe comme obligatoires', () => {
      render(<FormulaireConnexion />);
      expect(screen.getByLabelText(/adresse électronique/i)).toHaveAttribute(
        'aria-required',
        'true',
      );
      expect(screen.getByLabelText(/mot de passe/i)).toHaveAttribute('aria-required', 'true');
    });

    it('masque le mot de passe et le confie au gestionnaire du navigateur', () => {
      render(<FormulaireConnexion />);
      const champ = screen.getByLabelText(/mot de passe/i);
      expect(champ).toHaveAttribute('type', 'password');
      expect(champ).toHaveAttribute('autocomplete', 'current-password');
    });
  });
});

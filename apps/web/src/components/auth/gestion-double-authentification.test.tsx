import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@/test/render';
import { GestionDoubleAuthentification } from './gestion-double-authentification';

/**
 * Écran de réglage de la double authentification `PLT-SEC-001` (HRP-015).
 *
 * Ce qui se vérifie ici vit dans le navigateur : les codes de secours ne sont
 * montrés qu'une fois (CA-4), et la contrainte d'entreprise retire l'issue de
 * secours plutôt que de la laisser échouer au clic (CA-5).
 */

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
}));

function reponse(status: number, corps: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

const INACTIVE = { active: false, obligatoire: false, codesDeSecoursRestants: 0 };
const ACTIVE = { active: true, obligatoire: false, codesDeSecoursRestants: 8 };

describe('GestionDoubleAuthentification', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('propose l’activation lorsque le second facteur est absent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(200, INACTIVE)));

    render(<GestionDoubleAuthentification />);

    expect(
      await screen.findByRole('button', { name: /activer la double authentification/i }),
    ).toBeInTheDocument();
  });

  // CA-3 et CA-4 : configuration puis codes de secours, affichés une seule fois.
  it('affiche la clé, puis les huit codes après activation', async () => {
    const codes = Array.from({ length: 8 }, (_, index) => `ABCDE-FGHJ${index}`);
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, INACTIVE))
      .mockResolvedValueOnce(
        reponse(200, { secret: 'JBSWY3DPEHPK3PXP', otpauth: 'otpauth://totp/x?secret=y' }),
      )
      .mockResolvedValueOnce(reponse(200, { codesDeSecours: codes }))
      .mockResolvedValueOnce(reponse(200, ACTIVE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<GestionDoubleAuthentification />);

    await utilisateur.click(
      await screen.findByRole('button', { name: /activer la double authentification/i }),
    );

    // La clé est présentée en groupes, pour la recopie à la main.
    expect(await screen.findByText(/JBSW Y3DP EHPK 3PXP/)).toBeInTheDocument();

    await utilisateur.type(screen.getByLabelText(/code de vérification/i), '123456');
    await utilisateur.click(screen.getByRole('button', { name: /^activer$/i }));

    for (const code of codes) {
      expect(await screen.findByText(code)).toBeInTheDocument();
    }

    // Une fois les codes acquittés, l'écran revient à l'état — et ne les
    // réaffiche jamais : ils n'existent plus nulle part côté navigateur.
    await utilisateur.click(screen.getByRole('button', { name: /j'ai noté/i }));

    await waitFor(() => expect(screen.queryByText(codes[0] as string)).not.toBeInTheDocument());
    // Le gabarit authentifié doit relire l'acteur : la contrainte est levée.
    expect(refresh).toHaveBeenCalled();
  });

  // CA-5 : une exigence que son destinataire peut lever n'en est pas une.
  it('ne propose pas la désactivation lorsque l’entreprise l’impose', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(reponse(200, { ...ACTIVE, obligatoire: true })),
    );

    render(<GestionDoubleAuthentification />);

    expect(await screen.findByText(/votre entreprise impose/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^désactiver$/i })).not.toBeInTheDocument();
  });

  it('annonce la contrainte à un compte qui doit encore configurer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(reponse(200, { ...INACTIVE, obligatoire: true })),
    );

    render(<GestionDoubleAuthentification />);

    expect(await screen.findByText(/configuration requise/i)).toBeInTheDocument();
  });

  it('désigne le mot de passe, et non le code, quand la désactivation est refusée', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, ACTIVE))
      .mockResolvedValueOnce(
        reponse(401, { code: 'UNAUTHENTICATED', message: 'Invalid', traceId: 't' }),
      );
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<GestionDoubleAuthentification />);

    await utilisateur.type(await screen.findByLabelText(/mot de passe/i), 'mauvais');
    await utilisateur.click(screen.getByRole('button', { name: /^désactiver$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/mot de passe incorrect/i);
  });

  it('signale une API injoignable plutôt que de charger indéfiniment', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    render(<GestionDoubleAuthentification />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/serveur est injoignable/i);
  });
});

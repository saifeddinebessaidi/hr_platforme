import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FormulaireCreationEntreprise } from './formulaire-creation-entreprise';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `OPS-CMP-002` — création d'une entreprise (HRP-020).
 *
 * Le point vérifié en premier n'est pas ce que le formulaire envoie, mais ce
 * qu'il ne demande pas : aucun mot de passe de propriétaire.
 */

function reponse(status: number, corps?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

const SAISIE = {
  'Raison sociale': 'Medina Textile',
  'Identifiant d’URL': 'medina-textile',
  'Identifiant légal': 'TN-123456',
  // Le pays pré-remplit la devise et le fuseau : ils ne se saisissent pas.
  Pays: 'tn',
  'Adresse du Propriétaire': 'proprietaire@medina.tn',
};

const CREEE = {
  id: 'e-1',
  nom: 'Medina Textile',
  slug: 'medina-textile',
  proprietaire: { id: 'u-1', email: 'proprietaire@medina.tn' },
  invitation: { id: 'i-1', expiresAt: '2026-11-25T00:00:00.000Z' },
};

describe('FormulaireCreationEntreprise', () => {
  afterEach(() => vi.unstubAllGlobals());

  const remplir = async (utilisateur: ReturnType<typeof userEvent.setup>) => {
    for (const [libelle, valeur] of Object.entries(SAISIE)) {
      await utilisateur.type(screen.getByLabelText(new RegExp(`^${libelle}`, 'i')), valeur);
    }
  };

  it('ne demande aucun mot de passe de propriétaire', () => {
    render(<FormulaireCreationEntreprise />);

    expect(screen.queryByLabelText(/mot de passe/i)).not.toBeInTheDocument();
  });

  it('envoie l’entreprise et l’adresse du Propriétaire, normalisées', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(201, CREEE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));

    await waitFor(() => expect(fetchSimule).toHaveBeenCalled());

    const [url, options] = fetchSimule.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/console/entreprises');
    const corps = JSON.parse(options.body as string);
    // Le pays et la devise partent en majuscules : `tn` et `TN` sont le même
    // pays, et laisser les deux entrer en base rendrait toute comparaison
    // douteuse.
    expect(corps).toMatchObject({
      pays: 'TN',
      devise: 'TND',
      confirmerIdentifiantLegalExistant: false,
    });
    expect(corps).not.toHaveProperty('motDePasse');
  });

  it('retrouve le pays par son nom et en déduit devise et fuseau, modifiables', async () => {
    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);

    await utilisateur.type(screen.getByLabelText(/^Pays/i), 'tunisie');

    expect(screen.getByLabelText(/^Devise/i)).toHaveValue('TND');
    expect(screen.getByLabelText(/^Fuseau horaire/i)).toHaveValue('Africa/Tunis');

    // Une suggestion, pas une règle : la devise se corrige à la main.
    const devise = screen.getByLabelText(/^Devise/i);
    await utilisateur.clear(devise);
    await utilisateur.type(devise, 'EUR');
    expect(devise).toHaveValue('EUR');
  });

  it('laisse l’identifiant d’URL facultatif et annonce celui qui sera tiré du nom', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(201, CREEE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    for (const [libelle, valeur] of Object.entries(SAISIE)) {
      if (libelle === 'Identifiant d’URL') continue;
      await utilisateur.type(screen.getByLabelText(new RegExp(`^${libelle}`, 'i')), valeur);
    }

    expect(screen.getByText(/ce sera « medina-textile »/i)).toBeInTheDocument();

    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));
    await waitFor(() => expect(fetchSimule).toHaveBeenCalled());

    const corps = JSON.parse(
      (fetchSimule.mock.calls[0] as [string, RequestInit])[1].body as string,
    );
    expect(corps).not.toHaveProperty('slug');
  });

  it('annonce la création et l’invitation partie', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(201, CREEE)));

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));

    const confirmation = await screen.findByRole('status');
    expect(confirmation).toHaveTextContent(/Medina Textile est créée/i);
    expect(confirmation).toHaveTextContent(/proprietaire@medina\.tn/);
  });

  it('exige une confirmation explicite sur un identifiant légal déjà utilisé (CA-5)', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Legal id already used',
          traceId: 't',
          details: [
            {
              field: 'identifiantLegal',
              rule: 'identifiant-legal-deja-utilise',
              params: { pays: 'FR' },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(reponse(201, CREEE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));

    // L'avertissement nomme le pays, et le bouton change de sens.
    expect(await screen.findByRole('alert')).toHaveTextContent(/déjà utilisé.*FR/i);
    const confirmer = await screen.findByRole('button', { name: /créer quand même/i });

    await utilisateur.click(confirmer);

    await waitFor(() => expect(fetchSimule).toHaveBeenCalledTimes(2));
    const corps = JSON.parse((fetchSimule.mock.calls[1]![1] as RequestInit).body as string);
    expect(corps.confirmerIdentifiantLegalExistant).toBe(true);
  });

  it('annule la confirmation dès qu’une saisie change', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Legal id already used',
          traceId: 't',
          details: [
            { field: 'identifiantLegal', rule: 'identifiant-legal-deja-utilise', params: {} },
          ],
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));
    await screen.findByRole('button', { name: /créer quand même/i });

    // Confirmer un doublon puis changer la raison sociale reviendrait à créer
    // autre chose que ce qui a été vu.
    await utilisateur.type(screen.getByLabelText(/^raison sociale/i), ' SA');

    expect(screen.getByRole('button', { name: /créer et inviter/i })).toBeInTheDocument();
  });

  it('refuse sans appel un doublon dans le même pays', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Legal id already used in TN',
          traceId: 't',
          details: [{ field: 'identifiantLegal', rule: 'deja-utilise-dans-ce-pays' }],
        }),
      ),
    );

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await remplir(utilisateur);
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/entreprise active de ce pays/i);
    expect(screen.queryByRole('button', { name: /créer quand même/i })).not.toBeInTheDocument();
  });

  it('signale une saisie invalide sans appeler l’API', async () => {
    const fetchSimule = vi.fn();
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<FormulaireCreationEntreprise />);
    await utilisateur.type(screen.getByLabelText(/^raison sociale/i), 'Medina');
    await utilisateur.click(screen.getByRole('button', { name: /créer et inviter/i }));

    // Le message global **et** les champs fautifs sont signalés.
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(1);
    expect(fetchSimule).not.toHaveBeenCalled();
  });
});

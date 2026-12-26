import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FicheEntreprise } from './fiche-entreprise';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `OPS-CMP-003` — fiche d'entreprise (HRP-021).
 *
 * Ce qui est vérifié ici est l'ordre des choses : l'avertissement avant le
 * motif, le motif avant l'envoi, et le serveur comme seule source de l'état
 * affiché après coup.
 */

function reponse(status: number, corps?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

const ACTIVE = {
  id: 'e-1',
  nom: 'Medina Textile',
  slug: 'medina-textile',
  identifiantLegal: 'TN-123456',
  pays: 'TN',
  devise: 'TND',
  fuseau: 'Africa/Tunis',
  statut: 'ACTIVE',
  motifStatut: null,
  statutChangeLe: null,
  offre: { maxEmployes: null, modulesActifs: ['conges', 'rapports'] },
  utilisateursActifs: 12,
  creeLe: '2026-01-05T08:00:00.000Z',
  hebergement: { mode: 'SHARED', base: null, changeLe: null },
};

const SUSPENDUE = {
  ...ACTIVE,
  statut: 'SUSPENDED',
  motifStatut: 'impayé de la facture de novembre',
  statutChangeLe: '2026-11-18T10:00:00.000Z',
};

const MOTIF = 'impayé de la facture de novembre';

/** Un motif hors liste s'ajoute, puis se valide avec Entrée. */
async function saisirMotif(
  utilisateur: ReturnType<typeof userEvent.setup>,
  motif: string,
): Promise<void> {
  await utilisateur.selectOptions(screen.getByLabelText(/^motif/i), '+ Ajouter…');
  await utilisateur.type(screen.getByLabelText(/^motif/i), `${motif}{Enter}`);
}

// La section a son propre test ; ici, elle ajouterait un appel aux scénarios.
vi.mock('./administrateurs-entreprise', () => ({ AdministrateursEntreprise: () => null }));

describe('FicheEntreprise', () => {
  afterEach(() => vi.unstubAllGlobals());

  const monter = async (fiche: unknown = ACTIVE) => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, fiche));
    vi.stubGlobal('fetch', fetchSimule);
    render(<FicheEntreprise id="e-1" />);
    await screen.findByText(/medina-textile/);
    return fetchSimule;
  };

  it('affiche l’offre et l’état, sans aucune donnée RH', async () => {
    await monter();

    expect(screen.getByText('Sans plafond')).toBeInTheDocument();
    expect(screen.getByText(/Congés, Rapports/)).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('avertit que rien n’est supprimé avant de demander le motif (CA-2)', async () => {
    await monter();

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /suspendre/i }));

    expect(screen.getByRole('note')).toHaveTextContent(/aucune donnée n’est supprimée/i);
    expect(screen.getByLabelText(/^motif/i)).toBeInTheDocument();
  });

  it('refuse d’envoyer une suspension sans motif réel (CA-5)', async () => {
    const fetchSimule = await monter();

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /suspendre/i }));
    await saisirMotif(utilisateur, 'x');
    await utilisateur.click(screen.getByRole('button', { name: /^confirmer$/i }));

    // Un seul appel : celui du chargement initial.
    expect(fetchSimule).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/vérifiez les champs signalés/i)).toBeInTheDocument();
  });

  it('envoie la suspension avec son motif, puis relit la fiche au serveur', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, ACTIVE))
      .mockResolvedValueOnce(reponse(200, SUSPENDUE))
      .mockResolvedValueOnce(reponse(200, SUSPENDUE));
    vi.stubGlobal('fetch', fetchSimule);

    render(<FicheEntreprise id="e-1" />);
    await screen.findByText(/medina-textile/);

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /suspendre/i }));
    await saisirMotif(utilisateur, MOTIF);
    await utilisateur.click(screen.getByRole('button', { name: /^confirmer$/i }));

    await waitFor(() => expect(fetchSimule).toHaveBeenCalledTimes(3));

    const [url, options] = fetchSimule.mock.calls[1] as [string, RequestInit];
    expect(url).toContain('/console/entreprises/e-1/statut');
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(options.body as string)).toEqual({ statut: 'SUSPENDED', motif: MOTIF });

    // L'état affiché vient de la relecture, pas d'une recopie locale.
    expect(await screen.findByRole('button', { name: /réactiver/i })).toBeInTheDocument();
  });

  it('propose la réactivation, sans l’avertissement de suspension', async () => {
    await monter(SUSPENDUE);

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /réactiver/i }));

    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByText(MOTIF)).toBeInTheDocument();
  });

  it('traduit un état déjà atteint autrement qu’en « conflit »', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, ACTIVE))
      .mockResolvedValueOnce(
        reponse(409, {
          code: 'CONFLICT',
          message: 'Tenant already SUSPENDED',
          traceId: 't',
          details: [{ field: 'statut', rule: 'deja-dans-cet-etat' }],
        }),
      );
    vi.stubGlobal('fetch', fetchSimule);

    render(<FicheEntreprise id="e-1" />);
    await screen.findByText(/medina-textile/);

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /suspendre/i }));
    await saisirMotif(utilisateur, MOTIF);
    await utilisateur.click(screen.getByRole('button', { name: /^confirmer$/i }));

    expect(await screen.findByText(/déjà dans cet état/i)).toBeInTheDocument();
  });

  it('envoie l’offre : plafond vide = sans limite, cases = modules (CA-4)', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, ACTIVE));
    vi.stubGlobal('fetch', fetchSimule);

    render(<FicheEntreprise id="e-1" />);
    await screen.findByText(/medina-textile/);

    const utilisateur = userEvent.setup();
    await utilisateur.click(screen.getByRole('button', { name: /enregistrer l’offre/i }));

    await utilisateur.type(screen.getByLabelText(/employés inclus/i), '50');
    await utilisateur.click(screen.getByLabelText('Performance'));
    await saisirMotif(utilisateur, 'passage à l’offre Essentiel');
    await utilisateur.click(screen.getByRole('button', { name: /enregistrer l’offre/i }));

    await waitFor(() => expect(fetchSimule).toHaveBeenCalledTimes(3));
    const corps = JSON.parse((fetchSimule.mock.calls[1]![1] as RequestInit).body as string);
    expect(corps.maxEmployes).toBe(50);
    expect(corps.modulesActifs.sort()).toEqual(['conges', 'performance', 'rapports']);
  });

  it('affiche l’erreur de l’API quand la fiche est inaccessible', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          reponse(403, { code: 'FORBIDDEN', message: 'Permission denied', traceId: 't' }),
        ),
    );

    render(<FicheEntreprise id="e-1" />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

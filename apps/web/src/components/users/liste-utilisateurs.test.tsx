import userEvent from '@testing-library/user-event';
import { GARDE_DERNIER_PROPRIETAIRE } from '@hrp/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ListeUtilisateurs } from './liste-utilisateurs';
import { render, screen, waitFor, within } from '@/test/render';

/**
 * Écran `PLT-USR-001` — administration des comptes (HRP-024).
 *
 * Ce qui se vérifie ici n'est pas que l'écran affiche : c'est qu'il **dit ce
 * qui s'est passé**. Un garde-fou serveur rendu sous la forme « conflit »
 * serait pris pour une panne, et l'administrateur recommencerait jusqu'à
 * appeler le support.
 */

function reponse(status: number, corps?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => corps,
  } as Response;
}

const PROPRIETAIRE = {
  id: 'u-1',
  nom: 'Leila',
  email: 'leila@medina.tn',
  statut: 'ACTIVE' as const,
  roles: [{ code: 'owner', scope: 'ENTREPRISE' as const, scopeRef: null }],
  derniereConnexion: '2026-11-17T09:30:00.000Z',
  invitationEnAttente: null,
  creeLe: '2026-01-05T08:00:00.000Z',
};

const INVITE = {
  id: 'u-2',
  nom: 'Karim',
  email: 'karim@medina.tn',
  statut: 'INVITED' as const,
  roles: [],
  derniereConnexion: null,
  invitationEnAttente: { id: 'i-9', expireLe: '2026-11-25T00:00:00.000Z' },
  creeLe: '2026-11-10T08:00:00.000Z',
};

const PAGE = { items: [PROPRIETAIRE, INVITE], total: 2, page: 1, pageSize: 25 };

describe('ListeUtilisateurs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('affiche statut, rôles portés et dernière connexion', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(200, PAGE)));

    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /leila@medina\.tn/i });
    expect(within(ligne).getByText(/actif/i)).toBeInTheDocument();
    expect(within(ligne).getByText(/Propriétaire \(Toute l’entreprise\)/)).toBeInTheDocument();

    const invite = screen.getByRole('row', { name: /karim@medina\.tn/i });
    expect(within(invite).getByText(/jamais/i)).toBeInTheDocument();
    expect(within(invite).getByText(/aucun rôle/i)).toBeInTheDocument();
  });

  /** La recherche part à l'API : filtrer ici mentirait sur le total. */
  it('envoie les filtres au serveur plutôt que de trier localement', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, PAGE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);
    await screen.findByRole('row', { name: /leila@medina\.tn/i });

    await utilisateur.type(screen.getByLabelText(/^adresse/i), 'karim');
    await utilisateur.selectOptions(screen.getByLabelText(/^statut/i), 'DISABLED');
    await utilisateur.click(screen.getByRole('button', { name: /appliquer/i }));

    await waitFor(() => {
      const derniere = String(fetchSimule.mock.calls.at(-1)?.[0]);
      expect(derniere).toContain('recherche=karim');
      expect(derniere).toContain('statut=DISABLED');
    });
  });

  it('ne propose le renvoi d’invitation que là où une invitation est en attente', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponse(200, PAGE)));

    render(<ListeUtilisateurs />);

    const invite = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    expect(within(invite).getByRole('button', { name: /renvoyer/i })).toBeInTheDocument();

    const actif = screen.getByRole('row', { name: /leila@medina\.tn/i });
    expect(within(actif).queryByRole('button', { name: /renvoyer/i })).not.toBeInTheDocument();
  });

  /**
   * Le cœur de `CA-2` côté écran : le refus doit **expliquer**, sinon il
   * passe pour une panne.
   */
  it('explique en français le refus du dernier Propriétaire', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, PAGE))
      .mockResolvedValueOnce(
        reponse(409, {
          code: 'CONFLICT',
          message: 'the company must keep at least one active owner',
          traceId: 't',
          details: [
            { field: 'roles', rule: GARDE_DERNIER_PROPRIETAIRE, params: { surSoiMeme: true } },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /leila@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /désactiver/i }));
    await utilisateur.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /couper l’accès/i }),
    );

    const alerte = await screen.findByRole('alert');
    expect(alerte).toHaveTextContent(/au moins un Propriétaire actif/i);
    expect(alerte).not.toHaveTextContent(/conflit/i);
  });

  it('envoie le jeu de rôles en entier, jamais un delta', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, PAGE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /modifier les rôles/i }));

    const dialogue = await screen.findByRole('dialog');
    await utilisateur.click(within(dialogue).getByLabelText('Manager'));
    await utilisateur.click(within(dialogue).getByRole('button', { name: /enregistrer/i }));

    await waitFor(() => {
      const appel = fetchSimule.mock.calls.find(([url]) => String(url).includes('/roles'));
      expect(appel).toBeDefined();
      const corps = JSON.parse((appel![1] as RequestInit).body as string);
      // Le jeu complet, portée comprise : l'écran montre un état, il envoie
      // cet état.
      expect(corps.roles).toEqual([{ code: 'manager', scope: 'EQUIPE_DIRECTE' }]);
    });
  });

  /**
   * `HRP-025` : couper n'est pas supprimer, et l'écran doit le dire **avant**
   * le clic, pas après.
   */
  it('avertit que rien n’est supprimé avant de couper, et consigne le motif saisi', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, PAGE))
      .mockResolvedValueOnce(reponse(200, { compte: INVITE, reaffectations: [] }))
      .mockResolvedValue(reponse(200, PAGE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /désactiver/i }));

    const dialogue = await screen.findByRole('dialog');
    expect(within(dialogue).getByRole('note')).toHaveTextContent(/Aucune donnée n’est supprimée/i);

    await utilisateur.type(within(dialogue).getByLabelText(/motif/i), 'Départ au 30 novembre');
    await utilisateur.click(within(dialogue).getByRole('button', { name: /couper l’accès/i }));

    await waitFor(() => {
      const appel = fetchSimule.mock.calls.find(([url]) => String(url).includes('/statut'));
      expect(appel).toBeDefined();
      expect(JSON.parse((appel![1] as RequestInit).body as string)).toEqual({
        statut: 'DISABLED',
        motif: 'Départ au 30 novembre',
      });
    });

    const confirmation = await screen.findByRole('status');
    expect(confirmation).toHaveTextContent(/sessions ouvertes sont fermées/i);
    expect(confirmation).toHaveTextContent(/conservés/i);
  });

  /** `CA-5` : ce qui attendait le compte coupé est nommé au moment où on coupe. */
  it('signale ce que le compte coupé laisse en attente', async () => {
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, PAGE))
      .mockResolvedValueOnce(
        reponse(200, {
          compte: INVITE,
          reaffectations: [{ domaine: 'conges', type: 'validation', nombre: 3 }],
        }),
      )
      .mockResolvedValue(reponse(200, PAGE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /désactiver/i }));
    await utilisateur.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /couper l’accès/i }),
    );

    const signalement = await screen.findByRole('note');
    expect(signalement).toHaveTextContent(/3 éléments attendent une réaffectation/i);
    expect(signalement).toHaveTextContent(/conges — validation : 3/i);
  });

  /** Une réactivation ne demande ni motif ni confirmation : elle rend, elle n'ôte rien. */
  it('réactive sans boîte de dialogue', async () => {
    const desactive = { ...INVITE, statut: 'DISABLED' as const, invitationEnAttente: null };
    const fetchSimule = vi
      .fn()
      .mockResolvedValueOnce(reponse(200, { ...PAGE, items: [desactive] }))
      .mockResolvedValueOnce(reponse(200, { compte: INVITE, reaffectations: [] }))
      .mockResolvedValue(reponse(200, { ...PAGE, items: [desactive] }));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /réactiver/i }));

    await waitFor(() => {
      const appel = fetchSimule.mock.calls.find(([url]) => String(url).includes('/statut'));
      expect(JSON.parse((appel![1] as RequestInit).body as string)).toEqual({ statut: 'ACTIVE' });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(/retrouve les rôles/i);
  });

  /** `CA-5` : l'administrateur ouvre la porte, il n'entre pas. */
  it('n’affiche aucun mot de passe après une réinitialisation', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, PAGE));
    vi.stubGlobal('fetch', fetchSimule);

    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /leila@medina\.tn/i });
    await utilisateur.click(
      within(ligne).getByRole('button', { name: /réinitialiser le mot de passe/i }),
    );

    const confirmation = await screen.findByRole('status');
    expect(confirmation).toHaveTextContent(/Aucun mot de passe ne vous est communiqué/i);
    expect(screen.queryByText(/mot de passe provisoire/i)).not.toBeInTheDocument();
  });
});

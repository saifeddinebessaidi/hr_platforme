import userEvent from '@testing-library/user-event';
import { GARDE_DERNIER_PROPRIETAIRE, type RoleAttribuable } from '@hrp/shared';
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

const role = (
  code: string,
  libelle: string,
  porteesAutorisees: RoleAttribuable['porteesAutorisees'],
  systeme = true,
): RoleAttribuable => ({
  code,
  libelle,
  systeme,
  porteesAutorisees,
  porteeParDefaut: porteesAutorisees[0]!,
});

/** Ce que l'écran lit à côté de la liste, et que les scénarios ne comptent pas. */
const REFERENCES: Record<string, unknown> = {
  '/utilisateurs/roles': [
    role('owner', 'Propriétaire', ['ENTREPRISE']),
    role('manager', 'Manager', ['EQUIPE_DIRECTE', 'SOUS_ARBRE']),
    role('hr_officer', 'Chargé RH', ['DEPARTEMENT', 'SITE']),
    role('rh_paie', 'RH paie', ['ENTREPRISE'], false),
  ],
  '/departements': [
    { id: 'd-1', nom: 'Tech' },
    { id: 'd-2', nom: 'Finance' },
  ],
  '/sites': [{ id: 's-1', nom: 'Tunis' }],
};

function simulerFetch(fetchSimule: (url: string, init?: RequestInit) => unknown): void {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const cle = Object.keys(REFERENCES).find((chemin) => String(url).endsWith(chemin));
    return cle && !init?.body
      ? Promise.resolve(reponse(200, REFERENCES[cle]))
      : fetchSimule(url, init);
  });
}

describe('ListeUtilisateurs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('affiche statut, rôles portés et dernière connexion', async () => {
    simulerFetch(vi.fn().mockResolvedValue(reponse(200, PAGE)));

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
    simulerFetch(fetchSimule);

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
    simulerFetch(vi.fn().mockResolvedValue(reponse(200, PAGE)));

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
    simulerFetch(fetchSimule);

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
    simulerFetch(fetchSimule);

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
      expect(corps.roles).toEqual([{ code: 'manager', scope: 'EQUIPE_DIRECTE', scopeRef: null }]);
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
    simulerFetch(fetchSimule);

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
    simulerFetch(fetchSimule);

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
    simulerFetch(fetchSimule);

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
    simulerFetch(fetchSimule);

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

  const corpsEnvoye = (fetchSimule: ReturnType<typeof vi.fn>, fragment: string): unknown => {
    const appel = fetchSimule.mock.calls.find(([url]) => String(url).includes(fragment));
    return JSON.parse((appel![1] as RequestInit).body as string);
  };

  it('attribue un rôle créé par l’entreprise, et exige le département d’un chargé RH', async () => {
    const fetchSimule = vi.fn().mockResolvedValue(reponse(200, PAGE));
    simulerFetch(fetchSimule);
    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    const ligne = await screen.findByRole('row', { name: /karim@medina\.tn/i });
    await utilisateur.click(within(ligne).getByRole('button', { name: /modifier les rôles/i }));
    const dialogue = await screen.findByRole('dialog');
    await utilisateur.click(within(dialogue).getByLabelText('RH paie'));
    await utilisateur.click(within(dialogue).getByLabelText('Chargé RH'));

    const enregistrer = within(dialogue).getByRole('button', { name: /enregistrer/i });
    expect(enregistrer).toBeDisabled();
    await utilisateur.selectOptions(
      within(dialogue).getByLabelText('Périmètre du rôle Chargé RH'),
      await within(dialogue).findByRole('option', { name: 'Finance' }),
    );
    await utilisateur.click(enregistrer);

    await waitFor(() =>
      expect(corpsEnvoye(fetchSimule, '/u-2/roles')).toEqual({
        roles: [
          { code: 'rh_paie', scope: 'ENTREPRISE', scopeRef: null },
          { code: 'hr_officer', scope: 'DEPARTEMENT', scopeRef: 'd-2' },
        ],
      }),
    );
  });

  it('conserve chaque périmètre déjà attribué quand on touche à un autre rôle', async () => {
    const roles = [
      { code: 'hr_officer', scope: 'DEPARTEMENT', scopeRef: 'd-1' },
      { code: 'hr_officer', scope: 'SITE', scopeRef: 's-1' },
    ];
    const fetchSimule = vi
      .fn()
      .mockResolvedValue(reponse(200, { ...PAGE, items: [{ ...INVITE, roles }] }));
    simulerFetch(fetchSimule);
    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);

    await utilisateur.click(await screen.findByRole('button', { name: /modifier les rôles/i }));
    const dialogue = await screen.findByRole('dialog');
    await utilisateur.click(within(dialogue).getByLabelText('Manager'));
    await utilisateur.click(within(dialogue).getByRole('button', { name: /enregistrer/i }));

    await waitFor(() =>
      expect(corpsEnvoye(fetchSimule, '/u-2/roles')).toEqual({
        roles: [...roles, { code: 'manager', scope: 'EQUIPE_DIRECTE', scopeRef: null }],
      }),
    );
  });

  it('invite une adresse avec son rôle, et nomme un refus sans fermer la boîte', async () => {
    const refus = {
      envoyees: [],
      refusees: [{ email: 'rh@medina.tn', raison: 'compte-actif-existant' }],
    };
    const fetchSimule = vi.fn((url: string) =>
      Promise.resolve(reponse(200, String(url).includes('/invitations') ? refus : PAGE)),
    );
    simulerFetch(fetchSimule);
    const utilisateur = userEvent.setup();
    render(<ListeUtilisateurs />);
    await screen.findByRole('row', { name: /karim@medina\.tn/i });

    await utilisateur.click(screen.getByRole('button', { name: 'Inviter un utilisateur' }));
    const dialogue = await screen.findByRole('dialog');
    await utilisateur.type(within(dialogue).getByLabelText(/adresse/i), 'RH@medina.tn');
    await utilisateur.click(within(dialogue).getByLabelText('RH paie'));
    await utilisateur.click(within(dialogue).getByRole('button', { name: /envoyer/i }));

    expect(await within(dialogue).findByText(/un compte existe déjà/i)).toBeInTheDocument();
    expect(corpsEnvoye(fetchSimule, '/invitations')).toEqual({
      invitations: [
        {
          email: 'rh@medina.tn',
          roles: [{ code: 'rh_paie', scope: 'ENTREPRISE', scopeRef: null }],
        },
      ],
    });
  });
});

import {
  PERMISSIONS,
  SCOPES,
  type CalendrierEquipe,
  type DemandeDetail,
  type DemandeFiche,
  type SoldeConge,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { EspaceConges } from './espace-conges';
import { render, screen, waitFor, within } from '@/test/render';

/**
 * Écran des congés : mon calendrier, mes cartes, et le calendrier d'un
 * périmètre pour qui valide.
 *
 * Ce qui s'y vérifie : aucun identifiant d'employé ne part au serveur
 * (`RG-SEC-02`), le statut est dit et pas seulement peint, l'annulation
 * n'est proposée que si le serveur l'ouvre et sur une demande en attente,
 * et le sélecteur de vue ne propose que ce que les droits couvrent.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { navigation } = vi.hoisted(() => ({
  navigation: { parametres: new URLSearchParams(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.parametres,
  usePathname: () => '/conges',
  useRouter: () => ({ replace: navigation.replace, push: vi.fn(), refresh: vi.fn() }),
}));

const { droits } = vi.hoisted(() => ({
  droits: { valeur: {} as Record<string, string> },
}));
vi.mock('@/components/layout/contexte-utilisateur', () => ({
  usePermissions: () => new Set(Object.keys(droits.valeur)),
  useContexteUtilisateur: () => ({
    contexte: { permissions: droits.valeur },
    chargement: false,
  }),
}));

const EMPLOYE = {
  [PERMISSIONS.CONGES_DEMANDE_SOUMETTRE]: SCOPES.PROPRE,
  [PERMISSIONS.CONGES_DEMANDE_CONSULTER]: SCOPES.PROPRE,
  [PERMISSIONS.CONGES_DEMANDE_ANNULER]: SCOPES.PROPRE,
  [PERMISSIONS.CONGES_SOLDE_CONSULTER]: SCOPES.PROPRE,
};
const MANAGER = { ...EMPLOYE, [PERMISSIONS.CONGES_DEMANDE_VALIDER]: SCOPES.EQUIPE_DIRECTE };
const RH = {
  ...EMPLOYE,
  [PERMISSIONS.CONGES_DEMANDE_VALIDER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: SCOPES.ENTREPRISE,
};

/** L'administrateur : il voit les calendriers, jamais les demandes, et n'a pas de dossier. */
const ADMIN = {
  [PERMISSIONS.CONGES_CALENDRIER_SUPERVISER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.CONGES_DEMANDE_CONSULTER]: SCOPES.PROPRE,
  [PERMISSIONS.CONGES_SOLDE_CONSULTER]: SCOPES.PROPRE,
};

const demande = (
  id: string,
  statut: DemandeFiche['statut'],
  debut: string,
  fin: string,
): DemandeFiche => ({
  id,
  employeId: 'e-1',
  typeCongeId: 't-cp',
  typeCode: 'CP',
  typeNature: 'CONGE' as const,
  titre: null,
  heureDebutMinutes: null,
  dureeMinutes: null,
  typeLibelle: 'Congé payé',
  typeCouleur: '#2e7d32',
  debut,
  fin,
  debutDemiJournee: 'MATIN',
  finDemiJournee: 'APRES_MIDI',
  demiJournees: 6,
  statut,
  motif: null,
  justificatifId: null,
  valideurId: 'u-manager',
  valideurSource: 'MANAGER',
  decideLe: null,
  motifDerogation: null,
  workflowId: null,
  etapeCircuit: null,
  soumiseLe: '2026-05-20T08:00:00.000Z',
});

const EN_ATTENTE = demande('d-1', 'EN_ATTENTE', '2026-06-08', '2026-06-10');
const REFUSEE = demande('d-2', 'REFUSEE', '2026-06-22', '2026-06-22');
const VALIDEE = demande('d-3', 'VALIDEE', '2026-06-15', '2026-06-15');

const SOLDES: SoldeConge[] = [
  {
    typeCongeId: 't-cp',
    typeCongeCode: 'CP',
    typeCongeLibelle: 'Congé payé',
    acquisDemiJournees: 50,
    prisDemiJournees: 10,
    enAttenteDemiJournees: 6,
    disponibleDemiJournees: 34,
    arreteAu: '2026-06-01',
    fige: false,
  },
];

const detail = (fiche: DemandeFiche, autorise: boolean): DemandeDetail =>
  ({
    ...fiche,
    decision: null,
    annulation: { autorise, refus: null, motifObligatoire: false, prorata: false },
  }) as unknown as DemandeDetail;

const CALENDRIER: CalendrierEquipe = {
  mois: '2026-06',
  debut: '2026-06-01',
  fin: '2026-06-30',
  effectif: 8,
  absences: [
    {
      demandeId: 'd-9',
      employeId: 'e-9',
      nom: 'Amina Benali',
      typeCode: 'CP',
      typeLibelle: 'Congé payé',
      typeCouleur: '#2e7d32',
      debut: '2026-06-03',
      fin: '2026-06-04',
      statut: 'EN_ATTENTE',
    },
  ],
  jours: [],
};

function router(routes: Record<string, unknown>): void {
  apiFetch.mockImplementation((chemin: string) => {
    const cle = Object.keys(routes).find((prefixe) => chemin.startsWith(prefixe));
    return cle === undefined ? Promise.resolve([]) : Promise.resolve(routes[cle]);
  });
}

const appelsA = (prefixe: string): string[] =>
  apiFetch.mock.calls.map((c) => String(c[0])).filter((c) => c.startsWith(prefixe));

describe('Écran des congés', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    navigation.replace.mockReset();
    navigation.parametres = new URLSearchParams('mois=2026-06');
    droits.valeur = EMPLOYE;
    router({
      '/conges/demandes/d-1': detail(EN_ATTENTE, true),
      '/conges/demandes/d-3': detail(VALIDEE, false),
      '/conges/demandes': [EN_ATTENTE, REFUSEE, VALIDEE],
      '/moi/soldes': SOLDES,
    });
  });

  it('lit mes demandes sans passer d’identifiant d’employé — RG-SEC-02', async () => {
    render(<EspaceConges />);

    await screen.findByRole('heading', { name: 'Mes demandes de congé' });
    expect(appelsA('/conges/demandes')).toContain('/conges/demandes');
  });

  it('montre le solde et le compte de mes demandes par statut', async () => {
    render(<EspaceConges />);

    expect(await screen.findByText('17 j')).toBeInTheDocument();
    const carte = screen.getByRole('heading', { name: 'Mes demandes' }).closest('section');
    expect(
      within(carte as HTMLElement)
        .getAllByRole('definition')
        .map((d) => d.textContent),
    ).toEqual(['1', '1', '1']);
  });

  it('peint chaque statut et le dit dans le nom de la pastille', async () => {
    render(<EspaceConges />);

    const attente = await screen.findAllByRole('button', { name: /Congé payé — En attente/ });
    // Une pastille par jour couvert : du 8 au 10 juin.
    expect(attente).toHaveLength(3);
    expect(attente[0]).toHaveClass('bg-pending-surface');
    expect(screen.getByRole('button', { name: /Congé payé — Refusée/ })).toHaveClass(
      'bg-destructive-surface',
    );
    expect(screen.getByRole('button', { name: /Congé payé — Validée/ })).toHaveClass(
      'bg-success-surface',
    );
  });

  it('ouvre le détail et annule une demande en attente — HRP-064', async () => {
    const utilisateur = userEvent.setup();
    render(<EspaceConges />);

    const [pastille] = await screen.findAllByRole('button', { name: /Congé payé — En attente/ });
    await utilisateur.click(pastille as HTMLElement);
    const dialogue = await screen.findByRole('dialog');

    await utilisateur.click(
      await within(dialogue).findByRole('button', { name: 'Annuler ma demande' }),
    );
    await utilisateur.click(
      within(dialogue).getByRole('button', { name: 'Confirmer l’annulation' }),
    );

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/conges/demandes/d-1/annuler', {
        method: 'POST',
        body: {},
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('ne propose pas d’annuler une absence accordée', async () => {
    const utilisateur = userEvent.setup();
    render(<EspaceConges />);

    await utilisateur.click(await screen.findByRole('button', { name: /Congé payé — Validée/ }));
    const dialogue = await screen.findByRole('dialog');

    await within(dialogue).findByText('Validée');
    expect(within(dialogue).queryByRole('button', { name: 'Annuler ma demande' })).toBeNull();
  });

  it('ne montre ni sélecteur ni file à valider à un employé', async () => {
    render(<EspaceConges />);

    await screen.findByRole('heading', { name: 'Mes demandes de congé' });
    expect(screen.queryByRole('group', { name: 'Afficher' })).not.toBeInTheDocument();
    expect(screen.queryByText('En attente de ma validation')).not.toBeInTheDocument();
    expect(appelsA('/conges/demandes/a-valider')).toEqual([]);
  });

  it('propose à un manager son calendrier et son équipe, sans départements', async () => {
    droits.valeur = MANAGER;
    router({
      '/conges/demandes/a-valider': [{ id: 'x' }, { id: 'y' }],
      '/conges/demandes': [],
      '/moi/soldes': SOLDES,
    });
    render(<EspaceConges />);

    const vues = await screen.findByRole('group', { name: 'Afficher' });
    expect(
      within(vues)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.textContent),
    ).toEqual(['Mon calendrier', 'Mon équipe']);
    expect(within(vues).getByRole('radio', { name: 'Mon calendrier' })).toBeChecked();
    expect(screen.queryByRole('button', { name: /^Départements/ })).not.toBeInTheDocument();
    const carte = (await screen.findByText('En attente de ma validation')).closest('section');
    await within(carte as HTMLElement).findByText('2');
    expect(appelsA('/departements')).toEqual([]);
  });

  it('montre le calendrier du périmètre et mène à la demande', async () => {
    droits.valeur = MANAGER;
    navigation.parametres = new URLSearchParams('mois=2026-06&vue=perimetre');
    router({ '/conges/calendrier': CALENDRIER, '/conges/demandes': [], '/moi/soldes': SOLDES });
    const utilisateur = userEvent.setup();
    render(<EspaceConges />);

    const [pastille] = await screen.findAllByRole('button', {
      name: /^Amina Benali — Congé payé, En attente/,
    });
    expect(appelsA('/conges/calendrier')).toEqual(['/conges/calendrier?mois=2026-06']);

    await utilisateur.click(pastille as HTMLElement);
    const dialogue = await screen.findByRole('dialog');
    expect(within(dialogue).getByRole('link', { name: 'Ouvrir pour décider' })).toHaveAttribute(
      'href',
      '/conges/d-9',
    );
  });

  it('resserre à un département choisi quand la portée couvre l’entreprise', async () => {
    droits.valeur = RH;
    navigation.parametres = new URLSearchParams('mois=2026-06&vue=departement:dep-fin');
    router({
      '/departements': [
        {
          id: 'dep-fin',
          code: 'FIN',
          nom: 'Finance',
          parentId: null,
          responsableEmployeId: null,
          statut: 'ACTIF',
        },
      ],
      '/conges/calendrier': CALENDRIER,
      '/conges/demandes': [],
      '/moi/soldes': SOLDES,
    });
    render(<EspaceConges />);

    // Un lien de l'ancienne forme (`vue=departement:<id>`) reste lu.
    expect(
      await screen.findByRole('button', { name: 'Départements : Finance' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Toute l’entreprise' })).toBeChecked();
    expect(await screen.findByRole('heading', { name: 'Finance' })).toBeInTheDocument();
    await waitFor(() =>
      expect(appelsA('/conges/calendrier')).toContain(
        '/conges/calendrier?mois=2026-06&departementId=dep-fin',
      ),
    );
  });

  it('change de mois par l’URL', async () => {
    const utilisateur = userEvent.setup();
    render(<EspaceConges />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Mois suivant' }));
    expect(navigation.replace).toHaveBeenCalledWith('/conges?mois=2026-07', { scroll: false });
  });

  it('affiche la confirmation portée par l’URL — CA-5', async () => {
    navigation.parametres = new URLSearchParams('mois=2026-06&envoyee=d-1');
    render(<EspaceConges />);

    expect(await screen.findByRole('status')).toHaveTextContent(/votre demande a été envoyée/i);
  });

  it('le dit quand il n’y a rien à montrer', async () => {
    router({ '/conges/demandes': [], '/moi/soldes': SOLDES });
    render(<EspaceConges />);

    expect(await screen.findByText('Aucune demande pour l’instant.')).toBeInTheDocument();
  });

  it('distingue mon calendrier : titre à moi, jours peints, statut dit par une icône', async () => {
    render(<EspaceConges />);

    expect(await screen.findByRole('heading', { name: 'Mon calendrier' })).toBeInTheDocument();
    const [pastille] = await screen.findAllByRole('button', { name: /Congé payé — En attente/ });
    expect(pastille?.closest('td')).toHaveClass('bg-pending-surface/70');
    expect(pastille?.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Congé payé — Validée/ }).closest('td')).toHaveClass(
      'bg-success-surface/70',
    );
  });

  it('ne peint pas les jours du calendrier d’équipe', async () => {
    droits.valeur = MANAGER;
    navigation.parametres = new URLSearchParams('mois=2026-06&vue=perimetre');
    router({ '/conges/calendrier': CALENDRIER, '/conges/demandes': [], '/moi/soldes': SOLDES });
    render(<EspaceConges />);

    const [pastille] = await screen.findAllByRole('button', { name: /^Amina Benali/ });
    expect(pastille?.closest('td')?.className).not.toMatch(/pending-surface/);
    expect(screen.getByRole('heading', { name: 'Mon équipe' })).toBeInTheDocument();
  });

  it('passe le filet d’accessibilité', async () => {
    droits.valeur = MANAGER;
    const { container } = render(<EspaceConges />);
    await screen.findAllByRole('button', { name: /Congé payé — En attente/ });

    attendreAucuneViolation(container, 'Congés');
  });

  describe('administrateur sans dossier', () => {
    const PRESENCES = {
      mois: '2026-06',
      debut: '2026-06-01',
      fin: '2026-06-30',
      effectif: 8,
      absences: [{ employeId: 'e-9', nom: 'Amina Benali', debut: '2026-06-03', fin: '2026-06-04' }],
      jours: [],
    };

    beforeEach(() => {
      droits.valeur = ADMIN;
      apiFetch.mockImplementation((chemin: string) => {
        if (chemin.startsWith('/conges/demandes') || chemin.startsWith('/moi/')) {
          return Promise.reject(new ApiError('NOT_FOUND', 'aucun dossier', 404));
        }
        if (chemin.startsWith('/conges/calendrier/presences')) return Promise.resolve(PRESENCES);
        if (chemin.startsWith('/departements')) {
          return Promise.resolve([
            {
              id: 'dep-fin',
              code: 'FIN',
              nom: 'Finance',
              parentId: null,
              responsableEmployeId: null,
              statut: 'ACTIF',
            },
            {
              id: 'dep-tech',
              code: 'TECH',
              nom: 'Technique',
              parentId: null,
              responsableEmployeId: null,
              statut: 'ACTIF',
            },
          ]);
        }
        return Promise.resolve([]);
      });
    });

    it('ouvre sur l’entreprise, sans « Mon calendrier » ni carte personnelle', async () => {
      render(<EspaceConges />);

      await screen.findByRole('button', { name: 'Départements : Tous les départements' });
      expect(
        await screen.findByRole('heading', { name: 'Toute l’entreprise' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: 'Mon calendrier' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Mes demandes' })).not.toBeInTheDocument();
      expect(screen.queryByText('En attente de ma validation')).not.toBeInTheDocument();
    });

    it('lit les présences, jamais le calendrier des demandes', async () => {
      render(<EspaceConges />);

      await screen.findAllByRole('button', { name: /^Amina Benali — absent\(e\)/ });
      expect(appelsA('/conges/calendrier/presences')).toContain(
        '/conges/calendrier/presences?mois=2026-06',
      );
      expect(appelsA('/conges/calendrier?')).toEqual([]);
      expect(appelsA('/conges/demandes/a-valider')).toEqual([]);
    });

    it('resserre le calendrier au département choisi', async () => {
      const utilisateur = userEvent.setup();
      render(<EspaceConges />);

      await utilisateur.click(
        await screen.findByRole('button', { name: 'Départements : Tous les départements' }),
      );
      await utilisateur.click(screen.getByRole('checkbox', { name: 'Finance' }));

      expect(navigation.replace).toHaveBeenCalledWith(
        expect.stringContaining('departements=dep-fin'),
        { scroll: false },
      );
    });

    it('lit les présences du département porté par l’URL', async () => {
      navigation.parametres = new URLSearchParams('mois=2026-06&vue=departement:dep-fin');
      render(<EspaceConges />);

      await waitFor(() =>
        expect(appelsA('/conges/calendrier/presences')).toContain(
          '/conges/calendrier/presences?mois=2026-06&departementId=dep-fin',
        ),
      );
    });

    it('réunit plusieurs départements en un calendrier, en une requête', async () => {
      navigation.parametres = new URLSearchParams('mois=2026-06&departements=dep-fin,dep-tech');
      render(<EspaceConges />);

      expect(
        await screen.findByRole('button', { name: 'Départements : 2 départements' }),
      ).toBeInTheDocument();
      expect(
        await screen.findByRole('heading', { name: 'Finance, Technique' }),
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(appelsA('/conges/calendrier/presences')).toContain(
          '/conges/calendrier/presences?mois=2026-06&departementId=dep-fin&departementId=dep-tech',
        ),
      );
    });

    it('ajoute et retire un département sans perdre les autres', async () => {
      navigation.parametres = new URLSearchParams('mois=2026-06&departements=dep-fin,dep-tech');
      const utilisateur = userEvent.setup();
      render(<EspaceConges />);

      await utilisateur.click(await screen.findByRole('button', { name: 'Retirer Finance' }));
      expect(navigation.replace).toHaveBeenLastCalledWith(
        expect.stringContaining('departements=dep-tech'),
        { scroll: false },
      );

      await utilisateur.click(screen.getByRole('button', { name: /^Départements/ }));
      await utilisateur.click(screen.getByRole('button', { name: 'Effacer la sélection' }));
      expect(navigation.replace).toHaveBeenLastCalledWith(
        expect.not.stringContaining('departements='),
        { scroll: false },
      );
    });

    it('détaille une absence sans type ni lien vers la demande — RG-CON-05', async () => {
      const utilisateur = userEvent.setup();
      render(<EspaceConges />);

      const [pastille] = await screen.findAllByRole('button', {
        name: /^Amina Benali — absent\(e\)/,
      });
      await utilisateur.click(pastille as HTMLElement);
      const dialogue = await screen.findByRole('dialog');

      expect(within(dialogue).queryByRole('link')).toBeNull();
      expect(within(dialogue).queryByText(/Congé payé/)).toBeNull();
      expect(
        within(dialogue).getByText(/restent réservés aux personnes qui valident/),
      ).toBeInTheDocument();
    });
  });
});

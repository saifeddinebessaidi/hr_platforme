import { PERMISSIONS, type CalendrierEquipe, type DemandeEnAttente } from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { ApiError } from '@/lib/api';
import { TableauDeBordConges } from './tableau-de-bord';
import { render, screen, waitFor, within } from '@/test/render';

/**
 * Écran `LEA-DSH-001` — tableau de bord des congés (HRP-065).
 *
 * Quatre choses s'y vérifient : la file **nomme** et **date** (`CA-1`), le
 * calendrier montre le **type** (`CA-2`), le jour tendu et le jour férié
 * portent un **mot** et non une teinte (`CA-4`, `CA-7`), et un périmètre
 * hors du sien se **dit** plutôt que de s'afficher vide (`CA-5`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { permissions, push } = vi.hoisted(() => ({ permissions: vi.fn(), push: vi.fn() }));

/**
 * L'écran lit et écrit l'URL : mois, département et site y vivent (`HRP-065`).
 * Le routeur de Next n'étant pas monté en test, on le remplace — et `push`
 * sert à vérifier que l'état part bien dans le lien.
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/conges/equipe',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/layout/contexte-utilisateur', () => ({
  usePermissions: permissions,
}));

const FILE: DemandeEnAttente[] = [
  {
    id: 'd-1',
    employeId: 'e-1',
    nom: 'Leïla Jaziri',
    typeCode: 'CP',
    typeLibelle: 'Congé payé',
    typeCouleur: '#2e7d32',
    debut: '2027-06-20',
    fin: '2027-06-21',
    demiJournees: 4,
    dureeMinutes: null,
    soumiseLe: '2027-06-01T08:00:00.000Z',
    joursDAttente: 6,
    retard: 'ESCALADE',
  },
  {
    id: 'd-2',
    employeId: 'e-2',
    nom: 'Sami Trabelsi',
    typeCode: 'MAL',
    typeLibelle: 'Congé maladie',
    typeCouleur: '#c62828',
    debut: '2027-06-07',
    fin: '2027-06-07',
    demiJournees: 2,
    dureeMinutes: null,
    soumiseLe: '2027-06-07T08:00:00.000Z',
    joursDAttente: 0,
    retard: 'AUCUN',
  },
];

const CALENDRIER: CalendrierEquipe = {
  mois: '2027-06',
  debut: '2027-06-01',
  fin: '2027-06-03',
  effectif: 4,
  absences: [
    {
      demandeId: 'd-3',
      employeId: 'e-1',
      nom: 'Leïla Jaziri',
      typeCode: 'CP',
      typeLibelle: 'Congé payé',
      typeCouleur: '#2e7d32',
      debut: '2027-06-01',
      fin: '2027-06-02',
      statut: 'VALIDEE',
    },
  ],
  jours: [
    { date: '2027-06-01', absents: ['e-1'], ferie: null, tendu: false },
    { date: '2027-06-02', absents: ['e-1', 'e-2'], ferie: null, tendu: true },
    { date: '2027-06-03', absents: [], ferie: 'Fête de la République', tendu: false },
  ],
};

/** Répond selon le chemin : l'écran fait deux requêtes, pas une. */
function repondre(calendrier: CalendrierEquipe | ApiError = CALENDRIER): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin.startsWith('/conges/demandes/a-valider')) return Promise.resolve(FILE);
    if (chemin.startsWith('/conges/calendrier')) {
      return calendrier instanceof ApiError
        ? Promise.reject(calendrier)
        : Promise.resolve(calendrier);
    }
    return Promise.resolve([]);
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  push.mockReset();
  // Un manager : il valide, il ne lit pas le référentiel de structure.
  permissions.mockReturnValue(new Set([PERMISSIONS.CONGES_DEMANDE_VALIDER]));
});

describe('TableauDeBordConges — CA-1 : la file', () => {
  it('nomme le demandeur et dit depuis quand il attend', async () => {
    repondre();

    render(<TableauDeBordConges />);

    expect(await screen.findByText('Leïla Jaziri')).toBeInTheDocument();
    // Le retard porte un mot : une pastille rouge seule ne se lit pas.
    expect(screen.getByText('En retard')).toBeInTheDocument();
    expect(screen.getByText('6 jour(s)')).toBeInTheDocument();
  });

  it('garde l’ordre rendu par le serveur, sans le retrier', async () => {
    repondre();

    render(<TableauDeBordConges />);
    await screen.findByText('Leïla Jaziri');

    const lignes = screen.getAllByRole('row').slice(1, 3);
    // Deux tris — l'un en base, l'autre à l'affichage — finissent par ne
    // plus dire la même chose.
    expect(within(lignes[0]!).getByText('Leïla Jaziri')).toBeInTheDocument();
    expect(within(lignes[1]!).getByText('Sami Trabelsi')).toBeInTheDocument();
  });
});

describe('TableauDeBordConges — CA-2, CA-4, CA-7 : le calendrier', () => {
  it('montre le type de chaque absence — EXI-CON-05', async () => {
    repondre();

    render(<TableauDeBordConges />);

    // Deux vues coexistent, le CSS choisit (`CA-6`) : le type est donc écrit
    // deux fois dans le document, et c'est voulu.
    expect((await screen.findAllByText('Leïla Jaziri — Congé payé')).length).toBeGreaterThan(0);
  });

  it('signale le jour tendu par un mot, pas par une teinte — CA-4', async () => {
    repondre();

    render(<TableauDeBordConges />);

    expect((await screen.findAllByText('Tendu')).length).toBeGreaterThan(0);
    expect(screen.getByText('Jours sous tension')).toBeInTheDocument();
  });

  it('nomme le jour férié et le distingue de l’absence — CA-7', async () => {
    repondre();

    render(<TableauDeBordConges />);

    expect((await screen.findAllByText('Fête de la République')).length).toBeGreaterThan(0);
  });
});

describe('TableauDeBordConges — CA-5 : le périmètre', () => {
  it('dit qu’un périmètre n’est pas le sien plutôt que d’afficher un calendrier vide', async () => {
    repondre(new ApiError('NOT_FOUND', 'introuvable', 404));

    render(<TableauDeBordConges />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ce périmètre ne fait pas partie du vôtre.',
      );
    });
  });

  it('n’offre pas de filtre de structure à qui ne la lit pas', async () => {
    repondre();

    render(<TableauDeBordConges />);
    await screen.findByText('Leïla Jaziri');

    // Un manager n'a qu'une équipe : lui proposer un choix sans effet, et
    // charger pour cela un référentiel qu'il n'a pas le droit de lire,
    // laisserait un 403 dans le journal du serveur.
    expect(screen.queryByText('Département')).not.toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalledWith('/departements', expect.anything());
  });
});

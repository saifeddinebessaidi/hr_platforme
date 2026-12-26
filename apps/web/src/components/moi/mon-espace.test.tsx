import type { MonEspace } from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { MonEspaceEcran } from './mon-espace';
import { render, screen } from '@/test/render';

/**
 * Mon espace — `EMP-ESP-001` (HRP-069, `CA-ESP-01`).
 *
 * Quatre choses s'y vérifient : les quatre zones sont là (`CA-1`), une carte
 * en échec **ne casse pas l'écran**, le vide se dit autrement que l'échec, et
 * un dossier en pré-intégration lit **pourquoi** l'action lui est fermée
 * (`CA-4`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const ESPACE: MonEspace = {
  informations: {
    employeId: 'e-1',
    matricule: 'A-001',
    prenom: 'Leïla',
    nom: 'Jaziri',
    poste: 'Ingénieure',
    emailPro: 'leila@a.tn',
    departement: 'Produit',
    site: 'Tunis',
    dateEmbauche: '2020-01-01',
    statut: 'ACTIVE',
  },
  equipe: {
    etat: 'ok',
    valeur: {
      manager: { employeId: 'e-0', nom: 'Sami Trabelsi', poste: 'Directeur', estManager: true },
      collegues: [{ employeId: 'e-2', nom: 'Nour Ben Ali', poste: 'Designer', estManager: false }],
      departement: 'Produit',
    },
  },
  calendrier: {
    etat: 'ok',
    valeur: {
      mois: '2027-06',
      debut: '2027-06-01',
      fin: '2027-06-30',
      absences: [
        {
          demandeId: 'd-1',
          typeLibelle: 'Congé payé',
          typeCouleur: '#2e7d32',
          debut: '2027-06-07',
          fin: '2027-06-08',
          statut: 'VALIDEE',
        },
      ],
      joursFeries: [{ date: '2027-06-15', libelle: 'Fête de la République' }],
    },
  },
  soldes: {
    etat: 'ok',
    valeur: [
      {
        typeCongeId: 't-cp',
        typeCongeCode: 'CP',
        typeCongeLibelle: 'Congé payé',
        acquisDemiJournees: 40,
        prisDemiJournees: 0,
        enAttenteDemiJournees: 0,
        disponibleDemiJournees: 40,
        arreteAu: '2027-06-30',
        fige: false,
      },
    ],
  },
  demandes: {
    etat: 'ok',
    valeur: [
      {
        id: 'd-1',
        employeId: 'e-1',
        typeCongeId: 't-cp',
        typeCode: 'CP',
        typeNature: 'CONGE' as const,
        titre: null,
        heureDebutMinutes: null,
        dureeMinutes: null,
        typeLibelle: 'Congé payé',
        typeCouleur: '#2e7d32',
        debut: '2027-06-07',
        fin: '2027-06-08',
        debutDemiJournee: 'MATIN',
        finDemiJournee: 'APRES_MIDI',
        demiJournees: 4,
        statut: 'EN_ATTENTE',
        motif: null,
        justificatifId: null,
        valideurId: 'u-0',
        valideurSource: 'MANAGER',
        soumiseLe: '2027-05-20T08:00:00.000Z',
        decideLe: null,
        motifDerogation: null,
        workflowId: null,
        etapeCircuit: null,
      },
    ],
  },
  documents: {
    etat: 'ok',
    valeur: [{ id: 'f-1', titre: 'Contrat', categorie: 'CONTRAT', joursAvantExpiration: null }],
  },
  developpement: {
    etat: 'ok',
    valeur: [
      {
        id: 'a-1',
        libelle: 'Suivre la formation « conception d’API »',
        responsable: { id: 'e-1', nom: 'Amel Ben Salah' },
        echeance: '2020-01-31',
        statut: 'A_FAIRE',
        enRetard: true,
        creeeLe: '2028-02-03T09:00:00.000Z',
        evaluationId: 'ev-1',
        campagne: 'Entretiens 2027',
      },
    ],
  },
  actions: { congePossible: true, raison: null },
};

const espace = (modifications: Partial<MonEspace> = {}): MonEspace => ({
  ...ESPACE,
  ...modifications,
});

beforeEach(() => {
  apiFetch.mockReset();
});

describe('MonEspaceEcran — CA-1 : les quatre zones', () => {
  it('montre informations, équipe, calendrier et soldes en un seul appel', async () => {
    apiFetch.mockResolvedValue(espace());

    render(<MonEspaceEcran />);

    expect(await screen.findByText('Bonjour Leïla')).toBeInTheDocument();
    expect(screen.getByText('A-001')).toBeInTheDocument();
    expect(screen.getByText('Directeur · Manager')).toBeInTheDocument();
    expect(screen.getByText('20 j')).toBeInTheDocument();
    expect(screen.getByText(/Congé payé.*07\/06\/2027.*08\/06\/2027/)).toBeInTheDocument();

    // Un seul appel : l'écran ne se construit pas par morceaux.
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/moi/espace', expect.anything());
  });

  it('affiche le statut et la date de dépôt des demandes — CA-3', async () => {
    apiFetch.mockResolvedValue(espace());

    render(<MonEspaceEcran />);

    expect(await screen.findByText(/20\/05\/2027/)).toBeInTheDocument();
    expect(screen.getByText('En attente')).toBeInTheDocument();
  });
});

describe('MonEspaceEcran — CA-2 : sans manager', () => {
  it('montre le département plutôt qu’une carte vide et muette', async () => {
    apiFetch.mockResolvedValue(
      espace({
        equipe: { etat: 'ok', valeur: { manager: null, collegues: [], departement: 'Produit' } },
      }),
    );

    render(<MonEspaceEcran />);

    expect(
      await screen.findByText(/Vous n’avez pas de manager désigné.*Produit/),
    ).toBeInTheDocument();
  });
});

describe('MonEspaceEcran — une carte en échec ne casse pas l’écran', () => {
  it('signale la carte fautive et garde les autres', async () => {
    apiFetch.mockResolvedValue(espace({ soldes: { etat: 'erreur' } }));

    render(<MonEspaceEcran />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cette information n’a pas pu être chargée.',
    );
    // Le reste de l'écran est intact : une panne du solde n'efface pas
    // l'équipe.
    expect(screen.getByText(/Sami Trabelsi/)).toBeInTheDocument();
    expect(screen.getByText('A-001')).toBeInTheDocument();
  });

  it('dit le vide autrement que l’échec', async () => {
    // « Rien à montrer » est une information, pas une panne : les confondre
    // ferait appeler les RH pour rien.
    apiFetch.mockResolvedValue(espace({ demandes: { etat: 'ok', valeur: [] } }));

    render(<MonEspaceEcran />);

    expect(await screen.findByText('Aucune demande en cours.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('MonEspaceEcran — CA-4 : pré-intégration', () => {
  it('explique pourquoi la demande de congé est fermée', async () => {
    apiFetch.mockResolvedValue(
      espace({
        informations: { ...ESPACE.informations, statut: 'PRE_ONBOARDING' },
        actions: { congePossible: false, raison: 'PRE_INTEGRATION' },
      }),
    );

    render(<MonEspaceEcran />);

    // Une explication, pas un bouton grisé muet.
    expect(await screen.findByText(/à partir de votre premier jour/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Demander un congé' })).not.toBeInTheDocument();
    // L'écran reste accessible : `CA-4` demande l'accès, pas le refus.
    expect(screen.getByText('A-001')).toBeInTheDocument();
  });
});

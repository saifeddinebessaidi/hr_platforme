import { REFUS_DECISION, type DemandeDetail } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { DetailDemande } from './detail-demande';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `LEA-REQ-002` — détail et validation (HRP-062).
 *
 * Trois choses s'y vérifient : le **contexte** est affiché et pas seulement
 * la demande (`CA-1`), le refus **ne part pas sans motif** (`CA-2`), et un
 * conflit nomme **qui** a tranché plutôt que de dire « conflit » (`CA-4`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const DETAIL: DemandeDetail = {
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
  valideurId: 'u-manager',
  valideurSource: 'MANAGER',
  soumiseLe: '2027-05-20T08:00:00.000Z',
  decideLe: null,
  motifDerogation: null,
  workflowId: null,
  etapeCircuit: null,
  demandeur: {
    employeId: 'e-1',
    nom: 'Leïla Jaziri',
    poste: 'Ingénieure',
    departement: 'Produit',
    site: 'Tunis',
  },
  decompte: { demiJournees: 4, jours: [], parExercice: [] },
  soldeLisible: true,
  soldeDemiJournees: 16,
  soldeApresDemiJournees: 12,
  decompteDuSolde: true,
  absencesEquipe: [
    { employeId: 'e-9', nom: 'Sami Trabelsi', debut: '2027-06-07', fin: '2027-06-08' },
  ],
  historique: [],
  decision: null,
  peutDecider: true,
  agissantPour: null,
  // Par défaut, un valideur qui regarde la demande d'un autre : il peut la
  // retirer, et doit dire pourquoi.
  annulation: {
    autorise: true,
    refus: null,
    motifObligatoire: true,
    prorata: false,
    restitutionDemiJournees: 4,
  },
};

const detail = (modifications: Partial<DemandeDetail> = {}): DemandeDetail => ({
  ...DETAIL,
  ...modifications,
});

beforeEach(() => {
  apiFetch.mockReset();
});

describe('DetailDemande — CA-1 : le contexte', () => {
  it('montre le demandeur, le décompte, le solde et les absences de l’équipe', async () => {
    apiFetch.mockResolvedValue(detail());

    render(<DetailDemande id="d-1" />);

    expect(await screen.findByText(/Leïla Jaziri/)).toBeInTheDocument();
    expect(screen.getByText(/Ingénieure/)).toBeInTheDocument();
    // Le solde avant et après : c'est ce qui permet de décider.
    expect(screen.getByText('8 jour(s)')).toBeInTheDocument();
    expect(screen.getByText('6 jour(s)')).toBeInTheDocument();
    expect(screen.getByText(/Sami Trabelsi/)).toBeInTheDocument();
  });

  it('dit que le solde est fermé plutôt que d’afficher zéro', async () => {
    apiFetch.mockResolvedValue(
      detail({ soldeLisible: false, soldeDemiJournees: null, soldeApresDemiJournees: null }),
    );

    render(<DetailDemande id="d-1" />);

    // Un zéro se lirait « cette personne n'a plus rien », ce qui est une
    // information, et fausse.
    expect(await screen.findByText(/pas accès au solde/)).toBeInTheDocument();
    expect(screen.queryByText('0 jour(s)')).not.toBeInTheDocument();
  });

  it('n’offre aucun bouton de décision à qui ne décide pas', async () => {
    apiFetch.mockResolvedValue(detail({ peutDecider: false }));

    render(<DetailDemande id="d-1" />);

    await screen.findByText(/Leïla Jaziri/);
    expect(screen.queryByRole('button', { name: 'Valider' })).not.toBeInTheDocument();
  });
});

describe('DetailDemande — CA-2 : le refus', () => {
  it('garde la confirmation fermée tant que le motif est trop court', async () => {
    apiFetch.mockResolvedValue(detail());
    const utilisateur = userEvent.setup();

    render(<DetailDemande id="d-1" />);
    await utilisateur.click(await screen.findByRole('button', { name: 'Refuser' }));

    const confirmer = screen.getByRole('button', { name: 'Confirmer le refus' });
    expect(confirmer).toBeDisabled();

    await utilisateur.type(screen.getByLabelText(/Motif/), 'non');
    expect(confirmer).toBeDisabled();

    await utilisateur.type(screen.getByLabelText(/Motif/), ' possible cette semaine');
    expect(confirmer).toBeEnabled();
  });

  it('envoie le motif au serveur', async () => {
    apiFetch.mockResolvedValue(detail());
    const utilisateur = userEvent.setup();

    render(<DetailDemande id="d-1" />);
    await utilisateur.click(await screen.findByRole('button', { name: 'Refuser' }));
    await utilisateur.type(screen.getByLabelText(/Motif/), 'Effectif insuffisant');
    await utilisateur.click(screen.getByRole('button', { name: 'Confirmer le refus' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/conges/demandes/d-1/refuser', {
        method: 'POST',
        body: { motif: 'Effectif insuffisant' },
      });
    });
  });

  it('valide sans motif — on n’explique pas un accord', async () => {
    apiFetch.mockResolvedValue(detail());
    const utilisateur = userEvent.setup();

    render(<DetailDemande id="d-1" />);
    await utilisateur.click(await screen.findByRole('button', { name: 'Valider' }));
    await utilisateur.click(screen.getByRole('button', { name: 'Confirmer la validation' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/conges/demandes/d-1/valider', {
        method: 'POST',
        body: { motif: null },
      });
    });
  });
});

describe('DetailDemande — CA-4 : la demande déjà traitée', () => {
  it('nomme qui a tranché et quand, plutôt que de dire « conflit »', async () => {
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');
    apiFetch.mockImplementation((chemin: string) => {
      if (chemin.endsWith('/valider')) {
        return Promise.reject(
          new ApiError('CONFLICT', 'already decided', 409, [
            {
              field: 'statut',
              rule: 'decision-deja-traitee',
              params: { statut: 'VALIDEE', par: 'Sami Trabelsi', le: '2027-05-21T09:00:00.000Z' },
            },
          ]),
        );
      }
      return Promise.resolve(detail());
    });
    const utilisateur = userEvent.setup();

    render(<DetailDemande id="d-1" />);
    await utilisateur.click(await screen.findByRole('button', { name: 'Valider' }));
    await utilisateur.click(screen.getByRole('button', { name: 'Confirmer la validation' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cette demande a déjà été traitée par Sami Trabelsi le 21/05/2027.',
    );
  });

  it('affiche la décision prise et le motif, une fois la demande tranchée', async () => {
    apiFetch.mockResolvedValue(
      detail({
        statut: 'REFUSEE',
        peutDecider: false,
        decideLe: '2027-05-21T09:00:00.000Z',
        decision: {
          statut: 'REFUSEE',
          le: '2027-05-21T09:00:00.000Z',
          parNom: 'Sami Trabelsi',
          motif: 'Effectif insuffisant sur la période',
        },
      }),
    );

    render(<DetailDemande id="d-1" />);

    await screen.findByText(/Leïla Jaziri/);
    expect(screen.getByRole('status')).toHaveTextContent(/Sami Trabelsi/);
    expect(screen.getByRole('status')).toHaveTextContent(/Effectif insuffisant/);
  });
});

describe('DetailDemande — CA-6 : la pièce justificative', () => {
  it('passe par un lien signé, émis à la demande', async () => {
    const ouvrir = vi.fn();
    vi.stubGlobal('open', ouvrir);
    apiFetch.mockImplementation((chemin: string) =>
      chemin.endsWith('/lien')
        ? Promise.resolve({
            url: '/fichiers/telecharger?jeton=x',
            expireLe: '2027-05-21T09:05:00Z',
          })
        : Promise.resolve(detail({ justificatifId: 'f-1' })),
    );
    const utilisateur = userEvent.setup();

    render(<DetailDemande id="d-1" />);
    await utilisateur.click(
      await screen.findByRole('button', { name: 'Ouvrir la pièce justificative' }),
    );

    // L'émission **est** la consultation : c'est elle que le serveur consigne.
    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/fichiers/f-1/lien', { method: 'POST' });
    });
    expect(ouvrir).toHaveBeenCalledWith('/fichiers/telecharger?jeton=x', '_blank', 'noopener');
    vi.unstubAllGlobals();
  });
});

/**
 * L'annulation (HRP-064).
 *
 * Ce qui se vérifie ici est ce que l'écran **ne doit pas réinventer** : le
 * régime vient du serveur, et l'écran s'y conforme — motif exigé ou non,
 * jours rendus, porte fermée.
 */
describe('DetailDemande — HRP-064 : l’annulation', () => {
  const annulation = (
    modifications: Partial<DemandeDetail['annulation']>,
  ): Partial<DemandeDetail> => ({
    annulation: { ...DETAIL.annulation, ...modifications },
  });

  it('laisse l’employé retirer sa demande sans motif — CA-1', async () => {
    apiFetch.mockResolvedValue(
      detail({
        peutDecider: false,
        ...annulation({ motifObligatoire: false, restitutionDemiJournees: 4 }),
      }),
    );

    render(<DetailDemande id="d-1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retirer ma demande' }));

    // Aucun champ de motif : il n'y a personne à qui s'expliquer.
    expect(screen.queryByLabelText(/Motif/)).not.toBeInTheDocument();
    expect(screen.getByText('2 jour(s) seront rendus à votre solde.')).toBeInTheDocument();

    apiFetch.mockResolvedValue(detail({ statut: 'ANNULEE' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirmer le retrait' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/conges/demandes/d-1/annuler', {
        method: 'POST',
        body: { motif: null },
      });
    });
  });

  it('annonce le prorata avant de confirmer — CA-6', async () => {
    apiFetch.mockResolvedValue(
      detail({
        statut: 'VALIDEE',
        peutDecider: false,
        ...annulation({ prorata: true, restitutionDemiJournees: 3 }),
      }),
    );

    render(<DetailDemande id="d-1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Annuler cette absence' }));

    expect(
      screen.getByText(
        'L’absence a commencé : seuls les 1,5 jour(s) à venir seront rendus au solde.',
      ),
    ).toBeInTheDocument();
    // Le motif reste exigé : on défait l'absence de quelqu'un d'autre.
    expect(screen.getByLabelText(/Motif/)).toBeInTheDocument();
  });

  it('dit à l’employé que l’absence commencée relève des RH — CA-3', async () => {
    apiFetch.mockResolvedValue(
      detail({
        statut: 'VALIDEE',
        peutDecider: false,
        ...annulation({
          autorise: false,
          refus: REFUS_DECISION.ANNULATION_RESERVEE_RH,
          prorata: true,
        }),
      }),
    );

    render(<DetailDemande id="d-1" />);

    // Une explication, pas un bouton absent : un geste qui disparaît sans un
    // mot se lit comme une panne.
    expect(await screen.findByText(/seules les RH peuvent encore l’annuler/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annuler cette absence' })).not.toBeInTheDocument();
  });

  it('n’offre rien à qui n’a pas le droit d’annuler', async () => {
    apiFetch.mockResolvedValue(
      detail({ peutDecider: false, ...annulation({ autorise: false, refus: null }) }),
    );

    render(<DetailDemande id="d-1" />);
    await screen.findByText(/Leïla Jaziri/);

    expect(screen.queryByRole('button', { name: 'Retirer ma demande' })).not.toBeInTheDocument();
    expect(screen.queryByText(/seules les RH/)).not.toBeInTheDocument();
  });
});

import { REFUS_CONTROLE, type ApercuDemande, type TypeCongeFiche } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { NouvelleDemande, enJours } from './nouvelle-demande';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `LEA-REQ-001` — nouvelle demande de congé (HRP-060).
 *
 * Ce qui se vérifie ici tient en quatre points, et aucun n'est une question
 * de mise en page :
 *
 *  • l'aperçu vient du **serveur** et se met à jour sans rechargement
 *    (`CA-1`), et l'écran ne recalcule rien ;
 *  • un solde insuffisant **ferme l'envoi** et dit pourquoi (`CA-3`) ;
 *  • une fin antérieure au début est signalée **à la frappe** (`CA-4`),
 *    avant même que le serveur soit sollicité ;
 *  • les absences de l'équipe paraissent « Absent(e) », sans type ni motif
 *    (`CA-6`, `RG-CON-05`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const CP: TypeCongeFiche = {
  id: 't-cp',
  code: 'CP',
  libelle: 'Congé payé',
  couleur: '#2e7d32',
  decompteLeSolde: true,
  justificatifRequis: false,
  visibleDesCollegues: true,
  reportable: false,
  plafondReportDemiJournees: null,
  modeDecompte: 'OUVRE',
  preavisJours: 0,
  derogationPreavisAutorisee: false,
  regularisationAutorisee: false,
  statut: 'ACTIVE',
};

const MALADIE: TypeCongeFiche = {
  ...CP,
  id: 't-mal',
  code: 'MALADIE',
  libelle: 'Maladie',
  justificatifRequis: true,
};

const ARCHIVE: TypeCongeFiche = {
  ...CP,
  id: 't-vieux',
  code: 'VIEUX',
  libelle: 'Ancien congé',
  statut: 'ARCHIVED',
};

function apercu(partiel: Partial<ApercuDemande> = {}): ApercuDemande {
  return {
    decompte: {
      demiJournees: 10,
      parExercice: [{ annee: 2026, demiJournees: 10 }],
      jours: [
        { date: '2026-06-01', demiJournees: 2, motif: 'TRAVAILLE' },
        { date: '2026-06-02', demiJournees: 2, motif: 'TRAVAILLE' },
        { date: '2026-06-03', demiJournees: 2, motif: 'TRAVAILLE' },
        { date: '2026-06-04', demiJournees: 2, motif: 'TRAVAILLE' },
        { date: '2026-06-05', demiJournees: 2, motif: 'TRAVAILLE' },
      ],
    },
    soldeAvantDemiJournees: 40,
    soldeApresDemiJournees: 30,
    decompteDuSolde: true,
    suffisant: true,
    justificatifRequis: false,
    absencesEquipe: [],
    refus: [],
    ...partiel,
  };
}

/** Les appels d'aperçu, dans l'ordre. */
const apercus = (): unknown[] =>
  apiFetch.mock.calls
    .filter(([chemin]) => chemin === '/conges/demandes/simuler')
    .map(([, options]) => (options as { body: unknown }).body);

function repondre(resultat: ApercuDemande | Error): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/conges/types') return Promise.resolve([CP, MALADIE, ARCHIVE]);
    if (chemin === '/conges/demandes/simuler') {
      return resultat instanceof Error ? Promise.reject(resultat) : Promise.resolve(resultat);
    }
    if (chemin === '/conges/demandes') return Promise.resolve({ id: 'd-1' });
    return Promise.resolve([]);
  });
}

/** Remplit le type et les deux dates : le minimum pour déclencher l'aperçu. */
async function remplir(fin = '2026-06-05'): Promise<void> {
  await waitFor(() => expect(screen.getByLabelText(/Type de congé/)).toBeInTheDocument());
  await userEvent.selectOptions(screen.getByLabelText(/Type de congé/), 't-cp');
  await userEvent.type(screen.getByLabelText(/Date de début/), '2026-06-01');
  await userEvent.type(screen.getByLabelText(/Date de fin/), fin);
}

describe('LEA-REQ-001 — nouvelle demande', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    push.mockReset();
    vi.useRealTimers();
  });

  it('demande l’aperçu au serveur et l’affiche sans rechargement — CA-1', async () => {
    repondre(apercu());
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() => expect(screen.getByText('Jours décomptés')).toBeInTheDocument());

    // Le point du test : le décompte vient du serveur. L'écran ne sait pas
    // combien vaut une semaine, et il n'a pas à le savoir.
    expect(apercus()).toContainEqual({
      typeCongeId: 't-cp',
      debut: '2026-06-01',
      fin: '2026-06-05',
      debutDemiJournee: 'MATIN',
      finDemiJournee: 'APRES_MIDI',
    });
    expect(screen.getByText('5')).toBeInTheDocument();
  });

  it('ferme l’envoi et dit pourquoi quand le solde ne suffit pas — CA-3', async () => {
    repondre(apercu({ soldeAvantDemiJournees: 6, soldeApresDemiJournees: -4, suffisant: false }));
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/ne couvre pas cette demande/),
    );
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
  });

  it('signale une fin antérieure au début sans appeler le serveur — CA-4', async () => {
    repondre(apercu());
    render(<NouvelleDemande />);
    await remplir('2026-05-28');

    await waitFor(() =>
      expect(screen.getByText(/ne peut pas précéder la date de début/)).toBeInTheDocument(),
    );
    // Une saisie incohérente ne vaut pas la peine d'un aller-retour, et la
    // réponse serait un 422 qu'il faudrait traduire en la même phrase.
    expect(apercus()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
  });

  it('montre les collègues absents sans type ni motif — CA-6', async () => {
    repondre(
      apercu({
        absencesEquipe: [
          { employeId: 'e-8', nom: 'Yassine Khelifi', debut: '2026-06-03', fin: '2026-06-04' },
        ],
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByText(/Yassine Khelifi — Absent\(e\)/)).toBeInTheDocument(),
    );
  });

  it('ferme l’envoi quand le type exige une pièce justificative — CA-2', async () => {
    repondre(apercu({ justificatifRequis: true }));
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByText(/exige une pièce justificative/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
  });

  it('n’envoie pas tant que l’aperçu n’a pas répondu — CA-3', async () => {
    repondre(apercu());
    render(<NouvelleDemande />);

    await waitFor(() => expect(screen.getByLabelText(/Type de congé/)).toBeInTheDocument());
    // Un bouton actif avant l'aperçu permettrait d'envoyer sans avoir rien vu.
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
  });

  it('envoie puis ramène à la liste avec la confirmation — CA-5', async () => {
    repondre(apercu());
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeEnabled(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer la demande' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/conges?envoyee=d-1'));

    const envoi = apiFetch.mock.calls.find(
      ([chemin, options]) =>
        chemin === '/conges/demandes' && (options as { method?: string })?.method === 'POST',
    );
    // `RG-SEC-02` — aucun identifiant d'employé ne part du navigateur.
    expect(envoi?.[1].body).not.toHaveProperty('employeId');
  });

  it('affiche le refus de préavis que le serveur opposerait — HRP-061, CA-3', async () => {
    repondre(
      apercu({
        refus: [
          {
            code: REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
            champ: 'debut',
            params: { preavisJours: 15, premierJourPossible: '2026-06-16', derogationPossible: 0 },
          },
        ],
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByText(/15 jours de préavis.*2026-06-16/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
    // Pas de champ de dérogation : la politique ne l'autorise pas, et
    // l'offrir ferait croire qu'il y a une porte.
    expect(screen.queryByLabelText(/Motif de la dérogation/)).not.toBeInTheDocument();
  });

  it('n’offre le champ de dérogation que lorsqu’il sert', async () => {
    repondre(
      apercu({
        refus: [
          {
            code: REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
            champ: 'debut',
            params: { preavisJours: 15, premierJourPossible: '2026-06-16', derogationPossible: 1 },
          },
        ],
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    // Offert d'emblée, il ressemblerait à une case pour contourner le
    // préavis, et il serait rempli par réflexe.
    await waitFor(() =>
      expect(screen.getByLabelText(/Motif de la dérogation/)).toBeInTheDocument(),
    );
  });

  it('nomme la demande en conflit et ses dates — CA-2', async () => {
    repondre(
      apercu({
        refus: [
          {
            code: REFUS_CONTROLE.CHEVAUCHEMENT,
            champ: 'debut',
            params: { demandeId: 'd-9', debut: '2026-06-03', fin: '2026-06-09' },
          },
        ],
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByText(/déjà une demande du 2026-06-03 au 2026-06-09/)).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Envoyer la demande' })).toBeDisabled();
  });

  it('renvoie le motif de dérogation à l’aperçu puis à l’envoi', async () => {
    repondre(
      apercu({
        refus: [
          {
            code: REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
            champ: 'debut',
            params: { preavisJours: 15, premierJourPossible: '2026-06-16', derogationPossible: 1 },
          },
        ],
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByLabelText(/Motif de la dérogation/)).toBeInTheDocument(),
    );
    await userEvent.type(
      screen.getByLabelText(/Motif de la dérogation/),
      'Hospitalisation en urgence',
    );

    // L'aperçu est redemandé : la dérogation change le verdict, et un
    // aperçu qui l'ignorerait montrerait un refus que l'envoi ne ferait plus.
    await waitFor(() =>
      expect(apercus()).toContainEqual(
        expect.objectContaining({ motifDerogation: 'Hospitalisation en urgence' }),
      ),
    );
  });

  it('n’offre pas un type archivé', async () => {
    repondre(apercu());
    render(<NouvelleDemande />);

    await waitFor(() => expect(screen.getByLabelText(/Type de congé/)).toBeInTheDocument());
    expect(screen.queryByRole('option', { name: 'Ancien congé' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Congé payé' })).toBeInTheDocument();
  });

  it('nomme les jours non décomptés', async () => {
    repondre(
      apercu({
        decompte: {
          demiJournees: 6,
          parExercice: [{ annee: 2026, demiJournees: 6 }],
          jours: [
            { date: '2026-06-01', demiJournees: 2, motif: 'TRAVAILLE' },
            { date: '2026-06-02', demiJournees: 0, motif: 'FERIE', ferie: 'Fête du Travail' },
            { date: '2026-06-03', demiJournees: 2, motif: 'TRAVAILLE' },
            { date: '2026-06-06', demiJournees: 0, motif: 'REPOS' },
            { date: '2026-06-05', demiJournees: 2, motif: 'TRAVAILLE' },
          ],
        },
      }),
    );
    render(<NouvelleDemande />);
    await remplir();

    await waitFor(() =>
      expect(screen.getByText('2026-06-02 — Fête du Travail')).toBeInTheDocument(),
    );
    expect(screen.getByText('2026-06-06 — jour non travaillé')).toBeInTheDocument();
  });
});

describe('enJours', () => {
  it('rend les demi-journées en jours, sans flottant', () => {
    expect(enJours(0)).toBe('0');
    expect(enJours(1)).toBe('0,5');
    expect(enJours(10)).toBe('5');
    expect(enJours(11)).toBe('5,5');
    expect(enJours(-4)).toBe('-2');
  });
});

import type { FileEvaluations } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { MesEvaluations } from './mes-evaluations';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-TEAM-001` (HRP-081).
 *
 * Trois choses s'y vérifient, et ce sont celles que le ticket met en avant :
 * le retard signalé **par un mot** (`CA-3`), l'avancement en toutes lettres
 * (`CA-7`) et l'état vide explicite (`CA-6`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const CAMPAGNE = {
  id: 'c-1',
  nom: 'Entretiens 2027',
  statut: 'LANCEE',
  clotureLe: '2028-01-31',
} as const;

const FILE: FileEvaluations = {
  campagnes: [CAMPAGNE],
  campagne: CAMPAGNE,
  evaluations: [
    {
      id: 'e-1',
      employeId: 'emp-1',
      nom: 'Awa Diallo',
      poste: 'Ingénieure',
      statut: 'A_FAIRE',
      echeanceLe: '2028-01-31',
      soumiseLe: null,
      scoreCentiemes: null,
      enRetard: true,
    },
    {
      id: 'e-2',
      employeId: 'emp-2',
      nom: 'Sami Ben Ali',
      poste: 'Designer',
      statut: 'FINALISEE',
      echeanceLe: '2028-01-31',
      soumiseLe: '2028-01-20T10:00:00.000Z',
      scoreCentiemes: 420,
      enRetard: false,
    },
  ],
  progression: {
    finalisees: 1,
    nonRealisees: 0,
    annulees: 0,
    total: 2,
    pourcentageCentiemes: 5000,
  },
};

function router(file: FileEvaluations | null): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin.startsWith('/performance/evaluations')) {
      return Promise.resolve(
        file ?? {
          campagnes: [],
          campagne: null,
          evaluations: [],
          progression: { finalisees: 0, total: 0, pourcentageCentiemes: 0 },
        },
      );
    }
    return Promise.resolve({});
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('CA-3 — le retard ne tient pas à la couleur', () => {
  it('écrit « En retard » dans la ligne', async () => {
    router(FILE);
    render(<MesEvaluations />);

    // Un mot, lisible par un lecteur d'écran et par qui ne distingue pas les
    // couleurs — une pastille rouge seule n'est ni l'un ni l'autre.
    expect(await screen.findByText('En retard')).toBeInTheDocument();
  });

  it('ne signale pas celle qui est finalisée', async () => {
    router(FILE);
    render(<MesEvaluations />);

    await screen.findByText('Awa Diallo');
    expect(screen.getAllByText('En retard')).toHaveLength(1);
  });

  it('rend la soumission et le score quand ils existent — CA-2', async () => {
    router(FILE);
    render(<MesEvaluations />);

    expect(await screen.findByText(/Soumise le 20\/01\/2028/)).toBeInTheDocument();
    expect(screen.getByText(/Score : 4,20/)).toBeInTheDocument();
  });
});

describe('CA-7 — l’avancement', () => {
  it('dit le compte en toutes lettres, pas seulement par une barre', async () => {
    router(FILE);
    render(<MesEvaluations />);

    expect(await screen.findByText('1 évaluation(s) finalisée(s) sur 2')).toBeInTheDocument();

    const barre = screen.getByRole('progressbar');
    expect(barre).toHaveAttribute('aria-valuenow', '1');
    expect(barre).toHaveAttribute('aria-valuemax', '2');
  });
});

describe('CA-6 — l’état vide', () => {
  it('explique plutôt que d’afficher une liste vide', async () => {
    router(null);
    render(<MesEvaluations />);

    // Un tableau sans ligne se lit comme une panne de chargement.
    expect(await screen.findByText(/Aucune campagne d’évaluation/)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});

describe('CA-5 — plusieurs campagnes', () => {
  it('n’affiche le sélecteur que s’il y a de quoi choisir', async () => {
    router(FILE);
    render(<MesEvaluations />);

    await screen.findByText('Awa Diallo');
    expect(screen.queryByLabelText('Campagne')).not.toBeInTheDocument();
  });

  it('permet de revenir sur une campagne précédente', async () => {
    const utilisateur = userEvent.setup();
    const ancienne = {
      id: 'c-0',
      nom: 'Entretiens 2026',
      statut: 'CLOTUREE',
      clotureLe: '2027-01-31',
    } as const;
    router({ ...FILE, campagnes: [CAMPAGNE, ancienne] });
    render(<MesEvaluations />);

    await utilisateur.selectOptions(await screen.findByLabelText('Campagne'), 'c-0');

    expect(apiFetch).toHaveBeenCalledWith(
      '/performance/evaluations?campagneId=c-0',
      expect.anything(),
    );
  });
});

describe('accessibilité — invariants du filet de HRP-074', () => {
  it('ne porte aucune violation', async () => {
    router(FILE);
    render(<MesEvaluations />);
    await screen.findByText('Awa Diallo');

    attendreAucuneViolation(document.body, 'PERF-TEAM-001');
  });
});

import type { HistoriquePerformance as Historique, PeriodeEvaluee } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { HistoriquePerformance } from './historique-performance';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-HIS-001` (HRP-094, `EXI-PER-09`).
 *
 * Ce qui s'y vérifie est ce que le ticket met en avant : l'évolution **par
 * critère** (`CA-2`), le changement de grille **dit** et non deviné
 * (`CA-3`), et le critère sans objet signalé (`CA-6`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const periode = (modifications: Partial<PeriodeEvaluee> = {}): PeriodeEvaluee => ({
  evaluationId: 'e-1',
  campagneId: 'c-1',
  campagne: 'Entretiens 2026',
  periodeDebut: '2026-01-01',
  periodeFin: '2026-12-31',
  modeleId: 'm-1',
  modele: 'Entretien annuel',
  modeleVersion: 1,
  echelleMaximum: 5,
  scoreCentiemes: 350,
  pourcentageDixiemes: 700,
  evaluateur: 'Leïla Ben Salah',
  finaliseeLe: '2027-01-15',
  redistribue: false,
  criteres: [
    {
      libelle: 'Qualité du travail',
      ponderationCentiemes: 5_000,
      noteCentiemes: 300,
      nonApplicable: false,
    },
    { libelle: 'Autonomie', ponderationCentiemes: 5_000, noteCentiemes: 400, nonApplicable: false },
  ],
  ...modifications,
});

const MEME_GRILLE: Historique = {
  employeId: 'emp-1',
  periodes: [
    periode(),
    periode({
      evaluationId: 'e-2',
      campagne: 'Entretiens 2027',
      periodeDebut: '2027-01-01',
      periodeFin: '2027-12-31',
      scoreCentiemes: 425,
      pourcentageDixiemes: 850,
      criteres: [
        {
          libelle: 'Qualité du travail',
          ponderationCentiemes: 5_000,
          noteCentiemes: 450,
          nonApplicable: false,
        },
        {
          libelle: 'Autonomie',
          ponderationCentiemes: 5_000,
          noteCentiemes: 400,
          nonApplicable: false,
        },
      ],
    }),
  ],
  ruptures: [],
};

const GRILLES_DIFFERENTES: Historique = {
  employeId: 'emp-1',
  periodes: [
    periode(),
    periode({
      evaluationId: 'e-2',
      campagne: 'Entretiens 2027',
      modeleId: 'm-2',
      modeleVersion: 2,
      redistribue: true,
      criteres: [
        {
          libelle: 'Qualité du travail',
          ponderationCentiemes: 6_000,
          noteCentiemes: 450,
          nonApplicable: false,
        },
        {
          libelle: 'Encadrement',
          ponderationCentiemes: 4_000,
          noteCentiemes: null,
          nonApplicable: true,
        },
      ],
    }),
  ],
  ruptures: ['e-2'],
};

function router(historique: Historique | null): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin.includes('historique')) {
      return Promise.resolve(historique ?? { employeId: 'emp-1', periodes: [], ruptures: [] });
    }
    return Promise.resolve({});
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('CA-1 — les périodes, leur score et leur évaluateur', () => {
  it('liste chaque évaluation finalisée avec sa période et son évaluateur', async () => {
    router(MEME_GRILLE);
    render(<HistoriquePerformance employeId="emp-1" />);

    expect(await screen.findByText('Du 2026-01-01 au 2026-12-31')).toBeInTheDocument();
    expect(screen.getByText('3.50 sur 5 (70.0 %)')).toBeInTheDocument();
    expect(screen.getAllByText('Leïla Ben Salah')).toHaveLength(2);
  });
});

describe('CA-2 — l’évolution par critère', () => {
  it('met les deux notes en regard et dit l’écart', async () => {
    router(MEME_GRILLE);
    render(<HistoriquePerformance employeId="emp-1" />);

    // Les deux dernières périodes sont comparées d'emblée : c'est la
    // question qu'on vient poser.
    expect(await screen.findByText('+1.50 point(s)')).toBeInTheDocument();
    expect(
      screen.getByText('Évolution du score global : +15.0 point(s) de pourcentage.'),
    ).toBeInTheDocument();
  });
});

describe('CA-3 — le changement de grille se dit', () => {
  it('nomme la nouvelle grille et avertit avant les chiffres', async () => {
    router(GRILLES_DIFFERENTES);
    render(<HistoriquePerformance employeId="emp-1" />);

    expect(
      await screen.findByText('Nouvelle grille : Entretien annuel, version 2'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Ces deux évaluations reposent sur des grilles différentes/),
    ).toBeInTheDocument();
    // `CA-3` — seuls les critères communs sont mis en regard.
    expect(screen.getByText(/Présents seulement dans la période de référence/)).toBeInTheDocument();
  });

  it('signale un critère sans objet plutôt que de le compter — CA-6', async () => {
    router(GRILLES_DIFFERENTES);
    render(<HistoriquePerformance employeId="emp-1" />);

    expect(
      await screen.findByText('Des critères étaient sans objet : la base de calcul est réduite.'),
    ).toBeInTheDocument();
  });
});

describe('États et accessibilité', () => {
  it('dit qu’il n’y a rien plutôt que d’afficher un tableau vide', async () => {
    router(null);
    render(<HistoriquePerformance employeId="emp-1" />);

    expect(
      await screen.findByText('Aucune évaluation finalisée pour le moment.'),
    ).toBeInTheDocument();
  });

  it('laisse choisir les deux périodes comparées', async () => {
    router(MEME_GRILLE);
    render(<HistoriquePerformance employeId="emp-1" />);

    const reference = await screen.findByLabelText('Période de référence');
    await userEvent.selectOptions(reference, 'e-2');

    expect(screen.getByText('Choisissez deux périodes différentes.')).toBeInTheDocument();
  });

  it('ne présente aucune violation d’accessibilité', async () => {
    router(MEME_GRILLE);
    const { container } = render(<HistoriquePerformance employeId="emp-1" />);

    await screen.findByText('Du 2026-01-01 au 2026-12-31');
    attendreAucuneViolation(container, 'PERF-HIS-001');
  });
});

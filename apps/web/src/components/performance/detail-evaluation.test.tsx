import type { DetailEvaluation } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { DetailEvaluationRh } from './detail-evaluation';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-REV-002` (HRP-089).
 *
 * Cinq choses s'y vérifient, et ce sont celles sur lesquelles le ticket
 * engage : l'identité de l'évaluateur **toujours** rendue (`RG-EVA-09`), la
 * distribution qui situe (`CA-2`), le renvoi qui exige un motif (`CA-3`), la
 * réouverture seule offerte sur une évaluation finalisée (`CA-4`), et
 * l'absence d'action qui **s'explique**.
 */

const { apiFetch, ApiError } = vi.hoisted(() => {
  class ApiErreurFeinte extends Error {
    constructor(
      readonly code: string,
      readonly details?: { rule?: string; params?: Record<string, unknown> }[],
    ) {
      super(code);
    }
  }
  return { apiFetch: vi.fn(), ApiError: ApiErreurFeinte };
});

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, ApiError };
});

const DETAIL: DetailEvaluation = {
  id: 'e-1',
  statut: 'SOUMISE',
  employe: { id: 'emp-1', nom: 'Awa Diallo', poste: 'Ingénieure', departement: 'Produit' },
  campagne: {
    id: 'c-1',
    nom: 'Entretiens 2027',
    periodeDebut: '2027-01-01',
    periodeFin: '2027-12-31',
    clotureLe: '2028-01-31',
  },
  evaluateur: { id: 'mgr-1', nom: 'Moussa Bâ' },
  echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
  criteres: [
    {
      id: 'c-1',
      libelle: 'Qualité',
      consigne: null,
      ponderation: 10_000,
      ordre: 0,
      obligatoire: true,
      exclusionAutorisee: false,
      note: 8,
      commentaire: 'Livrables soignés.',
      nonApplicable: false,
      justification: null,
    },
  ],
  pointsForts: 'Fiable sur toute la période.',
  axesAmelioration: null,
  soumiseLe: '2028-01-20T10:00:00.000Z',
  finaliseeLe: null,
  score: {
    evaluationId: 'e-1',
    scoreCentiemes: 400,
    pourcentageDixiemes: 800,
    echelleMaximum: 5,
    sommeMillioniemes: 4_000_000,
    provisoire: false,
    ponderationNoteeCentiemes: 10_000,
    baseCentiemes: 10_000,
    redistribue: false,
    criteresExclus: [],
    criteresManquants: [],
    contributions: [],
    modele: { id: 'm-1', nom: 'Grille 2027', version: 1 },
    calculeLe: '2028-01-20T10:00:00.000Z',
  },
  notes: [],
  commentairesEvalue: [],
  entretien: null,
  distribution: {
    effectif: 3,
    tranches: [
      { point: 1, effectif: 0 },
      { point: 2, effectif: 0 },
      { point: 3, effectif: 1 },
      { point: 4, effectif: 1 },
      { point: 5, effectif: 1 },
    ],
    medianeCentiemes: 400,
    minCentiemes: 300,
    maxCentiemes: 500,
    trancheCourante: 4,
    signaux: [],
  },
  historique: [],
  actions: { actions: ['FINALISER', 'RENVOYER'], motif: null },
};

function router(detail: DetailEvaluation, ecriture?: () => unknown): void {
  apiFetch.mockImplementation((_chemin: string, options?: { method?: string }) => {
    if (options?.method !== undefined) {
      const resultat = ecriture?.();
      if (resultat instanceof Error) return Promise.reject(resultat);
      return Promise.resolve(resultat ?? {});
    }
    return Promise.resolve(detail);
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('RG-EVA-09 — l’identité de l’évaluateur', () => {
  it('est toujours affichée, sans condition', async () => {
    // Elle n'est derrière aucun droit : c'est elle qui rend l'évaluation
    // attribuable à quelqu'un, et c'est tout l'objet de la règle.
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText('Évaluée par Moussa Bâ')).toBeInTheDocument();
  });

  it('dit quand il n’y en a plus, plutôt que de laisser un vide', async () => {
    // `HRP-088`, `CA-5` — un manager retiré en cours de campagne. Un vide se
    // lirait comme un défaut d'affichage.
    router({ ...DETAIL, evaluateur: null });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText(/n’a plus d’évaluateur désigné/)).toBeInTheDocument();
  });
});

describe('CA-1 — ce que les RH lisent', () => {
  it('montre le score, la copie et ses commentaires', async () => {
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText('4.00 sur 5 (80.0 %)')).toBeInTheDocument();
    // La grille est rendue par le composant de la saisie : relire dans une
    // autre disposition ferait chercher un commentaire sous un autre critère.
    expect(screen.getByDisplayValue('Livrables soignés.')).toBeInTheDocument();
    expect(screen.getByText('Fiable sur toute la période.')).toBeInTheDocument();
  });
});

describe('CA-2 — la distribution', () => {
  it('situe l’évaluation et donne chaque effectif en chiffres', async () => {
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText(/3 évaluations rendues/)).toBeInTheDocument();
    expect(screen.getByText(/médiane 4.00, de 3.00 à 5.00/)).toBeInTheDocument();
    // **Rien ne tient à la seule longueur d'une barre** : la tranche de
    // l'évaluation regardée porte un mot (`HRP-054`, même règle).
    expect(screen.getByText('cette évaluation')).toBeInTheDocument();
  });

  it('dit ce qu’elle remarque, sans fermer la décision', async () => {
    router({
      ...DETAIL,
      distribution: { ...DETAIL.distribution, signaux: ['ETENDUE_NULLE'] },
    });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText(/portent le même score/)).toBeInTheDocument();
    // `HRP-079` — un signal est une lecture, pas un refus.
    expect(screen.getByRole('button', { name: 'Finaliser' })).toBeEnabled();
  });
});

describe('CA-3 — le renvoi au manager', () => {
  it('garde le geste fermé tant que le motif est trop court', async () => {
    const utilisateur = userEvent.setup();
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);

    const renvoyer = await screen.findByRole('button', { name: 'Renvoyer au manager' });
    expect(renvoyer).toBeDisabled();

    // Le **même seuil** que le serveur : une case ouverte à l'écran est une
    // case que le serveur accepte (`HRP-070`).
    await utilisateur.type(
      screen.getByLabelText('Ce que le manager doit compléter'),
      'Le critère Qualité n’est pas commenté',
    );
    expect(renvoyer).toBeEnabled();

    await utilisateur.click(renvoyer);
    expect(apiFetch).toHaveBeenCalledWith(
      '/performance/evaluations/e-1/rouvrir',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('ne demande aucun motif pour finaliser', async () => {
    const utilisateur = userEvent.setup();
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);

    // Finaliser est le geste ordinaire d'une clôture : il n'y a rien à dire
    // pour arrêter une évaluation (`HRP-086`).
    await utilisateur.click(await screen.findByRole('button', { name: 'Finaliser' }));

    expect(apiFetch).toHaveBeenCalledWith(
      '/performance/evaluations/e-1/finaliser',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('CA-4 — une évaluation finalisée', () => {
  it('n’offre que la réouverture', async () => {
    router({
      ...DETAIL,
      statut: 'FINALISEE',
      finaliseeLe: '2028-01-25T09:00:00.000Z',
      actions: { actions: ['ROUVRIR'], motif: null },
    });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByRole('button', { name: 'Rouvrir' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finaliser' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Motif de la réouverture')).toBeInTheDocument();
  });
});

describe('l’absence d’action s’explique', () => {
  it('dit que le manager n’a pas rendu, plutôt que de ne rien afficher', async () => {
    // Un écran sans bouton et sans un mot se lit comme une panne, et les deux
    // motifs n'appellent pas la même suite.
    router({ ...DETAIL, statut: 'BROUILLON', actions: { actions: [], motif: 'NON_SOUMISE' } });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText(/n’a pas encore rendu/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finaliser' })).not.toBeInTheDocument();
  });

  it('dit qu’une évaluation annulée ne se rouvre pas', async () => {
    router({ ...DETAIL, statut: 'ANNULEE', actions: { actions: [], motif: 'ANNULEE' } });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    expect(await screen.findByText(/ne se rouvre pas/)).toBeInTheDocument();
  });
});

describe('CA-7 — les périodes précédentes', () => {
  it('montre chaque score avec son échelle', async () => {
    router({
      ...DETAIL,
      historique: [
        {
          evaluationId: 'e-0',
          campagneId: 'c-0',
          campagne: 'Entretiens 2026',
          periodeFin: '2026-12-31',
          scoreCentiemes: 300,
          echelleMaximum: 5,
          pourcentageDixiemes: 600,
        },
      ],
    });
    render(<DetailEvaluationRh evaluationId="e-1" />);

    // L'échelle voyage avec le chiffre : « 3 » sur 5 et « 3 » sur 10 ne
    // disent pas la même chose (`HRP-084`, même règle sur la base).
    expect(await screen.findByText('Entretiens 2026 : 3.00 sur 5 (60.0 %)')).toBeInTheDocument();
  });
});

describe('accessibilité — invariants du filet de HRP-074', () => {
  it('ne porte aucune violation', async () => {
    router(DETAIL);
    render(<DetailEvaluationRh evaluationId="e-1" />);
    await screen.findByText('Awa Diallo');

    attendreAucuneViolation(document.body, 'PERF-REV-002');
  });
});

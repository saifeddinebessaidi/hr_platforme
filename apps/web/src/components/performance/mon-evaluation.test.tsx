import { motsDAccord, type MesEvaluations, type MonEvaluationOuverte } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../messages/fr.json';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { MesEvaluationsEcran } from './mon-evaluation';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-ME-001` (HRP-090).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : le contenu rendu
 * (`CA-2`), le motif dit quand il ne l'est pas (`CA-1`, `CA-3`), le libellé
 * qui n'est **jamais** un accord (`CA-4`), la prise de connaissance qui
 * disparaît une fois donnée (`CA-5`), le commentaire conservé (`CA-6`) et
 * l'historique (`CA-8`).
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

const CYCLE = '2028-02-01T09:00:00.000Z';

const OUVERTE: MonEvaluationOuverte = {
  disponible: true,
  id: 'e-1',
  campagne: {
    id: 'c-1',
    nom: 'Entretiens 2027',
    periodeDebut: '2027-01-01',
    periodeFin: '2027-12-31',
  },
  evaluateur: { id: 'mgr-1', nom: 'Moussa Bâ' },
  echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
  criteres: [
    {
      id: 'cr-1',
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
  finaliseeLe: CYCLE,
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
    calculeLe: CYCLE,
  },
  priseDeConnaissance: null,
  commentaires: [],
};

/** L'entretien, que le panneau de `HRP-091` charge sur le même écran. */
const ENTRETIEN_VIDE = { evaluationId: 'e-1', entretien: null, peutSaisir: false };

function router(donnees: MesEvaluations, ecriture?: () => unknown): void {
  apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
    if (chemin.endsWith('/entretien')) return Promise.resolve(ENTRETIEN_VIDE);
    if (options?.method !== undefined) {
      const resultat = ecriture?.();
      if (resultat instanceof Error) return Promise.reject(resultat);
      return Promise.resolve(resultat ?? {});
    }
    return Promise.resolve(donnees);
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('CA-2 — l’évaluation finalisée', () => {
  it('montre la note, le détail, le score et l’évaluateur', async () => {
    router({ evaluations: [OUVERTE] });
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText('Entretiens 2027')).toBeInTheDocument();
    expect(screen.getByText(/Moussa Bâ/)).toBeInTheDocument();
    expect(screen.getByText('4.00 sur 5 (80.0 %)')).toBeInTheDocument();
    expect(screen.getByText('Livrables soignés.')).toBeInTheDocument();
    expect(screen.getByText('Fiable sur toute la période.')).toBeInTheDocument();
  });

  it('RG-EVA-09 : sans évaluateur, le dit plutôt que de se taire', async () => {
    router({ evaluations: [{ ...OUVERTE, evaluateur: null }] });
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText(/n’est rattaché/)).toBeInTheDocument();
  });
});

describe('CA-1, CA-3 — ce qu’on dit d’une évaluation fermée', () => {
  const fermee = (motif: 'NON_FINALISEE' | 'POLITIQUE' | 'SANS_SUITE') => ({
    evaluations: [
      {
        disponible: false as const,
        id: 'e-9',
        campagne: {
          id: 'c-1',
          nom: 'Entretiens 2027',
          periodeDebut: '2027-01-01',
          periodeFin: '2027-12-31',
        },
        motif,
      },
    ],
  });

  it('TST-019 : avant finalisation, aucune note ni score', async () => {
    router(fermee('NON_FINALISEE'));
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText(/pas encore arrêtée/)).toBeInTheDocument();
    expect(screen.queryByText(/sur 5/)).not.toBeInTheDocument();
    expect(screen.queryByText('Qualité')).not.toBeInTheDocument();
  });

  it('CA-3 : une campagne qui ne publie pas le dit autrement', async () => {
    router(fermee('POLITIQUE'));
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText(/ne sont pas communiqués/)).toBeInTheDocument();
  });

  it('une évaluation sans suite ne promet pas de finalisation', async () => {
    router(fermee('SANS_SUITE'));
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText(/n’aura pas de suite/)).toBeInTheDocument();
  });
});

describe('CA-4 — un accusé de lecture, jamais un accord', () => {
  it('le bouton dit « J’ai pris connaissance »', async () => {
    router({ evaluations: [OUVERTE] });
    render(<MesEvaluationsEcran />);

    expect(
      await screen.findByRole('button', { name: 'J’ai pris connaissance de cette évaluation' }),
    ).toBeInTheDocument();
  });

  /*
   * Le filet : **aucun** libellé de cet écran ne porte un mot d'accord. Il
   * est vérifié sur des libellés fautifs fabriqués avant d'être passé sur
   * les vrais (`HRP-074`, `HRP-085`) — un contrôle qui ne trouve jamais rien
   * passe aussi les écrans fautifs.
   */
  it('se vérifie lui-même sur un libellé fautif', () => {
    expect(motsDAccord('J’accepte cette évaluation')).toContain('accept');
    expect(motsDAccord('Valider mon évaluation')).toContain('valid');
  });

  it('aucun libellé de l’écran ne dit un accord', () => {
    const fautifs: string[] = [];
    const parcourir = (valeur: unknown, chemin: string): void => {
      if (typeof valeur === 'string') {
        const mots = motsDAccord(valeur);
        if (mots.length > 0) fautifs.push(`${chemin} → ${mots.join(', ')} : ${valeur}`);
        return;
      }
      if (typeof valeur === 'object' && valeur !== null) {
        for (const [cle, enfant] of Object.entries(valeur)) {
          parcourir(enfant, `${chemin}.${cle}`);
        }
      }
    };

    parcourir(messages.monEvaluation, 'monEvaluation');
    expect(fautifs).toEqual([]);
  });
});

describe('CA-5 — la prise de connaissance', () => {
  it('s’envoie, puis cède la place à sa date', async () => {
    const prise: MonEvaluationOuverte = {
      ...OUVERTE,
      priseDeConnaissance: { prisLe: '2028-02-03T08:00:00.000Z' },
    };
    let rendue = OUVERTE;
    apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
      if (chemin.endsWith('/entretien')) return Promise.resolve(ENTRETIEN_VIDE);
      if (options?.method !== undefined) {
        rendue = prise;
        return Promise.resolve({});
      }
      return Promise.resolve({ evaluations: [rendue] });
    });

    render(<MesEvaluationsEcran />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'J’ai pris connaissance de cette évaluation' }),
    );

    expect(apiFetch).toHaveBeenCalledWith(
      '/moi/evaluations/e-1/prise-de-connaissance',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await screen.findByText(/pris connaissance de cette évaluation le/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'J’ai pris connaissance de cette évaluation' }),
    ).not.toBeInTheDocument();
  });

  it('un refus dit quoi faire, il ne reste pas muet', async () => {
    router(
      { evaluations: [OUVERTE] },
      () => new ApiError('CONFLICT', [{ rule: 'evaluation-prise-de-connaissance-faite' }]),
    );
    render(<MesEvaluationsEcran />);

    await userEvent.click(
      await screen.findByRole('button', { name: 'J’ai pris connaissance de cette évaluation' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Vous avez déjà pris connaissance');
  });
});

describe('CA-6 — le commentaire', () => {
  it('reste fermé tant que rien n’est écrit, puis part avec son texte', async () => {
    router({ evaluations: [OUVERTE] });
    render(<MesEvaluationsEcran />);

    const bouton = await screen.findByRole('button', { name: 'Ajouter ma remarque' });
    expect(bouton).toBeDisabled();

    await userEvent.type(await screen.findByLabelText('Votre remarque'), 'Je conteste la note.');
    await userEvent.click(bouton);

    expect(apiFetch).toHaveBeenCalledWith(
      '/moi/evaluations/e-1/commentaire',
      expect.objectContaining({ method: 'POST', body: { contenu: 'Je conteste la note.' } }),
    );
  });

  it('CA-7 : un commentaire d’un cycle précédent est situé comme tel', async () => {
    router({
      evaluations: [
        {
          ...OUVERTE,
          commentaires: [
            {
              id: 'k-1',
              contenu: 'Désaccord sur la première version.',
              cycle: '2027-12-01T09:00:00.000Z',
              ajouteLe: '2027-12-02T09:00:00.000Z',
            },
            {
              id: 'k-2',
              contenu: 'Rien à ajouter.',
              cycle: CYCLE,
              ajouteLe: '2028-02-02T09:00:00.000Z',
            },
          ],
        },
      ],
    });
    render(<MesEvaluationsEcran />);

    expect(await screen.findByText(/sur une version précédente/)).toBeInTheDocument();
    expect(screen.getByText('Désaccord sur la première version.')).toBeInTheDocument();
  });
});

describe('CA-8 — l’historique', () => {
  it('rend les périodes précédentes dans l’ordre reçu', async () => {
    router({
      evaluations: [
        OUVERTE,
        {
          ...OUVERTE,
          id: 'e-0',
          campagne: {
            id: 'c-0',
            nom: 'Entretiens 2026',
            periodeDebut: '2026-01-01',
            periodeFin: '2026-12-31',
          },
        },
      ],
    });
    render(<MesEvaluationsEcran />);

    const titres = await screen.findAllByRole('heading', { level: 2 });
    expect(titres.map((titre) => titre.textContent)).toEqual([
      'Entretiens 2027',
      'Entretiens 2026',
    ]);
  });
});

describe('accessibilité', () => {
  it('respecte les invariants vérifiés hors ligne', async () => {
    router({ evaluations: [OUVERTE] });
    const { container } = render(<MesEvaluationsEcran />);
    await screen.findByText('Entretiens 2027');
    attendreAucuneViolation(container, 'PERF-ME-001');
  });
});

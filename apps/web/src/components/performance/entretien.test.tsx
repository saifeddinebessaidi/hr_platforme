import type { EntretienLu } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { PanneauEntretien } from './entretien';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-MTG-001` (HRP-091).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : la saisie du
 * manager (`CA-1`), les notes que l'évalué lit sans pouvoir les réécrire
 * (`CA-2`, `CA-5`), l'action convenue avec son responsable et son échéance
 * (`CA-3`), et le retard dit par un mot (`CA-4`).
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

const EVALUE = { id: 'emp-1', nom: 'Amel Ben Salah' };

const TENU: EntretienLu = {
  evaluationId: 'ev-1',
  entretien: {
    id: 'ent-1',
    evaluationId: 'ev-1',
    tenuLe: '2028-02-03',
    notes: 'Revue des livrables, puis des souhaits de mobilité.',
    conduitPar: { id: 'man-1', nom: 'Sonia Khemiri' },
    actions: [
      {
        id: 'act-1',
        libelle: 'Suivre la formation « conception d’API »',
        responsable: EVALUE,
        echeance: '2020-01-31',
        statut: 'A_FAIRE',
        enRetard: true,
        creeeLe: '2028-02-03T09:00:00.000Z',
      },
    ],
    creeLe: '2028-02-03T09:00:00.000Z',
    modifieLe: '2028-02-03T09:00:00.000Z',
  },
  peutSaisir: true,
};

const VIDE: EntretienLu = { evaluationId: 'ev-1', entretien: null, peutSaisir: true };

function router(donnees: EntretienLu, ecriture?: () => unknown): void {
  apiFetch.mockImplementation((_chemin: string, options?: { method?: string }) => {
    if (options?.method !== undefined) {
      const resultat = ecriture?.();
      if (resultat instanceof Error) return Promise.reject(resultat);
      return Promise.resolve(resultat ?? donnees);
    }
    return Promise.resolve(donnees);
  });
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('PERF-MTG-001 — entretien et plan de développement', () => {
  it('CA-1 : le manager saisit la date et les notes, et le serveur reçoit les deux', async () => {
    let envoye: unknown = null;
    apiFetch.mockImplementation(
      (_chemin: string, options?: { method?: string; body?: unknown }) => {
        if (options?.method !== undefined) {
          envoye = options.body;
          return Promise.resolve(TENU);
        }
        return Promise.resolve(VIDE);
      },
    );

    render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);

    await userEvent.type(await screen.findByLabelText('Date de l’entretien'), '2028-02-03');
    await userEvent.type(screen.getByLabelText('Notes de discussion'), 'Revue des livrables.');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entretien' }));

    expect(envoye).toMatchObject({ tenuLe: '2028-02-03', notes: 'Revue des livrables.' });
    expect(await screen.findByRole('status')).toHaveTextContent('Entretien enregistré.');
  });

  it('CA-2 : les notes sont annoncées comme partagées, jamais privées', async () => {
    router(TENU);
    render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);

    expect(await screen.findByText(/Il n’existe pas de notes privées/)).toBeInTheDocument();
  });

  it('CA-5 : sans droit d’écrire, les champs sont en lecture seule et aucun bouton n’est offert', async () => {
    router({ ...TENU, peutSaisir: false });
    render(<PanneauEntretien evaluationId="ev-1" />);

    const notes = await screen.findByLabelText('Notes de discussion');
    expect(notes).toHaveAttribute('readOnly');
    expect(screen.queryByRole('button', { name: 'Enregistrer l’entretien' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter l’action' })).toBeNull();
  });

  it('CA-3 : une action convenue part avec son responsable et son échéance', async () => {
    let envoye: unknown = null;
    apiFetch.mockImplementation((chemin: string, options?: { method?: string; body?: unknown }) => {
      if (options?.method !== undefined) {
        envoye = options.body;
        return Promise.resolve(TENU);
      }
      expect(chemin).toContain('/entretien');
      return Promise.resolve(TENU);
    });

    render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);

    await userEvent.type(await screen.findByLabelText('Action convenue'), 'Préparer la revue');
    await userEvent.type(screen.getByLabelText('Échéance'), '2028-06-30');
    await userEvent.click(screen.getByRole('button', { name: 'Ajouter l’action' }));

    expect(envoye).toMatchObject({
      libelle: 'Préparer la revue',
      responsableId: EVALUE.id,
      echeance: '2028-06-30',
    });
  });

  it('CA-4 : une échéance dépassée est dite par un mot, pas par une couleur', async () => {
    router(TENU);
    render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);

    expect(await screen.findByText('en retard')).toBeInTheDocument();
  });

  it('un refus dit quoi faire', async () => {
    router(VIDE, () => new ApiError('CONFLIT', [{ rule: 'entretien-evaluation-non-finalisee' }]));
    render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);

    await userEvent.type(await screen.findByLabelText('Date de l’entretien'), '2028-02-03');
    await userEvent.type(screen.getByLabelText('Notes de discussion'), 'Des notes.');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entretien' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/une fois l’évaluation finalisée/);
  });

  it('l’écran ne porte aucune violation d’accessibilité', async () => {
    router(TENU);
    const { container } = render(<PanneauEntretien evaluationId="ev-1" evalue={EVALUE} />);
    await screen.findByText('en retard');
    attendreAucuneViolation(container, 'PERF-MTG-001');
  });
});

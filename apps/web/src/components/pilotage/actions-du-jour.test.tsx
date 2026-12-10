import { PERMISSIONS, type ActionPilotage, type ActionsDuJour } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { ActionsDuJourEcran } from './actions-du-jour';
import { render, screen, within } from '@/test/render';

/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * Ce qui s'y vérifie : le vert dit en une phrase, chaque action nommant qui
 * doit agir et pour quand, la gravité dite par un mot, la relance empruntée
 * à `HRP-092`, et une section en échec qui ne passe jamais pour « rien ».
 */

const { apiFetch, permissions } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  permissions: vi.fn(),
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('@/components/layout/contexte-utilisateur', () => ({ usePermissions: permissions }));

const CONGES: ActionPilotage = {
  cle: 'CONGES:P:u-1',
  source: 'CONGES',
  severite: 'EN_RETARD',
  responsable: { type: 'PERSONNE', id: 'u-1', nom: 'Alice Martin' },
  nombre: 2,
  echeance: '2026-12-07',
  contexte: null,
  lien: '/conges/equipe',
  elements: [
    {
      id: 'd-1',
      libelle: 'Bob Durand',
      sujet: null,
      periode: { debut: '2026-12-20', fin: '2026-12-24' },
      echeance: '2026-12-07',
      severite: 'EN_RETARD',
      lien: '/conges/d-1',
    },
  ],
  relance: null,
  relanceeAujourdhui: false,
};

const EVALUATIONS: ActionPilotage = {
  cle: 'EVALUATIONS:c-1:e-9',
  source: 'EVALUATIONS',
  severite: 'AUJOURDHUI',
  responsable: { type: 'PERSONNE', id: 'e-9', nom: 'Chloé Petit' },
  nombre: 3,
  echeance: '2026-12-09',
  contexte: 'Entretien annuel 2026',
  lien: '/performance/campagnes/c-1/suivi',
  elements: [],
  relance: { campagneId: 'c-1', evaluateurId: 'e-9' },
  relanceeAujourdhui: false,
};

function vue(partiel: Partial<ActionsDuJour>): ActionsDuJour {
  return {
    date: '2026-12-09',
    aJour: false,
    compte: { EN_RETARD: 1, AUJOURDHUI: 1, BIENTOT: 0 },
    sections: [
      { source: 'CONGES', actions: { etat: 'ok', valeur: [CONGES] } },
      { source: 'EVALUATIONS', actions: { etat: 'ok', valeur: [EVALUATIONS] } },
    ],
    ...partiel,
  };
}

beforeEach(() => {
  apiFetch.mockReset();
  permissions.mockReturnValue(new Set([PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER]));
});

describe('ActionsDuJourEcran', () => {
  it('dit « rien à relancer » quand tout est vert', async () => {
    apiFetch.mockResolvedValue(
      vue({
        aJour: true,
        compte: { EN_RETARD: 0, AUJOURDHUI: 0, BIENTOT: 0 },
        sections: [{ source: 'CONGES', actions: { etat: 'ok', valeur: [] } }],
      }),
    );
    render(<ActionsDuJourEcran />);

    expect(
      await screen.findByRole('heading', { name: 'Rien à relancer aujourd’hui' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Rien à traiter.')).toBeInTheDocument();
  });

  it('nomme qui doit agir, sur quoi et pour quand — la gravité par un mot', async () => {
    apiFetch.mockResolvedValue(vue({}));
    render(<ActionsDuJourEcran />);

    const conges = await screen.findByRole('region', { name: 'Demandes de congé en attente' });
    const action = within(conges).getAllByRole('listitem')[0] as HTMLElement;
    expect(action).toHaveTextContent('En retard');
    expect(action).toHaveTextContent('Alice Martin');
    expect(action).toHaveTextContent('doit valider 2 demandes avant le 07/12/2026');
    expect(within(action).getByRole('link', { name: 'Bob Durand' })).toHaveAttribute(
      'href',
      '/conges/d-1',
    );
    expect(within(action).getByText('… et 1 autre')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Des actions attendent' })).toBeInTheDocument();
  });

  it('relance un évaluateur par la route de HRP-092, puis recharge', async () => {
    apiFetch.mockResolvedValue(vue({}));
    render(<ActionsDuJourEcran />);

    await userEvent.click(await screen.findByRole('button', { name: 'Relancer Chloé Petit' }));

    expect(apiFetch).toHaveBeenCalledWith('/performance/campagnes/c-1/relancer', {
      method: 'POST',
      body: { evaluateurId: 'e-9' },
    });
    expect(apiFetch).toHaveBeenLastCalledWith('/pilotage/actions');
  });

  it('ne propose pas la relance à qui ne peut pas l’envoyer', async () => {
    permissions.mockReturnValue(new Set());
    apiFetch.mockResolvedValue(vue({}));
    render(<ActionsDuJourEcran />);

    await screen.findByText('Chloé Petit');
    expect(screen.queryByRole('button', { name: /Relancer/ })).not.toBeInTheDocument();
  });

  it('ne fait jamais passer une section en échec pour « rien à faire »', async () => {
    apiFetch.mockResolvedValue(
      vue({ sections: [{ source: 'DOCUMENTS', actions: { etat: 'erreur' } }] }),
    );
    render(<ActionsDuJourEcran />);

    expect(await screen.findByRole('alert')).toHaveTextContent('n’a pas pu être calculée');
    expect(screen.queryByText('Rien à traiter.')).not.toBeInTheDocument();
  });

  it('ne pose aucune violation d’accessibilité', async () => {
    apiFetch.mockResolvedValue(vue({}));
    const { container } = render(<ActionsDuJourEcran />);
    await screen.findByText('Alice Martin');

    attendreAucuneViolation(container, 'PILOTAGE-ACTIONS');
  });
});

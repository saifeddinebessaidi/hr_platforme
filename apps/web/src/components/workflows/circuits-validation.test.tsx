import { PERMISSIONS, type WorkflowFiche } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { CircuitsValidation } from './circuits-validation';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `CFG-WFL-001` — circuits de validation (HRP-067).
 *
 * Quatre choses s'y vérifient : l'absence de circuit **se dit** plutôt que de
 * laisser une page vide, la lecture seule **vient de la permission**, une
 * nouvelle version s'envoie **entière** et non en delta (`CA-5`), et un refus
 * du serveur est rendu **en français par son code**.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { permissions } = vi.hoisted(() => ({ permissions: vi.fn() }));

vi.mock('@/components/layout/contexte-utilisateur', () => ({
  usePermissions: permissions,
}));

const EN_VIGUEUR: WorkflowFiche = {
  id: 'w-2',
  domaine: 'CONGES',
  version: 2,
  enVigueur: true,
  creeLe: '2027-05-20T08:00:00.000Z',
  etapes: [
    {
      id: 'e-1',
      position: 1,
      typeValideur: 'MANAGER',
      valideurRef: null,
      valideurLibelle: null,
      condition: null,
      echeanceJours: 2,
    },
    {
      id: 'e-2',
      position: 2,
      typeValideur: 'RH',
      valideurRef: null,
      valideurLibelle: null,
      condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 10 },
      echeanceJours: 5,
    },
  ],
};

beforeEach(() => {
  apiFetch.mockReset();
  permissions.mockReturnValue(
    new Set([
      PERMISSIONS.ADMINISTRATION_WORKFLOW_CONSULTER,
      PERMISSIONS.ADMINISTRATION_WORKFLOW_CONFIGURER,
    ]),
  );
});

describe('CircuitsValidation — la lecture', () => {
  it('dit qu’aucun circuit n’est configuré plutôt que d’afficher le vide', async () => {
    apiFetch.mockResolvedValue([]);

    render(<CircuitsValidation />);

    // L'absence de configuration n'est pas une absence de circuit : c'est le
    // circuit par défaut, et il faut le nommer.
    expect(await screen.findByText(/les demandes suivent le manager direct/i)).toBeInTheDocument();
  });

  it('montre la version en vigueur et la condition de chaque étape', async () => {
    apiFetch.mockResolvedValue([EN_VIGUEUR]);

    render(<CircuitsValidation />);

    expect(await screen.findByText(/Version 2/)).toBeInTheDocument();
    expect(screen.getByText(/Étape 1 — Le manager direct/)).toBeInTheDocument();
    expect(screen.getByText(/\(si la durée en jours est supérieure à 10\)/)).toBeInTheDocument();
  });

  it('n’offre pas de composer à qui n’a que la lecture', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.ADMINISTRATION_WORKFLOW_CONSULTER]));
    apiFetch.mockResolvedValue([EN_VIGUEUR]);

    render(<CircuitsValidation />);
    await screen.findByText(/Version 2/);

    // La lecture seule vient de la permission, pas d'un `disabled` posé à
    // l'affichage — et le serveur refuse de toute façon (`HRP-031`).
    expect(
      screen.queryByRole('button', { name: 'Composer une nouvelle version' }),
    ).not.toBeInTheDocument();
  });
});

describe('CircuitsValidation — la composition — CA-5', () => {
  it('envoie la version entière, jamais un delta', async () => {
    apiFetch.mockResolvedValue([EN_VIGUEUR]);
    const utilisateur = userEvent.setup();

    render(<CircuitsValidation />);
    await utilisateur.click(
      await screen.findByRole('button', { name: 'Composer une nouvelle version' }),
    );

    // La saisie part de la version en vigueur, **recopiée** : on compose une
    // version de plus, on ne retouche pas celle qui s'applique.
    expect(screen.getByText('Étape 1')).toBeInTheDocument();
    expect(screen.getByText('Étape 2')).toBeInTheDocument();

    // La liste est rechargée après l'enregistrement : le mock doit répondre
    // une liste, pas la version créée.
    apiFetch.mockImplementation((_chemin: string, options?: { method?: string }) =>
      Promise.resolve(options?.method === 'POST' ? EN_VIGUEUR : [EN_VIGUEUR]),
    );
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer la version' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/workflows', {
        method: 'POST',
        body: {
          domaine: 'CONGES',
          etapes: [
            { typeValideur: 'MANAGER', valideurRef: null, condition: null, echeanceJours: 2 },
            {
              typeValideur: 'RH',
              valideurRef: null,
              // La valeur repart en **nombre** : le champ est numérique, et
              // la renvoyer en texte ferait refuser une saisie correcte.
              condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 10 },
              echeanceJours: 5,
            },
          ],
        },
      });
    });
  });

  it('traduit un refus du serveur par son code', async () => {
    apiFetch.mockResolvedValueOnce([EN_VIGUEUR]);
    const utilisateur = userEvent.setup();

    render(<CircuitsValidation />);
    await utilisateur.click(
      await screen.findByRole('button', { name: 'Composer une nouvelle version' }),
    );

    const { ApiError } = await import('@/lib/api');
    apiFetch.mockRejectedValue(
      new ApiError('VALIDATION_FAILED', 'refus', 422, [
        { field: 'etapes.0.valideurRef', rule: 'workflow-reference-inconnue' },
      ]),
    );
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer la version' }));

    // « Saisie invalide » aurait laissé l'administrateur recommencer la même
    // manœuvre : il faut nommer ce qui ne va pas.
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Le rôle ou le compte désigné est introuvable.',
      );
    });
  });
});

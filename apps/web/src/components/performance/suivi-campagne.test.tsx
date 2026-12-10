import type { GroupeSuivi, SuiviCampagne } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { SuiviDeCampagne } from './suivi-campagne';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-OVR-001` (HRP-092).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : la synthèse et les
 * jours restants (`CA-1`), le détail par manager avec son délai moyen
 * (`CA-2`), la relance en un clic (`CA-3`), la seconde relance du jour
 * empêchée (`CA-4`) et les chiffres définitifs d'une campagne close
 * (`CA-6`).
 */

const { apiFetch, ApiError } = vi.hoisted(() => {
  class ApiErreurFeinte extends Error {
    constructor(
      readonly code: string,
      readonly details?: { rule?: string }[],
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

function groupe(partiel: Partial<GroupeSuivi> = {}): GroupeSuivi {
  return {
    id: 'mgr-1',
    nom: 'Alice Martin',
    attribuees: 4,
    rendues: 1,
    aRendre: 3,
    enRetard: 2,
    delaiMoyenCentiemes: 1_250,
    progression: {
      finalisees: 1,
      nonRealisees: 0,
      annulees: 0,
      total: 4,
      pourcentageCentiemes: 2_500,
    },
    ...partiel,
  };
}

const SUIVI: SuiviCampagne = {
  campagne: {
    id: 'cmp-1',
    nom: 'Entretien annuel 2028',
    statut: 'LANCEE',
    lanceeLe: '2028-01-10',
    clotureLe: '2028-02-29',
  },
  synthese: {
    progression: {
      finalisees: 2,
      nonRealisees: 0,
      annulees: 0,
      total: 8,
      pourcentageCentiemes: 2_500,
    },
    parStatut: {
      A_FAIRE: 4,
      BROUILLON: 2,
      SOUMISE: 0,
      FINALISEE: 2,
      NON_REALISEE: 0,
      ANNULEE: 0,
    },
    rendues: 2,
    aRendre: 6,
    enRetard: 3,
    delaiMoyenCentiemes: 1_250,
    joursRestants: 9,
  },
  parEvaluateur: [groupe()],
  parDepartement: [groupe({ id: 'dep-1', nom: 'Ingénierie' })],
  relancesDuJour: [],
};

function router(donnees: SuiviCampagne, ecriture?: () => unknown): void {
  apiFetch.mockImplementation((_chemin: string, options?: { method?: string }) => {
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

describe('PERF-OVR-001 — suivi d’une campagne', () => {
  it('CA-1 : affiche le taux, le compte par statut et les jours restants', async () => {
    router(SUIVI);
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    expect(
      await screen.findByText('2 évaluation(s) finalisée(s) sur 8 — 25 %'),
    ).toBeInTheDocument();
    expect(screen.getByText('9 jour(s)')).toBeInTheDocument();
    // `CA-1` demande le compte **par statut**, et `CA-6` les non réalisées :
    // la table est totale, elles figurent même à zéro.
    expect(screen.getByText('Non réalisée : 0')).toBeInTheDocument();
  });

  it('CA-2 : chaque manager porte attribuées, rendues, retard et délai moyen', async () => {
    router(SUIVI);
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    const ligne = (await screen.findByRole('rowheader', { name: 'Alice Martin' })).closest('tr');
    expect(ligne).not.toBeNull();
    // 1 250 centièmes de jour = 12,50 jours. Le chiffre vient du serveur et
    // n'est pas recalculé ici (`HRP-082`, même engagement).
    expect(ligne?.textContent).toContain('12.50');
    // Le retard est dit par un **mot**, pas par une couleur (`HRP-081`).
    expect(ligne?.textContent).toContain('En retard');
  });

  it('CA-2 : un manager sans soumission n’affiche pas un délai de zéro', async () => {
    // Zéro ferait du manager qui n'a rien rendu le plus rapide du tableau.
    router({
      ...SUIVI,
      parEvaluateur: [groupe({ rendues: 0, delaiMoyenCentiemes: null })],
    });
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    const ligne = (await screen.findByRole('rowheader', { name: 'Alice Martin' })).closest('tr');
    expect(ligne?.textContent).toContain('—');
    expect(ligne?.textContent).not.toContain('0.00');
  });

  it('CA-3 : la relance part en un clic et porte le nom du manager', async () => {
    let envoye: unknown = null;
    apiFetch.mockImplementation(
      (_chemin: string, options?: { method?: string; body?: unknown }) => {
        if (options?.method !== undefined) {
          envoye = options.body;
          return Promise.resolve({});
        }
        return Promise.resolve(SUIVI);
      },
    );
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Relancer Alice Martin' }));
    expect(envoye).toEqual({ evaluateurId: 'mgr-1' });
  });

  it('CA-4 : un manager déjà relancé aujourd’hui a son bouton fermé', async () => {
    router({ ...SUIVI, relancesDuJour: ['mgr-1'] });
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    // Le bouton est **présent et désactivé**, pas absent : un bouton absent
    // n'est pas une réponse (`HRP-064`).
    const bouton = await screen.findByRole('button', { name: 'Relancer Alice Martin' });
    expect(bouton).toBeDisabled();
    expect(bouton).toHaveTextContent('Relancé aujourd’hui');
  });

  it('CA-4 : le refus du serveur est affiché avec sa règle', async () => {
    router(SUIVI, () => new ApiError('CONFLICT', [{ rule: 'relance-deja-envoyee' }]));
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    await userEvent.click(await screen.findByRole('button', { name: 'Relancer Alice Martin' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('déjà été relancé aujourd’hui');
  });

  it('CA-3 : la ligne sans évaluateur n’offre aucune relance', async () => {
    router({
      ...SUIVI,
      parEvaluateur: [groupe({ id: null, nom: null }), groupe()],
    });
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    expect(await screen.findByRole('rowheader', { name: 'Sans évaluateur' })).toBeInTheDocument();
    // Il n'y a personne à relancer : on dit quoi faire à la place.
    expect(screen.getByText('À reconfier sur le dossier')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Relancer/ })).toHaveLength(1);
  });

  it('CA-6 : une campagne close fige ses chiffres et ne compte plus de jours', async () => {
    router({
      ...SUIVI,
      campagne: { ...SUIVI.campagne, statut: 'CLOTUREE' },
      synthese: {
        ...SUIVI.synthese,
        joursRestants: null,
        parStatut: { ...SUIVI.synthese.parStatut, A_FAIRE: 0, NON_REALISEE: 4 },
      },
    });
    render(<SuiviDeCampagne campagneId="cmp-1" />);

    expect(await screen.findByText('Campagne clôturée — chiffres définitifs')).toBeInTheDocument();
    expect(screen.queryByText('Jours restants')).not.toBeInTheDocument();
    expect(screen.getByText('Non réalisée : 4')).toBeInTheDocument();
    // Plus rien à relancer sur une campagne close.
    expect(screen.getByRole('button', { name: 'Relancer Alice Martin' })).toBeDisabled();
  });

  it('respecte les invariants d’accessibilité', async () => {
    router(SUIVI);
    const { container } = render(<SuiviDeCampagne campagneId="cmp-1" />);
    await screen.findByText('Entretien annuel 2028');

    await attendreAucuneViolation(container, 'PERF-OVR-001');
  });
});

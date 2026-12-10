import type { LignePlanificationPrime, PlanificationPrime } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { render, screen } from '@/test/render';
import {
  TableauPlanification,
  centimesDepuisSaisie,
  texteDepuisCentimes,
} from './planification-primes';

/**
 * Écran `REW-PLN-001` (HRP-121).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage côté écran : le total
 * face au budget **en direct** (`CA-3`), la justification qui apparaît quand
 * l'écart dépasse le seuil (`CA-2`), le signalement sans évaluation (`CA-6`)
 * et la lecture seule après soumission (`CA-8`).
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

function ligne(surcharge: Partial<LignePlanificationPrime>): LignePlanificationPrime {
  return {
    employeId: 'e-1',
    employeNom: 'Inès Morel',
    poste: 'Analyste',
    departementId: 'd-1',
    departement: 'Produit',
    recommandationId: null,
    statut: null,
    scoreCentiemes: 400,
    echelleMaximum: 5,
    scorePourCent: 8_000,
    baseCentimes: 4_800_000,
    montantSuggereCentimes: 576_000,
    suggestionFigee: false,
    motifSansSuggestion: null,
    montantCentimes: null,
    justification: null,
    seuilJustification: 2_000,
    modifiable: true,
    ...surcharge,
  };
}

function plan(surcharge: Partial<PlanificationPrime> = {}): PlanificationPrime {
  return {
    campagneId: 'c-1',
    campagneNom: 'Revue 2027',
    exercice: 2027,
    devise: 'EUR',
    modifiable: true,
    soumise: false,
    enveloppe: {
      departementId: 'd-1',
      departement: 'Produit',
      exercice: 2027,
      alloueCentimes: 800_000,
      plafondCentimes: 800_000,
      disponibleCentimes: 800_000,
      perimetre: ['d-1'],
    },
    lignes: [
      ligne({}),
      ligne({
        employeId: 'e-2',
        employeNom: 'Karim Ben Salah',
        scorePourCent: null,
        montantSuggereCentimes: null,
        baseCentimes: 3_600_000,
        motifSansSuggestion: 'SANS_SCORE',
      }),
    ],
    totaux: {
      totalRecommandeCentimes: 0,
      totalDansEnveloppeCentimes: 0,
      lignesSaisies: 0,
      lignes: 2,
      resteCentimes: 800_000,
      horsEnveloppe: false,
      justificationsManquantes: [],
    },
    ...surcharge,
  };
}

describe('saisie d’un montant', () => {
  it('se lit en centimes entiers, sans flottant', () => {
    expect(centimesDepuisSaisie('1 200,5')).toBe(120_050);
    expect(centimesDepuisSaisie('5760')).toBe(576_000);
    expect(centimesDepuisSaisie('0,07')).toBe(7);
    expect(centimesDepuisSaisie('')).toBeNull();
    expect(centimesDepuisSaisie('12,345')).toBe('invalide');
    expect(centimesDepuisSaisie('-3')).toBe('invalide');
  });

  it('se réécrit à l’identique', () => {
    expect(texteDepuisCentimes(120_050)).toBe('1200,50');
    expect(texteDepuisCentimes(576_000)).toBe('5760');
  });
});

describe('TableauPlanification — REW-PLN-001', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('CA-1, CA-6 — chaque collaborateur, et celui sans évaluation est signalé par un mot', async () => {
    apiFetch.mockResolvedValueOnce(plan());
    const { container } = render(<TableauPlanification campagneId="c-1" />);

    expect(await screen.findByText('Inès Morel')).toBeInTheDocument();
    expect(screen.getByText('Karim Ben Salah')).toBeInTheDocument();
    expect(screen.getByText(/Sans évaluation finalisée/)).toBeInTheDocument();
    attendreAucuneViolation(container, 'REW-PLN-001');
  });

  it('CA-3 — le total et le reste suivent la frappe ; CA-4 — le dépassement est dit', async () => {
    apiFetch.mockResolvedValueOnce(plan());
    const utilisateur = userEvent.setup();
    render(<TableauPlanification campagneId="c-1" />);

    const champ = await screen.findByLabelText('Montant recommandé pour Inès Morel');
    await utilisateur.type(champ, '9000');

    expect(screen.getByText(/hors enveloppe/)).toBeInTheDocument();
    expect(screen.getByText(/Le total dépasse l’enveloppe disponible/)).toBeInTheDocument();
    // La soumission reste offerte : le blocage est à l'approbation.
    expect(screen.getByRole('button', { name: 'Soumettre les recommandations' })).toBeEnabled();
  });

  it('CA-2 — au-delà du seuil, la justification apparaît ; en deçà, non', async () => {
    apiFetch.mockResolvedValueOnce(plan());
    const utilisateur = userEvent.setup();
    render(<TableauPlanification campagneId="c-1" />);

    const champ = await screen.findByLabelText('Montant recommandé pour Inès Morel');
    await utilisateur.type(champ, '6000');
    expect(screen.queryByLabelText('Justification pour Inès Morel')).not.toBeInTheDocument();

    await utilisateur.clear(champ);
    await utilisateur.type(champ, '7000');
    expect(screen.getByLabelText('Justification pour Inès Morel')).toBeInTheDocument();
  });

  it('CA-7 — la perte de focus enregistre la seule ligne touchée', async () => {
    apiFetch.mockResolvedValueOnce(plan());
    apiFetch.mockResolvedValueOnce(ligne({ montantCentimes: 600_000, statut: 'BROUILLON' }));
    const utilisateur = userEvent.setup();
    render(<TableauPlanification campagneId="c-1" />);

    const champ = await screen.findByLabelText('Montant recommandé pour Inès Morel');
    await utilisateur.type(champ, '6000');
    await utilisateur.tab();

    expect(apiFetch).toHaveBeenLastCalledWith('/primes/campagnes/c-1/equipe/e-1', {
      method: 'PUT',
      body: { montantCentimes: 600_000, justification: null },
    });
  });

  it('CA-8 — soumise, la planification est en lecture seule et sans bouton', async () => {
    apiFetch.mockResolvedValueOnce(
      plan({
        soumise: true,
        modifiable: false,
        lignes: [ligne({ statut: 'RECOMMANDEE', montantCentimes: 576_000, modifiable: false })],
      }),
    );
    render(<TableauPlanification campagneId="c-1" />);

    expect(await screen.findByText(/a été soumise/)).toBeInTheDocument();
    expect(screen.getByLabelText('Montant recommandé pour Inès Morel')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Soumettre les recommandations' })).toBeNull();
  });
});

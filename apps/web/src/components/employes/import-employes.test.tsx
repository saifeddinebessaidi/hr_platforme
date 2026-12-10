import type { RapportImport } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { ImportEmployes } from './import-employes';
import { render, screen } from '@/test/render';

/**
 * Écran d'import (HRP-047).
 *
 * Ce qui se vérifie ici est la traduction de `TST-030` en interface : tant
 * qu'une erreur subsiste, **le bouton d'import n'existe pas**. L'écran ne
 * valide rien lui-même — il montre ce que le serveur a répondu.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const SANS_ERREUR: RapportImport = {
  lues: 2,
  valides: 2,
  erreurs: [],
  conflits: [],
  referencesInconnues: [],
};

const AVEC_ERREUR: RapportImport = {
  lues: 2,
  valides: 1,
  erreurs: [{ ligne: 3, champ: 'emailPro', regle: 'import-valeur-invalide', valeur: 'x' }],
  conflits: [],
  referencesInconnues: [],
};

function router(rapport: RapportImport): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/imports/employes/analyse')
      return Promise.resolve({
        rapport,
        entetes: ['matricule', 'prenom', 'nom', 'email'],
        correspondance: { matricule: 0, prenom: 1, nom: 2, emailPro: 3 },
      });
    if (chemin === '/imports/employes')
      return Promise.resolve({ crees: 2, invitations: 0, conflitsTraites: 0 });
    return Promise.resolve({ correspondance: {}, enregistreeLe: null });
  });
}

/** Dépose un fichier et lance l'analyse. */
async function analyser(): Promise<void> {
  render(<ImportEmployes />);

  const fichier = new File(['matricule;prenom\nE-001;Amina'], 'employes.csv', {
    type: 'text/csv',
  });
  await userEvent.upload(screen.getByLabelText('Fichier CSV'), fichier);
  await userEvent.click(screen.getByRole('button', { name: 'Analyser le fichier' }));
}

describe('ImportEmployes', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('montre le rapport et propose l’import quand le fichier est valide', async () => {
    router(SANS_ERREUR);
    await analyser();

    expect(await screen.findByText(/2 lignes lues/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Importer 2 employés' })).toBeInTheDocument();
  });

  it('ne propose **pas** l’import tant qu’une erreur subsiste (TST-030)', async () => {
    router(AVEC_ERREUR);
    await analyser();

    expect(await screen.findByText(/Ligne 3/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Importer/ })).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('rien ne sera importé');
  });

  it('nomme la ligne, la colonne et la nature de l’erreur (CA-1)', async () => {
    router(AVEC_ERREUR);
    await analyser();

    expect(await screen.findByText(/colonne « emailPro » : valeur invalide/)).toBeInTheDocument();
  });

  it('propose la correspondance des colonnes, pré-remplie (CA-5)', async () => {
    router(SANS_ERREUR);
    await analyser();

    const matricule = (await screen.findByLabelText(/^Matricule/)) as HTMLSelectElement;
    expect(matricule.value).toBe('0');
  });

  it('envoie la correspondance corrigée à la revalidation', async () => {
    router(SANS_ERREUR);
    await analyser();

    await userEvent.selectOptions(await screen.findByLabelText(/^Prénom/), '2');
    await userEvent.click(screen.getByRole('button', { name: /Revalider/ }));

    const dernier = apiFetch.mock.calls.filter(([c]) => c === '/imports/employes/analyse').pop();
    expect(dernier?.[1].body.correspondance).toMatchObject({ prenom: 2 });
  });

  it('retient la correspondance sur demande', async () => {
    router(SANS_ERREUR);
    await analyser();

    await userEvent.click(await screen.findByRole('button', { name: /Retenir/ }));

    const appel = apiFetch.mock.calls.find(([c]) => c === '/imports/employes/correspondance');
    expect(appel?.[1].method).toBe('PUT');
  });

  it('annonce le résultat une fois l’import confirmé', async () => {
    router(SANS_ERREUR);
    await analyser();

    await userEvent.click(await screen.findByRole('button', { name: 'Importer 2 employés' }));

    expect(await screen.findByRole('status')).toHaveTextContent('2 employés importés');
  });
});

import { PERMISSIONS, SCOPES, type ContexteUtilisateur, type ModeleFiche } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { EditeurGrilles } from './editeur-grille';
import { render, screen, within } from '@/test/render';

/**
 * Écran `PERF-TPL-001` (HRP-077).
 *
 * Quatre choses s'y vérifient : le total en direct avec l'écart (`CA-1`),
 * l'aperçu tel que le manager le verra (`CA-2`, `CA-4`), la lecture seule
 * dans ses **deux** causes (`CA-3`, `CA-6`), et le réordonnancement au
 * clavier (`CA-5`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const GRILLE: ModeleFiche = {
  id: 'm-1',
  nom: 'Entretien annuel',
  description: null,
  statut: 'BROUILLON',
  version: 1,
  parentId: null,
  echelle: { minimum: 1, maximum: 3, pas: 'ENTIER', libelles: { '2': 'Insuffisant' } },
  criteres: [
    {
      id: 'c-1',
      libelle: 'Qualité du travail',
      consigne: 'Ce qu’est un 3 et ce qu’est un 5.',
      ponderation: 6000,
      ordre: 0,
      obligatoire: true,
      exclusionAutorisee: false,
    },
    {
      id: 'c-2',
      libelle: 'Autonomie',
      consigne: null,
      ponderation: 3000,
      ordre: 1,
      obligatoire: true,
      exclusionAutorisee: false,
    },
  ],
  utilise: false,
  campagnesBloquantes: [],
  creeLe: '2027-01-01T08:00:00.000Z',
};

function contexte(permissions: readonly string[]): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['hr_manager'],
    permissions: Object.fromEntries(
      permissions.map((permission) => [permission, SCOPES.ENTREPRISE]),
    ) as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

function router(grilles: ModeleFiche[], droits: readonly string[]): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    if (chemin === '/performance/modeles') return Promise.resolve(grilles);
    return Promise.resolve({});
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <EditeurGrilles />
    </FournisseurContexte>,
  );
}

const CONFIGURER = [
  PERMISSIONS.PERFORMANCE_MODELE_CONSULTER,
  PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER,
];
const LIRE = [PERMISSIONS.PERFORMANCE_MODELE_CONSULTER];

beforeEach(() => {
  apiFetch.mockReset();
});

describe('EditeurGrilles — CA-1 : le total en direct', () => {
  it('affiche le total et ce qu’il manque', async () => {
    router([GRILLE], CONFIGURER);
    rendre();

    // 60 % + 30 % = 90 % : il manque 10 %.
    expect(await screen.findByText(/Total des pondérations/)).toHaveTextContent(
      'Total des pondérations : 90.00 % — il manque 10.00 %',
    );
  });

  it('recalcule à la frappe', async () => {
    const utilisateur = userEvent.setup();
    router([GRILLE], CONFIGURER);
    rendre();

    const ponderations = await screen.findAllByLabelText(/Pondération/);
    await utilisateur.clear(ponderations[0] as HTMLElement);
    await utilisateur.type(ponderations[0] as HTMLElement, '70');

    expect(screen.getByText(/Total des pondérations/)).toHaveTextContent(
      '100.00 % — la grille est complète',
    );
  });
});

describe('EditeurGrilles — CA-2 et CA-4 : l’aperçu', () => {
  it('montre la grille avec ses consignes et ses paliers nommés', async () => {
    const utilisateur = userEvent.setup();
    router([GRILLE], CONFIGURER);
    rendre();

    await utilisateur.click(await screen.findByRole('button', { name: 'Aperçu' }));

    const apercu = screen.getByRole('region', {
      name: /Aperçu — la grille telle que le manager la verra/,
    });

    // La consigne se lit **avant** la note, pas en infobulle.
    expect(within(apercu).getByText('Ce qu’est un 3 et ce qu’est un 5.')).toBeInTheDocument();
    // `CA-4` — le palier porte son nom, sur chacun des deux critères : c'est
    // la grille entière que le manager verra, pas un échantillon.
    expect(within(apercu).getAllByText(/Insuffisant/)).toHaveLength(2);
  });

  it('rend l’aperçu non saisissable', async () => {
    const utilisateur = userEvent.setup();
    router([GRILLE], CONFIGURER);
    rendre();

    await utilisateur.click(await screen.findByRole('button', { name: 'Aperçu' }));

    for (const bouton of screen.getAllByRole('radio')) {
      expect(bouton).toBeDisabled();
    }
  });
});

describe('EditeurGrilles — CA-3 et CA-6 : la lecture seule', () => {
  it('ferme les champs d’une grille en service et propose une version — CA-3', async () => {
    router(
      [
        {
          ...GRILLE,
          statut: 'PUBLIE',
          utilise: true,
          campagnesBloquantes: [{ id: 'c-1', nom: 'Entretiens 2027', statut: 'LANCEE' }],
        },
      ],
      CONFIGURER,
    );
    rendre();

    expect(await screen.findByLabelText(/Nom de la grille/)).toHaveAttribute('readonly');
    // `HRP-080`, `CA-2` — la campagne est nommée, pas seulement évoquée.
    expect(screen.getByText(/sert la campagne Entretiens 2027/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Créer une nouvelle version' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
  });

  it('ferme les champs sans le droit de configurer, **sans** proposer d’issue — CA-6', async () => {
    router([GRILLE], LIRE);
    rendre();

    expect(await screen.findByLabelText(/Nom de la grille/)).toHaveAttribute('readonly');
    expect(screen.getByText(/sans pouvoir la modifier/)).toBeInTheDocument();
    // Dire qu'une porte existe quand on ne peut pas l'ouvrir n'aide personne.
    expect(screen.queryByRole('button', { name: 'Dupliquer' })).not.toBeInTheDocument();
  });

  it('laisse l’aperçu ouvert à qui ne peut que lire', async () => {
    router([GRILLE], LIRE);
    rendre();

    expect(await screen.findByRole('button', { name: 'Aperçu' })).toBeInTheDocument();
  });
});

describe('EditeurGrilles — CA-5 : le réordonnancement', () => {
  it('se fait au clavier, par deux boutons', async () => {
    const utilisateur = userEvent.setup();
    router([GRILLE], CONFIGURER);
    rendre();

    // Un glisser-déposer sans équivalent clavier serait inutilisable pour qui
    // n'a pas de souris (`HRP-054`).
    await utilisateur.click(await screen.findByRole('button', { name: /Descendre Qualité/ }));

    const libelles = screen.getAllByLabelText(/Libellé du critère/);
    expect((libelles[0] as HTMLInputElement).value).toBe('Autonomie');
    expect((libelles[1] as HTMLInputElement).value).toBe('Qualité du travail');
  });

  it('envoie l’ordre au serveur, pas seulement la position affichée', async () => {
    const utilisateur = userEvent.setup();
    router([GRILLE], CONFIGURER);
    rendre();

    await utilisateur.click(await screen.findByRole('button', { name: /Descendre Qualité/ }));
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer' }));

    const appel = apiFetch.mock.calls.find(
      (args) => args[0] === '/performance/modeles/m-1' && args[1]?.method === 'PATCH',
    );
    const criteres = (appel?.[1] as { body: { criteres: { libelle: string; ordre: number }[] } })
      .body.criteres;

    expect(criteres.map((critere) => [critere.libelle, critere.ordre])).toEqual([
      ['Autonomie', 0],
      ['Qualité du travail', 1],
    ]);
  });
});

describe('EditeurGrilles — les refus', () => {
  it('reprend le total obtenu dans le message', async () => {
    const utilisateur = userEvent.setup();
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');

    apiFetch.mockImplementation((chemin: string, appel?: { method?: string }) => {
      if (chemin === '/moi/contexte') return Promise.resolve(contexte(CONFIGURER));
      if (chemin === '/performance/modeles') return Promise.resolve([GRILLE]);
      if (appel?.method === 'POST') {
        return Promise.reject(
          new ApiError('VALIDATION_FAILED', 'refus', 422, [
            { field: 'criteres', rule: 'ponderations-hors-cent', params: { total: 9000 } },
          ]),
        );
      }
      return Promise.resolve({});
    });
    rendre();

    await utilisateur.click(await screen.findByRole('button', { name: 'Publier' }));

    // « Le total ne fait pas 100 % » ferait recompter à la main une grille de
    // douze critères.
    expect(await screen.findByRole('alert')).toHaveTextContent(/90.00 % au lieu de 100 %/);
  });
});

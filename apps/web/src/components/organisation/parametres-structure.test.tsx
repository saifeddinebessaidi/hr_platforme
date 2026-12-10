import { PERMISSIONS, SCOPES, type ContexteUtilisateur } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { ParametresStructure } from './parametres-structure';
import { render, screen, waitFor, within } from '@/test/render';

/**
 * Écran `CFG-SET-001` — paramètres de l'entreprise (HRP-034).
 *
 * Ce qui se vérifie ici n'est pas que l'écran affiche, mais qu'il **dit ce
 * qu'il fait** : une lecture seule annoncée plutôt que des boutons disparus,
 * un enfant qui paraît sous son parent sans recharger, et un archivage qui
 * annonce ce que le département porte avant qu'on confirme.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

function contexte(permissions: Record<string, string>): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['tenant_admin'],
    permissions: permissions as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

const LECTEUR = contexte({
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: SCOPES.ENTREPRISE,
});

const CONFIGURATEUR = contexte({
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER]: SCOPES.ENTREPRISE,
});

const SITE = {
  id: 's-1',
  code: 'TUNIS',
  nom: 'Siège de Tunis',
  pays: 'TN',
  ville: 'Tunis',
  fuseau: 'Africa/Tunis',
  calendrierJoursFeries: null,
  statut: 'ACTIVE' as const,
};

const DIRECTION = {
  id: 'd-1',
  code: 'DIR',
  nom: 'Direction',
  parentId: null,
  responsableEmployeId: null,
  statut: 'ACTIVE' as const,
};

const TECHNIQUE = {
  id: 'd-2',
  code: 'TECH',
  nom: 'Technique',
  parentId: 'd-1',
  responsableEmployeId: null,
  statut: 'ACTIVE' as const,
};

/** Répond selon le chemin appelé, et enregistre les écritures. */
function router(donnees: {
  sites?: unknown[];
  departements?: unknown[][];
  grades?: unknown[];
  effectif?: unknown;
}): void {
  let appelDepartements = 0;

  apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
    if (chemin === '/moi/contexte') return Promise.resolve(CONFIGURATEUR);
    if (options?.method && options.method !== 'GET') return Promise.resolve({});

    if (chemin.startsWith('/sites')) return Promise.resolve(donnees.sites ?? []);
    if (chemin.startsWith('/grades')) return Promise.resolve(donnees.grades ?? []);
    if (chemin.includes('/effectif')) return Promise.resolve(donnees.effectif ?? {});
    if (chemin.startsWith('/departements')) {
      const lots = donnees.departements ?? [[]];
      const lot = lots[Math.min(appelDepartements, lots.length - 1)] ?? [];
      appelDepartements += 1;
      return Promise.resolve(lot);
    }
    return Promise.resolve([]);
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <ParametresStructure />
    </FournisseurContexte>,
  );
}

describe('ParametresStructure', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  // -------------------------------------------------------------------------
  // CA-4 — lecture seule
  // -------------------------------------------------------------------------

  it('annonce la lecture seule et n’offre aucune action — CA-4', async () => {
    apiFetch.mockImplementation((chemin: string) =>
      chemin === '/moi/contexte' ? Promise.resolve(LECTEUR) : Promise.resolve([SITE]),
    );

    rendre();

    expect(await screen.findByRole('note')).toHaveTextContent(/lecture seule/i);
    await screen.findByText('Siège de Tunis');

    expect(screen.queryByRole('button', { name: /Ajouter un site/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Modifier$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Archiver$/ })).not.toBeInTheDocument();
  });

  it('offre les actions à qui peut configurer', async () => {
    router({ sites: [SITE] });
    rendre();

    expect(await screen.findByRole('button', { name: /Ajouter un site/i })).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Onglets et filtre d'archives — CA-2
  // -------------------------------------------------------------------------

  it('demande les archivés seulement quand on les réclame — CA-2', async () => {
    router({ sites: [SITE] });
    rendre();

    await screen.findByText('Siège de Tunis');
    expect(apiFetch).toHaveBeenCalledWith('/sites', expect.anything());

    await userEvent.click(screen.getByRole('checkbox', { name: /archivés/i }));

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/sites?inclureArchives=true', expect.anything()),
    );
  });

  it('bascule d’un onglet à l’autre', async () => {
    router({ sites: [SITE], departements: [[DIRECTION]] });
    rendre();

    await screen.findByText('Siège de Tunis');

    await userEvent.click(screen.getByRole('tab', { name: 'Départements' }));

    expect(await screen.findByRole('tree')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Départements' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  // -------------------------------------------------------------------------
  // CA-1 — l'enfant paraît sous son parent
  // -------------------------------------------------------------------------

  it('fait paraître l’enfant sous son parent sans recharger l’écran — CA-1', async () => {
    // Le premier chargement ne connaît que la Direction ; après la création,
    // la liste est rejouée au serveur et rend les deux.
    router({ departements: [[DIRECTION], [DIRECTION, TECHNIQUE]] });
    rendre();

    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));
    await screen.findByRole('treeitem', { name: /Direction/ });

    await userEvent.click(screen.getByRole('button', { name: /Ajouter un département/i }));
    await userEvent.type(screen.getByLabelText(/^Code/), 'TECH');
    await userEvent.type(screen.getByLabelText(/^Nom/), 'Technique');
    await userEvent.selectOptions(screen.getByLabelText(/parent/i), 'd-1');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

    const enfant = await screen.findByRole('treeitem', { name: /Technique/ });
    expect(enfant).toHaveAttribute('aria-level', '2');

    expect(apiFetch).toHaveBeenCalledWith('/departements', {
      method: 'POST',
      body: { code: 'TECH', nom: 'Technique', parentId: 'd-1' },
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'avertissement d'archivage
  // -------------------------------------------------------------------------

  it('annonce ce que le département porte avant de confirmer l’archivage — CA-3', async () => {
    router({
      departements: [[DIRECTION, TECHNIQUE]],
      effectif: { employes: 14, sousDepartements: 1 },
    });
    rendre();

    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));

    const direction = await screen.findByRole('treeitem', { name: /Direction/ });
    await userEvent.click(within(direction).getByRole('button', { name: 'Archiver' }));

    const dialogue = await screen.findByRole('dialog');
    await waitFor(() => expect(dialogue).toHaveTextContent(/14 employé/));
    expect(dialogue).toHaveTextContent(/1 sous-département/);
  });

  // -------------------------------------------------------------------------
  // Refus serveur dits en français
  // -------------------------------------------------------------------------

  it('traduit le refus de boucle plutôt que d’annoncer un conflit', async () => {
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');

    apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
      if (chemin === '/moi/contexte') return Promise.resolve(CONFIGURATEUR);
      if (options?.method === 'PATCH') {
        return Promise.reject(
          new ApiError('CONFLICT', 'cycle', 409, [
            { field: 'parentId', rule: 'departement-boucle' },
          ]),
        );
      }
      return Promise.resolve([DIRECTION, TECHNIQUE]);
    });

    rendre();

    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));
    const direction = await screen.findByRole('treeitem', { name: /Direction/ });

    await userEvent.click(within(direction).getByRole('button', { name: 'Modifier' }));
    await userEvent.selectOptions(screen.getByLabelText(/parent/i), 'd-2');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/refermerait la hiérarchie/i);
  });

  // -------------------------------------------------------------------------
  // Fourchette salariale
  // -------------------------------------------------------------------------

  it('ne montre ni ne propose la fourchette sans le droit de lire un salaire', async () => {
    router({
      grades: [
        {
          id: 'g-1',
          code: 'G4',
          nom: 'Senior',
          niveau: 4,
          salaireMin: null,
          salaireMax: null,
          statut: 'ACTIVE',
        },
      ],
    });
    rendre();

    await userEvent.click(await screen.findByRole('tab', { name: 'Grades' }));
    await screen.findByText('Senior');

    expect(screen.queryByRole('columnheader', { name: /fourchette/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Ajouter un grade/i }));
    expect(screen.queryByLabelText(/Salaire minimum/i)).not.toBeInTheDocument();
  });
});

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
 * trois niveaux qui se suivent et des noms sans doublon, et un archivage qui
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

const TECH = { id: 'd-1', code: 'DEP-001', nom: 'Tech', statut: 'ACTIVE' as const };
const RH = { id: 'd-2', code: 'DEP-002', nom: 'Ressources humaines', statut: 'ACTIVE' as const };
const DEV = {
  id: 'q-1',
  code: 'EQU-001',
  nom: 'Développement',
  departementId: 'd-1',
  statut: 'ACTIVE' as const,
};
const PAIE = { ...DEV, id: 'q-2', code: 'EQU-002', nom: 'Paie', departementId: 'd-2' };
const DEVELOPPEUR = {
  id: 'r-1',
  code: 'ROL-001',
  nom: 'Développeur',
  equipeId: 'q-1',
  statut: 'ACTIVE' as const,
};

/** Répond selon le chemin appelé ; une création rejoint la liste rendue ensuite. */
function router(
  donnees: Partial<
    Record<'sites' | 'departements' | 'equipes' | 'roles-rh' | 'grades', object[]>
  > & {
    effectif?: unknown;
  },
): void {
  const { effectif, ...listes } = donnees;
  const base: Record<string, object[]> = Object.fromEntries(
    Object.entries(listes).map(([cle, lignes]) => [cle, [...(lignes ?? [])]]),
  );

  apiFetch.mockImplementation((chemin: string, options?: { method?: string; body?: object }) => {
    if (chemin === '/moi/contexte') return Promise.resolve(CONFIGURATEUR);
    if (chemin.includes('/effectif')) return Promise.resolve(effectif ?? {});
    const ressource = /^\/([a-z-]+)/.exec(chemin)?.[1] ?? '';
    if (options?.method === 'POST') {
      const cree = { id: 'nouveau', code: 'X-001', statut: 'ACTIVE', ...options.body };
      (base[ressource] ??= []).push(cree);
      return Promise.resolve(cree);
    }
    if (options?.method && options.method !== 'GET') return Promise.resolve({});
    return Promise.resolve([...(base[ressource] ?? [])]);
  });
}

/** Une des trois colonnes, retrouvée par son titre. */
const colonne = (nom: string): Promise<HTMLElement> => screen.findByRole('region', { name: nom });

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
    router({ sites: [SITE], departements: [TECH] });
    rendre();

    await screen.findByText('Siège de Tunis');

    await userEvent.click(screen.getByRole('tab', { name: 'Départements' }));

    expect(await colonne('Équipes')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Départements' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  // -------------------------------------------------------------------------
  // Département → Équipe → Rôle RH
  // -------------------------------------------------------------------------

  it('n’affiche que les équipes et les rôles de la ligne choisie', async () => {
    router({ departements: [TECH, RH], equipes: [DEV, PAIE], 'roles-rh': [DEVELOPPEUR] });
    rendre();
    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));

    const equipes = await colonne('Équipes');
    expect(within(equipes).getByText('Développement')).toBeInTheDocument();
    expect(within(await colonne('Rôles RH')).getByText('Développeur')).toBeInTheDocument();

    await userEvent.click(
      within(await colonne('Départements')).getByRole('button', { name: /Ressources humaines/ }),
    );

    expect(within(equipes).getByText('Paie')).toBeInTheDocument();
    expect(within(equipes).queryByText('Développement')).not.toBeInTheDocument();
  });

  it('ajoute une équipe au département choisi, sans demander de code', async () => {
    router({ departements: [TECH] });
    rendre();
    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));

    const equipes = await colonne('Équipes');
    await userEvent.selectOptions(
      within(equipes).getByLabelText('Ajouter une équipe'),
      '+ Une autre équipe…',
    );
    await userEvent.type(within(equipes).getByLabelText('Ajouter une équipe'), 'Cellule Mobile');
    await userEvent.click(within(equipes).getByRole('button', { name: 'Ajouter' }));

    expect(await within(equipes).findByText('Cellule Mobile')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/equipes', {
      method: 'POST',
      body: { nom: 'Cellule Mobile', departementId: 'd-1' },
    });
  });

  it('refuse un nom déjà pris, casse et accents indifférents, sans appeler le serveur', async () => {
    router({ departements: [{ ...TECH, nom: 'Marketing' }, RH] });
    rendre();
    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));

    const departements = await colonne('Départements');
    // Ce qui existe n'est plus proposé ; le reste du catalogue, si.
    expect(within(departements).getByRole('option', { name: 'Produit' })).toBeInTheDocument();
    expect(
      within(departements).queryByRole('option', { name: 'Marketing' }),
    ).not.toBeInTheDocument();

    await userEvent.selectOptions(
      within(departements).getByLabelText('Ajouter un département'),
      '+ Un autre département…',
    );
    await userEvent.type(
      within(departements).getByLabelText('Ajouter un département'),
      ' MARKÉTING {Enter}',
    );

    expect(await within(departements).findByRole('alert')).toHaveTextContent(
      '« Marketing » existe déjà.',
    );
    expect(apiFetch.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'avertissement d'archivage
  // -------------------------------------------------------------------------

  it('annonce ce que le département porte avant de confirmer l’archivage — CA-3', async () => {
    router({ departements: [TECH], effectif: { employes: 14, equipes: 2 } });
    rendre();
    await userEvent.click(await screen.findByRole('tab', { name: 'Départements' }));

    await userEvent.click(
      within(await colonne('Départements')).getByRole('button', { name: /Archiver/ }),
    );

    const dialogue = await screen.findByRole('dialog');
    await waitFor(() => expect(dialogue).toHaveTextContent(/14 employé/));
    expect(dialogue).toHaveTextContent(/2 équipe/);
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

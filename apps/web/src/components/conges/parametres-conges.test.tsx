import { PERMISSIONS, SCOPES, type ContexteUtilisateur } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import type * as ClientApi from '@/lib/api';
import { ParametresConges } from './parametres-conges';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `CFG-LEA-001` — paramètres des congés (HRP-057).
 *
 * Ce qui se vérifie ici n'est pas que l'écran affiche, mais qu'il **dit ce
 * qu'il fait** : une lecture seule annoncée plutôt que des boutons disparus
 * (`CA-5`), et surtout qu'**aucune règle ne s'enregistre sans que l'impact
 * ait été demandé au serveur** (`CA-1`) — le bouton de confirmation n'existe
 * pas avant l'aperçu.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

function contexte(permissions: Record<string, string>): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['hr_manager'],
    permissions: permissions as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

const LECTEUR = contexte({ [PERMISSIONS.CONGES_POLITIQUE_CONSULTER]: SCOPES.ENTREPRISE });

const CONFIGURATEUR = contexte({
  [PERMISSIONS.CONGES_POLITIQUE_CONSULTER]: SCOPES.ENTREPRISE,
  [PERMISSIONS.CONGES_POLITIQUE_CONFIGURER]: SCOPES.ENTREPRISE,
});

const CONGE_PAYE = {
  id: 't-cp',
  code: 'CP',
  libelle: 'Congé payé',
  couleur: '#2e7d32',
  decompteLeSolde: true,
  justificatifRequis: false,
  visibleDesCollegues: true,
  reportable: true,
  plafondReportDemiJournees: 10,
  modeDecompte: 'OUVRE' as const,
  statut: 'ACTIVE' as const,
};

const CALENDRIER = {
  id: 'c-1',
  code: 'TN',
  nom: 'Tunisie',
  pays: 'TN',
  statut: 'ACTIVE' as const,
  jours: [{ id: 'j-1', date: '2026-01-01', libelle: "Jour de l'An", chome: true }],
};

const APERCU = {
  employesConcernes: 12,
  droitMoyenAvantCentiemes: 4000,
  droitMoyenApresCentiemes: 4400,
  variationMoyenneCentiemes: 400,
  employesImpactes: 12,
  supplante: [],
  supplanteePar: [{ cible: 'GRADE' as const, cibleId: 'g-1', libelle: 'Cadre' }],
  remplaceUneVersionDuMemeJour: false,
};

/** Répond selon le chemin appelé, et enregistre les écritures. */
function router(utilisateur: ContexteUtilisateur = CONFIGURATEUR): void {
  apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
    if (chemin === '/moi/contexte') return Promise.resolve(utilisateur);
    if (chemin === '/conges/regles/simuler') return Promise.resolve(APERCU);
    if (options?.method && options.method !== 'GET') return Promise.resolve({});

    if (chemin.startsWith('/conges/types')) return Promise.resolve([CONGE_PAYE]);
    if (chemin.startsWith('/conges/regles')) return Promise.resolve([]);
    if (chemin.startsWith('/calendriers-feries')) return Promise.resolve([CALENDRIER]);
    return Promise.resolve([]);
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <ParametresConges />
    </FournisseurContexte>,
  );
}

const allerA = async (onglet: RegExp): Promise<void> => {
  await userEvent.click(await screen.findByRole('tab', { name: onglet }));
};

describe('ParametresConges', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  // -------------------------------------------------------------------------
  // CA-5 — lecture seule
  // -------------------------------------------------------------------------

  it('annonce la lecture seule et n’offre aucune action — CA-5', async () => {
    router(LECTEUR);
    rendre();

    expect(await screen.findByRole('note')).toHaveTextContent(/lecture seule/i);
    await screen.findByText('Congé payé');

    expect(screen.queryByRole('button', { name: /Ajouter un type/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Modifier$/ })).not.toBeInTheDocument();
  });

  it('offre les actions à qui peut configurer', async () => {
    router();
    rendre();

    expect(await screen.findByRole('button', { name: /Ajouter un type/i })).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-6 — aperçu d'impact
  // -------------------------------------------------------------------------

  it('n’offre « Confirmer » qu’après l’aperçu d’impact — CA-1', async () => {
    router();
    rendre();

    await allerA(/Acquisition/);
    await userEvent.click(await screen.findByRole('button', { name: /Nouvelle version/i }));

    // Avant l'aperçu, confirmer n'existe pas : un aperçu qu'on peut sauter
    // n'est pas un aperçu.
    expect(screen.queryByRole('button', { name: /^Confirmer$/ })).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/Jours par an/i), '22');
    await userEvent.click(screen.getByRole('button', { name: /Voir l’impact|Voir l'impact/i }));

    const apercu = await screen.findByRole('status');
    expect(apercu).toHaveTextContent(/12 employé\(s\) en poste/);
    expect(apercu).toHaveTextContent(/\+2 jour/);
    // `CA-6` — l'arbitrage nomme la règle qui l'emportera.
    expect(apercu).toHaveTextContent(/règle plus spécifique.*Cadre/i);

    expect(await screen.findByRole('button', { name: /^Confirmer$/ })).toBeInTheDocument();
  });

  it('n’écrit la version qu’à la confirmation — CA-2', async () => {
    router();
    rendre();

    await allerA(/Acquisition/);
    await userEvent.click(await screen.findByRole('button', { name: /Nouvelle version/i }));
    await userEvent.type(screen.getByLabelText(/Jours par an/i), '22');
    await userEvent.click(screen.getByRole('button', { name: /Voir l’impact|Voir l'impact/i }));
    await screen.findByRole('status');

    // La simulation n'écrit rien : seule la confirmation appelle `POST
    // /conges/regles`.
    expect(ecritures('/conges/regles')).toHaveLength(0);

    await userEvent.click(await screen.findByRole('button', { name: /^Confirmer$/ }));

    await waitFor(() => {
      expect(ecritures('/conges/regles')).toHaveLength(1);
    });
    expect(ecritures('/conges/regles')[0]?.[1]).toMatchObject({
      body: expect.objectContaining({ valeurDemiJournees: 44, cible: 'TOUS' }),
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — jours fériés
  // -------------------------------------------------------------------------

  it('importe un calendrier national puis laisse modifier les jours un à un — CA-3', async () => {
    apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
      if (chemin === '/moi/contexte') return Promise.resolve(CONFIGURATEUR);
      if (chemin.endsWith('/importer')) {
        return Promise.resolve({
          calendrier: {
            ...CALENDRIER,
            jours: [
              ...CALENDRIER.jours,
              { id: 'j-2', date: '2026-03-20', libelle: 'Fête de l’Indépendance', chome: true },
            ],
          },
          joursAjoutes: 1,
          joursRetires: 0,
          joursNonGeneres: ['conges.feries.aidElFitr'],
        });
      }
      if (options?.method && options.method !== 'GET') return Promise.resolve({});
      if (chemin.startsWith('/conges/types')) return Promise.resolve([CONGE_PAYE]);
      if (chemin.startsWith('/calendriers-feries')) return Promise.resolve([CALENDRIER]);
      return Promise.resolve([]);
    });

    rendre();

    await allerA(/Jours fériés/);
    await userEvent.click(await screen.findByRole('button', { name: /Voir les jours/i }));
    await userEvent.click(
      await screen.findByRole('button', { name: /Importer l’année|Importer l'année/i }),
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('Fête de l’Indépendance')).toBeInTheDocument();
    });

    // Les fêtes que le catalogue ne calcule pas sont nommées, pas inventées.
    expect(screen.getByText(/Aïd el-Fitr/)).toBeInTheDocument();

    // Chaque jour reste modifiable : ce sont des lignes ordinaires.
    const libelle = screen.getByDisplayValue('Fête de l’Indépendance');
    await userEvent.clear(libelle);
    await userEvent.type(libelle, 'Indépendance');
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));

    await waitFor(() => {
      expect(ecritures('/calendriers-feries/c-1/jours')).toHaveLength(1);
    });
  });
});

interface AppelApi {
  0: string;
  1?: { method?: string; body?: unknown };
}

/** Les appels d'écriture sur exactement ce chemin. */
function ecritures(chemin: string): AppelApi[] {
  const appels = apiFetch.mock.calls as unknown as AppelApi[];
  return appels.filter(
    (appel) => appel[0] === chemin && appel[1]?.method !== undefined && appel[1].method !== 'GET',
  );
}

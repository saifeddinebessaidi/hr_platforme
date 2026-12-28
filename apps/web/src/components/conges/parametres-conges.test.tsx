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
    router();
    rendre();

    await allerA(/Jours fériés/);
    await userEvent.click(await screen.findByRole('button', { name: /^Modifier$/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Importer l'année/i }));

    await waitFor(() => {
      expect(screen.getByDisplayValue("Fête de l'Indépendance")).toBeInTheDocument();
    });

    // Les fêtes que le catalogue ne calcule pas sont nommées, pas inventées.
    expect(screen.getByText(/Aïd el-Fitr/)).toBeInTheDocument();

    // Chaque jour reste modifiable : ce sont des lignes ordinaires.
    const libelle = screen.getByDisplayValue("Fête de l'Indépendance");
    await userEvent.clear(libelle);
    await userEvent.type(libelle, 'Indépendance');
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));

    await waitFor(() => {
      expect(ecritures('/calendriers-feries/c-1/jours')).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // Un type se règle selon sa nature
  // -------------------------------------------------------------------------

  const choisirType = async (libelle: string): Promise<void> => {
    router();
    rendre();
    await userEvent.click(await screen.findByRole('button', { name: /Ajouter un type/i }));
    await userEvent.selectOptions(screen.getByLabelText(/^Libellé/), libelle);
  };

  const corpsEnvoye = async (): Promise<unknown> => {
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));
    await waitFor(() => {
      expect(ecritures('/conges/types')).toHaveLength(1);
    });
    return ecritures('/conges/types')[0]?.[1]?.body;
  };

  it('demande comment un congé s’acquiert, et rien sur les heures', async () => {
    await choisirType('Congé');

    expect(screen.queryByLabelText(/^Créneau/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Plafond, en jours par an/)).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText(/Comment les droits/), 'FORFAIT_ANNUEL');

    // 21 jours par an, en demi-journées.
    expect(await corpsEnvoye()).toMatchObject({
      nature: 'CONGE',
      acquisition: { mode: 'FORFAIT_ANNUEL', valeurDemiJournees: 42 },
      creneauMinutes: null,
    });
  });

  it('plafonne une maladie en jours par an, sans acquisition', async () => {
    await choisirType('Congé maladie');

    expect(screen.queryByLabelText(/Comment les droits/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Plafond, en jours par an/), '10');

    const corps = await corpsEnvoye();
    expect(corps).toMatchObject({ nature: 'MALADIE', plafondAnnuelDemiJournees: 20 });
    expect(corps).not.toHaveProperty('acquisition');
  });

  it('règle une autorisation en créneaux et en heures par jour', async () => {
    await choisirType('Autorisation');
    await userEvent.selectOptions(screen.getByLabelText(/^Créneau/), '60');

    expect(await corpsEnvoye()).toMatchObject({
      nature: 'AUTORISATION',
      creneauMinutes: 60,
      plafondJournalierMinutes: 120,
      plafondAnnuelDemiJournees: null,
    });
  });

  // -------------------------------------------------------------------------
  // La table des jours fériés
  // -------------------------------------------------------------------------

  const remplirAjout = async (nom: string, debut: string, fin?: string): Promise<void> => {
    await userEvent.type(screen.getByLabelText(/^Nom du jour férié/), nom);
    await userEvent.type(screen.getByLabelText(/^Du/), debut);
    if (fin) await userEvent.type(screen.getByLabelText(/^Au/), fin);
  };

  it('ajoute une fête de plusieurs jours sous un seul nom', async () => {
    router();
    rendre();
    await allerA(/Jours fériés/);
    await userEvent.click(await screen.findByRole('button', { name: /^Modifier$/ }));

    // Un nom sans date ne s'enregistre pas.
    await userEvent.type(screen.getByLabelText(/^Nom du jour férié/), 'x');
    expect(screen.getByRole('button', { name: /^Enregistrer$/ })).toBeDisabled();
    await userEvent.clear(screen.getByLabelText(/^Nom du jour férié/));

    await remplirAjout('Aïd el-Fitr', '2026-03-20', '2026-03-21');
    await userEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));

    await waitFor(() => {
      expect(ecritures('/calendriers-feries/c-1/jours')[0]?.[1]?.body).toEqual({
        jours: [
          { date: '2026-01-01', libelle: "Jour de l'An", chome: true },
          { date: '2026-03-20', libelle: 'Aïd el-Fitr', chome: true },
          { date: '2026-03-21', libelle: 'Aïd el-Fitr', chome: true },
        ],
      });
    });
  });

  it('refuse une date déjà dans la liste', async () => {
    router();
    rendre();
    await allerA(/Jours fériés/);
    await userEvent.click(await screen.findByRole('button', { name: /^Modifier$/ }));
    await remplirAjout('Doublon', '2026-01-01');

    expect(screen.getByText(/est déjà dans la liste/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Enregistrer$/ })).toBeDisabled();
  });

  it('crée le calendrier et ses jours ensemble, sans doublon si les jours échouent', async () => {
    let refuser = true;
    router();
    const base = apiFetch.getMockImplementation() as (
      chemin: string,
      options?: { method?: string },
    ) => Promise<unknown>;
    apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
      if (chemin === '/calendriers-feries' && options?.method === 'POST') {
        return Promise.resolve({ ...CALENDRIER, id: 'c-2', jours: [] });
      }
      if (chemin === '/calendriers-feries/c-2/jours' && refuser) {
        refuser = false;
        return Promise.reject(new Error('panne'));
      }
      return base(chemin, options);
    });
    rendre();
    await allerA(/Jours fériés/);
    await userEvent.click(await screen.findByRole('button', { name: /Ajouter un calendrier/ }));
    await userEvent.selectOptions(await screen.findByLabelText(/^Pays/), 'TN');
    await userEvent.clear(screen.getByLabelText(/^Nom(?! du)/));
    await userEvent.type(screen.getByLabelText(/^Nom(?! du)/), 'Tunisie');

    // La ligne d'ajout remplie compte, même sans cliquer « Ajouter ».
    await remplirAjout('Fête du Travail', '2026-05-01');
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));
    await waitFor(() => {
      expect(ecritures('/calendriers-feries/c-2/jours')).toHaveLength(1);
    });

    // Le dialogue reste ouvert ; réessayer n'envoie que les jours.
    await userEvent.click(await screen.findByRole('button', { name: /^Enregistrer$/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(ecritures('/calendriers-feries')).toHaveLength(1);
    expect(ecritures('/calendriers-feries/c-2/jours')[1]?.[1]?.body).toEqual({
      jours: [{ date: '2026-05-01', libelle: 'Fête du Travail', chome: true }],
    });
  });

  it('choisit la couleur d’un type dans une liste déroulante', async () => {
    await choisirType('Congé');
    await userEvent.selectOptions(screen.getByLabelText(/^Couleur/), 'Rouge');

    expect(await corpsEnvoye()).toMatchObject({ couleur: '#dc2626' });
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

import {
  PERMISSIONS,
  SCOPES,
  type ContexteUtilisateur,
  type EmployeFiche,
  type EntreeHistoriqueAffichee,
  type FicheEmployeComplete,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { FicheEmploye } from './fiche-employe';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `EMP-PRO-001` (HRP-040).
 *
 * Cet écran ne décide de rien : il affiche ce que le serveur lui donne. Ce
 * qui se vérifie ici est donc qu'il le fait **fidèlement** — les onglets
 * annoncés, le lien du manager selon son accessibilité, le bandeau de départ,
 * et l'absence de section pour des coordonnées qui ne sont pas venues.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const EMPLOYE: EmployeFiche = {
  id: 'e-1',
  matricule: 'E-001',
  prenom: 'Amina',
  nom: 'Ben Salah',
  emailPro: 'amina@a.tn',
  poste: 'Développeuse',
  departementId: 'd-1',
  siteId: 's-1',
  equipeId: null,
  roleId: null,
  regimeHeures: null,
  gradeId: null,
  managerId: 'm-1',
  userId: null,
  statut: 'ACTIVE',
  dateEmbauche: '2026-03-01',
  dateSortie: null,
  reembaucheDeId: null,
  champsPersonnalises: {},
  coordonneesLisibles: true,
  rythmeTravail: [2, 2, 2, 2, 2, 0, 0],
  telephone: '+216 20 000 000',
  telephonePersonnel: '+216 20 111 111',
  emailPersonnel: null,
  adresse: '12 rue des Oliviers',
  codePostal: null,
  ville: 'Tunis',
  pays: 'TN',
  contactUrgenceNom: 'Sami',
  contactUrgenceLien: null,
  contactUrgenceTelephone: null,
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

interface Options {
  permissions?: readonly string[];
  employe?: Partial<EmployeFiche>;
  manager?: FicheEmployeComplete['manager'];
  onglets?: readonly string[];
  equipe?: EmployeFiche[];
  historique?: EntreeHistoriqueAffichee[];
}

function router(options: Options = {}): void {
  const permissions = options.permissions ?? [PERMISSIONS.EMPLOYES_FICHE_MODIFIER];
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(permissions));
    if (chemin.endsWith('/equipe')) return Promise.resolve(options.equipe ?? []);
    if (chemin.endsWith('/historique')) return Promise.resolve(options.historique ?? []);
    if (chemin.endsWith('/salaire')) return Promise.resolve({ salaire: null });
    if (chemin.startsWith('/employes/'))
      return Promise.resolve({
        employe: { ...EMPLOYE, ...options.employe },
        managerAttendu: null,
        manager:
          options.manager === undefined
            ? { id: 'm-1', prenom: 'Sami', nom: 'Trabelsi', accessible: true }
            : options.manager,
        onglets: options.onglets ?? ['informations', 'equipe'],
      } satisfies FicheEmployeComplete);
    if (chemin.startsWith('/sites')) return Promise.resolve([{ id: 's-1', nom: 'Siège' }]);
    if (chemin.startsWith('/departements')) return Promise.resolve([{ id: 'd-1', nom: 'Tech' }]);
    return Promise.resolve([]);
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <FicheEmploye employeId="e-1" />
    </FournisseurContexte>,
  );
}

describe('FicheEmploye', () => {
  beforeEach(() => {
    // Corps explicite : `mockReset()` **rend le mock**, et un `beforeEach` qui
    // renvoie une fonction la fait appeler par Vitest en nettoyage — soit un
    // `apiFetch()` sans argument après chaque test.
    apiFetch.mockReset();
  });

  // -------------------------------------------------------------------------
  // CA-1 — l'en-tête
  // -------------------------------------------------------------------------

  it('affiche nom, poste, rattachements, statut et manager', async () => {
    router();
    rendre();

    expect(await screen.findByRole('heading', { name: 'Amina Ben Salah' })).toBeInTheDocument();
    expect(screen.getAllByText('Développeuse')[0]).toBeInTheDocument();
    expect(screen.getByText('Actif')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Tech')).toBeInTheDocument());
    expect(screen.getByText('Siège')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sami Trabelsi' })).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-2 — les onglets
  // -------------------------------------------------------------------------

  it('n’affiche que les onglets annoncés par le serveur', async () => {
    router({ onglets: ['informations'] });
    rendre();

    await screen.findByRole('tab', { name: 'Informations' });
    // L'écran n'invente pas d'onglet : il n'a aucune liste à lui.
    expect(screen.queryByRole('tab', { name: 'Équipe' })).not.toBeInTheDocument();
  });

  it('ouvre l’onglet Équipe et liste les collaborateurs directs', async () => {
    router({
      equipe: [{ ...EMPLOYE, id: 'e-2', prenom: 'Leïla', nom: 'Khelifi', poste: 'Analyste' }],
    });
    rendre();

    await userEvent.click(await screen.findByRole('tab', { name: 'Équipe' }));

    expect(await screen.findByRole('link', { name: 'Leïla Khelifi' })).toHaveAttribute(
      'href',
      '/employes/e-2',
    );
  });

  // -------------------------------------------------------------------------
  // CA-3 — la projection
  // -------------------------------------------------------------------------

  it('n’affiche aucune section de coordonnées quand le serveur ne les a pas rendues', async () => {
    router({ employe: { coordonneesLisibles: false } });
    rendre();

    await screen.findByRole('heading', { name: 'Amina Ben Salah' });
    // Dire qu'elles ne sont pas communiquées, plutôt que de les montrer vides :
    // un bloc vide laisserait croire que le dossier ne les porte pas.
    expect(screen.getByRole('note')).toHaveTextContent('ne vous sont pas communiquées');
    expect(screen.queryByText('12 rue des Oliviers')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-4 — un dossier parti
  // -------------------------------------------------------------------------

  it('annonce le départ et retire le bouton de modification', async () => {
    router({ employe: { statut: 'LEFT', dateSortie: '2026-06-30' } });
    rendre();

    const bandeau = await screen.findByRole('note');
    expect(bandeau).toHaveTextContent('30/06/2026');
    expect(screen.queryByRole('link', { name: 'Modifier' })).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-5 — le lien vers le manager
  // -------------------------------------------------------------------------

  it('nomme le manager sans le rendre cliquable lorsqu’il est hors portée', async () => {
    router({ manager: { id: 'm-1', prenom: 'Sami', nom: 'Trabelsi', accessible: false } });
    rendre();

    expect(await screen.findByText('Sami Trabelsi')).toBeInTheDocument();
    // `accessible` vient du serveur : le navigateur ne connaît pas la portée.
    expect(screen.queryByRole('link', { name: 'Sami Trabelsi' })).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Historique — HRP-043
  // -------------------------------------------------------------------------

  describe('onglet Historique', () => {
    const entree = (partiel: Partial<EntreeHistoriqueAffichee> = {}): EntreeHistoriqueAffichee => ({
      id: 'h-1',
      employeId: 'e-1',
      type: 'POSTE',
      avant: 'Développeuse',
      apres: 'Ingénieure',
      dateEffet: '2026-03-01',
      motif: null,
      acteurUserId: 'u-1',
      applique: true,
      corrigee: false,
      motifCorrection: null,
      dureeJours: 120,
      ...partiel,
    });

    it('montre le changement, sa date et la durée de la position', async () => {
      router({ onglets: ['informations', 'historique'], historique: [entree()] });
      rendre();

      await userEvent.click(await screen.findByRole('tab', { name: 'Historique' }));

      expect(await screen.findByText(/Développeuse → Ingénieure/)).toBeInTheDocument();
      expect(screen.getByText('01/03/2026')).toBeInTheDocument();
      expect(screen.getByText('120 j')).toBeInTheDocument();
    });

    it('signale un changement à venir, sans durée', async () => {
      router({
        onglets: ['informations', 'historique'],
        historique: [entree({ applique: false, dureeJours: null })],
      });
      rendre();

      await userEvent.click(await screen.findByRole('tab', { name: 'Historique' }));

      expect(await screen.findByText('À venir')).toBeInTheDocument();
      expect(screen.queryByText('120 j')).not.toBeInTheDocument();
    });

    it('garde une entrée corrigée affichée, barrée', async () => {
      router({
        onglets: ['informations', 'historique'],
        historique: [entree({ corrigee: true, dureeJours: null })],
      });
      rendre();

      await userEvent.click(await screen.findByRole('tab', { name: 'Historique' }));

      // Elle reste : un trou dans un parcours ne s'explique pas.
      expect(await screen.findByText(/Développeuse → Ingénieure/)).toBeInTheDocument();
      expect(screen.getByText('Corrigée')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Corriger' })).not.toBeInTheDocument();
    });
  });
});

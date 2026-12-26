import {
  PERMISSIONS,
  SCOPES,
  type ConsultationDocument,
  type ContexteUtilisateur,
  type DocumentFiche,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { DocumentsEmploye } from './documents';
import { render, screen } from '@/test/render';

/**
 * Écran `EMP-DOC-001` (HRP-045).
 *
 * L'écran ne filtre rien — le serveur l'a fait. Ce qui se vérifie ici est
 * qu'il affiche fidèlement ce qu'il reçoit, qu'il **demande un lien** avant de
 * télécharger (c'est l'émission qui est consignée), et qu'il ne propose
 * l'historique qu'au porteur du droit RH.
 */

const { apiFetch, apiTelecharger } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiTelecharger: vi.fn(),
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, apiTelecharger };
});

const CONTRAT: DocumentFiche = {
  id: 'd-1',
  employeId: 'e-1',
  titre: 'Contrat de travail',
  categorie: 'CONTRAT',
  sensibilite: 'SENSIBLE',
  visibleParEmploye: true,
  partageAvecLeManager: false,
  dateExpiration: null,
  joursAvantExpiration: null,
  nomFichier: 'contrat.pdf',
  taille: 1024,
  deposeLe: '2026-03-01T10:00:00.000Z',
  deposantUserId: 'u-rh',
};

const ACCES: ConsultationDocument = {
  id: 'a-1',
  documentId: 'd-1',
  acteurUserId: 'u-1',
  adresseIp: '10.0.0.1',
  consulteLe: '2026-03-02T09:00:00.000Z',
};

function contexte(permissions: readonly string[]): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['employee'],
    permissions: Object.fromEntries(
      permissions.map((permission) => [permission, SCOPES.ENTREPRISE]),
    ) as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

function router(documents: DocumentFiche[], droits: readonly string[] = []): void {
  apiFetch.mockImplementation((chemin: string, appel?: { method?: string }) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    if (appel?.method === 'POST') return Promise.resolve({ url: '/fichiers/telecharger?jeton=x' });
    if (chemin.endsWith('/consultations')) return Promise.resolve([ACCES]);
    return Promise.resolve(documents);
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <DocumentsEmploye chemin="/moi/documents" />
    </FournisseurContexte>,
  );
}

describe('DocumentsEmploye', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiTelecharger.mockReset();
  });

  it('affiche le titre, la catégorie et la sensibilité', async () => {
    router([CONTRAT]);
    rendre();

    expect(await screen.findByText('Contrat de travail')).toBeInTheDocument();
    // « Contrat » apparaît deux fois : dans le titre et comme catégorie.
    expect(screen.getAllByText(/Contrat/).length).toBeGreaterThan(1);
    expect(screen.getByText('Sensible')).toBeInTheDocument();
  });

  it('ne marque pas un document ordinaire', async () => {
    router([{ ...CONTRAT, sensibilite: 'NORMAL' }]);
    rendre();

    await screen.findByText('Contrat de travail');
    expect(screen.queryByText('Normal')).not.toBeInTheDocument();
  });

  it('demande un lien avant de télécharger', async () => {
    router([CONTRAT]);
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: 'Télécharger' }));

    // C'est l'**émission** du lien qui est contrôlée et consignée (`CA-3`) :
    // l'écran ne pointe jamais directement sur le fichier.
    const appel = apiFetch.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(appel?.[0]).toBe('/documents/d-1/lien');
    expect(apiTelecharger).toHaveBeenCalledWith('/fichiers/telecharger?jeton=x', 'contrat.pdf');
  });

  it('ne propose pas l’historique sans le droit RH', async () => {
    router([CONTRAT]);
    rendre();

    await screen.findByText('Contrat de travail');
    expect(screen.queryByRole('button', { name: 'Qui l’a ouvert ?' })).not.toBeInTheDocument();
  });

  it('montre la liste des accès au porteur du droit RH (CA-4)', async () => {
    router([CONTRAT], [PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER]);
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: 'Qui l’a ouvert ?' }));

    expect(await screen.findByText(/10\.0\.0\.1/)).toBeInTheDocument();
  });

  it('annonce une liste vide plutôt que de ne rien montrer', async () => {
    router([]);
    rendre();

    expect(
      await screen.findByText(/Aucun document ne vous a encore été transmis/),
    ).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // HRP-046, CA-3 — l'expiration
  // -------------------------------------------------------------------------

  it('signale un document expiré et le nombre de jours de dépassement', async () => {
    router([{ ...CONTRAT, dateExpiration: '2026-03-19', joursAvantExpiration: -12 }]);
    rendre();

    expect(await screen.findByText('Expiré depuis 12 jours')).toBeInTheDocument();
  });

  it('annonce une échéance à venir sans alarmer', async () => {
    router([{ ...CONTRAT, dateExpiration: '2026-04-30', joursAvantExpiration: 30 }]);
    rendre();

    expect(await screen.findByText('Expire dans 30 jours')).toBeInTheDocument();
  });
});

/**
 * Rangement par catégorie et date de dépôt (HRP-073, `CA-1`).
 *
 * Le même composant sert « mes documents » et « documents employés » : ce
 * qui change est la liste que le serveur rend, jamais le filtrage, et le
 * rangement profite donc aux deux.
 */
describe('DocumentsEmploye — rangement par catégorie (HRP-073)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiTelecharger.mockReset();
  });

  it('titre chaque catégorie, dans l’ordre du catalogue', async () => {
    router([
      { ...CONTRAT, id: 'a', titre: 'Attestation 2027', categorie: 'ATTESTATION' },
      { ...CONTRAT, id: 'c', titre: 'Contrat initial' },
    ]);
    rendre();

    const titres = await screen.findAllByRole('heading', { level: 3 });
    expect(titres.map((titre) => titre.textContent)).toEqual(['Contrat', 'Attestation']);
  });

  it('n’affiche pas de catégorie vide', async () => {
    router([CONTRAT]);
    rendre();

    expect(await screen.findAllByRole('heading', { level: 3 })).toHaveLength(1);
  });

  it('montre la date de dépôt — CA-1', async () => {
    router([{ ...CONTRAT, deposeLe: '2027-06-01T08:00:00.000Z' }]);
    rendre();

    expect(await screen.findByText(/Déposé le 01\/06\/2027/)).toBeInTheDocument();
  });
});

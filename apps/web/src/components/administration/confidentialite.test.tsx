import {
  PERMISSIONS,
  type ApercuAnonymisation,
  type DemandeAcces,
  type LigneRapportRetention,
  type PolitiqueComplete,
  type RapportRetention,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { ConfidentialiteEcran } from './confidentialite';
import { render, screen } from '@/test/render';

/**
 * Écran `CFG-PRV-001` — données et confidentialité (`HRP-099`).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage côté écran : les six
 * catégories montrées même non réglées (`CA-1`), l'aperçu sans lequel rien ne
 * s'enregistre, le registre avec ses dates et son délai (`CA-6`), l'annonce
 * d'irréversibilité et la confirmation par le matricule (`CA-4`), le refus
 * d'un dossier en poste dit par le serveur (`CA-7`), et la lecture seule de
 * qui ne fait que consulter.
 */

const { apiFetch, apiTelecharger } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiTelecharger: vi.fn(),
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, apiTelecharger };
});

const { permissions } = vi.hoisted(() => ({ permissions: vi.fn() }));
vi.mock('@/components/layout/contexte-utilisateur', () => ({ usePermissions: permissions }));

const POLITIQUE: PolitiqueComplete = {
  categories: [
    {
      categorie: 'dossier_employe',
      traitement: 'ANONYMISER',
      ancrage: 'DEPART',
      attendLeDepart: true,
      mois: 60,
      moisIndicatifs: 60,
      regleeLe: '2026-01-02T00:00:00.000Z',
    },
    {
      categorie: 'documents',
      traitement: 'SUPPRIMER',
      ancrage: 'DEPART',
      attendLeDepart: true,
      mois: null,
      moisIndicatifs: 60,
      regleeLe: null,
    },
    {
      categorie: 'conges',
      traitement: 'SUPPRIMER',
      ancrage: 'CLOTURE',
      attendLeDepart: true,
      mois: null,
      moisIndicatifs: 60,
      regleeLe: null,
    },
    {
      categorie: 'evaluations',
      traitement: 'SUPPRIMER',
      ancrage: 'CLOTURE',
      attendLeDepart: false,
      mois: null,
      moisIndicatifs: 60,
      regleeLe: null,
    },
    {
      categorie: 'journal_audit',
      traitement: 'SUPPRIMER',
      ancrage: 'ECRITURE',
      attendLeDepart: false,
      mois: null,
      moisIndicatifs: 60,
      regleeLe: null,
    },
    {
      categorie: 'journaux_techniques',
      traitement: 'SUPPRIMER',
      ancrage: 'ECRITURE',
      attendLeDepart: false,
      mois: null,
      moisIndicatifs: 12,
      regleeLe: null,
    },
  ],
};

const APERCU: RapportRetention = {
  execute: '2026-12-07T08:00:00.000Z',
  categories: [
    { categorie: 'dossier_employe', traitement: 'ANONYMISER', coupure: '2021-12-07', lignes: 3 },
  ],
  total: 3,
};

const SIMULATION: LigneRapportRetention = {
  categorie: 'dossier_employe',
  traitement: 'ANONYMISER',
  coupure: '2025-12-07',
  lignes: 12,
};

const DEMANDE_ACCES: DemandeAcces = {
  id: 'd-1',
  employeId: 'e-1',
  employeNom: 'Amina Ben Salah',
  type: 'ACCES',
  statut: 'RECUE',
  demandeur: 'Amina Ben Salah',
  recueLe: '2026-11-02',
  repondueLe: null,
  traitement: null,
  delaiJours: 35,
  enRetard: true,
};

const DEMANDE_SUPPRESSION: DemandeAcces = {
  ...DEMANDE_ACCES,
  id: 'd-2',
  employeId: 'e-2',
  employeNom: 'Nour Gharbi',
  type: 'SUPPRESSION',
  statut: 'EN_COURS',
  delaiJours: 4,
  enRetard: false,
};

const APERCU_ANONYMISATION: ApercuAnonymisation = {
  employeId: 'e-2',
  matricule: 'E-002',
  refus: null,
  champsRemplaces: ['firstName', 'lastName', 'workEmail'] as never,
  conserve: { demandesConge: 7, evaluations: 2, entreesHistorique: 9, entreesAudit: 40 },
  irreversible: true,
};

function brancher(reponses: Record<string, unknown>): void {
  apiFetch.mockImplementation((chemin: string) => {
    for (const [cle, valeur] of Object.entries(reponses)) {
      if (chemin === cle) return Promise.resolve(valeur);
    }
    return Promise.reject(new Error(`chemin non branché : ${chemin}`));
  });
}

const LECTURE = {
  '/confidentialite/retention': POLITIQUE,
  '/confidentialite/retention/apercu': APERCU,
  '/confidentialite/retention/passages': [APERCU],
  '/confidentialite/demandes': [DEMANDE_ACCES, DEMANDE_SUPPRESSION],
};

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue(
    new Set([
      PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
      PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER,
      PERMISSIONS.EMPLOYES_DONNEES_EXPORTER,
      PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER,
    ]),
  );
  brancher(LECTURE);
});

describe('Rétention — CA-1', () => {
  it('montre les six catégories, réglées ou non, avec leur traitement', async () => {
    render(<ConfidentialiteEcran />);

    // Les non réglées sont là, et elles disent qu'elles ne purgent rien :
    // ne montrer que les durées posées laisserait croire l'inverse.
    expect(await screen.findByText('Dossier employé')).toBeInTheDocument();
    expect(screen.getByText('Journaux techniques')).toBeInTheDocument();
    expect(screen.getAllByText(/Non réglée/).length).toBe(5);
    expect(screen.getByText('60 mois')).toBeInTheDocument();
    expect(screen.getAllByText('Anonymisation').length).toBeGreaterThan(0);
  });

  it('n’ouvre la confirmation qu’après l’aperçu de la durée proposée', async () => {
    const utilisateur = userEvent.setup();
    brancher({ ...LECTURE, '/confidentialite/retention/simuler': SIMULATION });
    render(<ConfidentialiteEcran />);

    await utilisateur.click((await screen.findAllByRole('button', { name: 'Régler' }))[0]!);

    // Avant l'aperçu, rien à confirmer.
    expect(screen.queryByRole('button', { name: 'Enregistrer cette durée' })).toBeNull();

    await utilisateur.click(screen.getByRole('button', { name: /Voir ce que cela purgerait/ }));

    expect(await screen.findByText(/12 ligne\(s\) seraient traitées/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer cette durée' })).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/confidentialite/retention/simuler', {
      method: 'POST',
      body: { categorie: 'dossier_employe', mois: 60 },
    });
  });
});

describe('Demandes — CA-2, CA-4, CA-7', () => {
  it('produit l’export depuis la demande, jamais depuis un dossier choisi', async () => {
    const utilisateur = userEvent.setup();
    apiFetch.mockImplementation((chemin: string) => {
      if (chemin in LECTURE) return Promise.resolve(LECTURE[chemin as keyof typeof LECTURE]);
      if (chemin === '/confidentialite/demandes/d-1/export')
        return Promise.resolve({
          fichierId: 'f-1',
          nomFichier: 'donnees-personnelles-E-001-2026-12-07.json',
          tailleOctets: 1240,
          genereLe: '2026-12-07T08:00:00.000Z',
          demandeId: 'd-1',
        });
      if (chemin === '/fichiers/f-1/lien')
        return Promise.resolve({ url: '/fichiers/telecharger?jeton=x', expireLe: '2026-12-07' });
      return Promise.reject(new Error(chemin));
    });

    render(<ConfidentialiteEcran />);
    await utilisateur.click(screen.getByRole('tab', { name: 'Demandes d’accès' }));
    await utilisateur.click(
      (await screen.findAllByRole('button', { name: 'Produire l’export' }))[0]!,
    );

    expect(apiFetch).toHaveBeenCalledWith('/confidentialite/demandes/d-1/export', {
      method: 'POST',
    });
    expect(apiTelecharger).toHaveBeenCalledWith(
      '/fichiers/telecharger?jeton=x',
      'donnees-personnelles-E-001-2026-12-07.json',
    );
  });

  it('annonce l’irréversibilité et demande le matricule — CA-4', async () => {
    const utilisateur = userEvent.setup();
    brancher({
      ...LECTURE,
      '/employes/e-2/donnees/anonymisation': APERCU_ANONYMISATION,
    });

    render(<ConfidentialiteEcran />);
    await utilisateur.click(screen.getByRole('tab', { name: 'Demandes d’accès' }));
    await utilisateur.click(await screen.findByRole('button', { name: 'Anonymiser le dossier' }));

    expect(await screen.findByText(/irréversible/)).toBeInTheDocument();
    // Ce qui survit est annoncé : c'est l'objet même de `CA-3`.
    expect(screen.getByText(/7 demande\(s\) de congé, 2 évaluation\(s\)/)).toBeInTheDocument();

    const champ = screen.getByLabelText(/Recopiez le matricule E-002/);
    expect(screen.getByRole('button', { name: 'Anonymiser définitivement' })).toBeDisabled();

    await utilisateur.type(champ, 'E-002');
    expect(screen.getByRole('button', { name: 'Anonymiser définitivement' })).toBeEnabled();
  });

  it('dit le refus du serveur sur un dossier encore en poste — CA-7', async () => {
    const utilisateur = userEvent.setup();
    brancher({
      ...LECTURE,
      '/employes/e-2/donnees/anonymisation': {
        ...APERCU_ANONYMISATION,
        refus: 'anonymisation-dossier-non-parti',
      },
    });

    render(<ConfidentialiteEcran />);
    await utilisateur.click(screen.getByRole('tab', { name: 'Demandes d’accès' }));
    await utilisateur.click(await screen.findByRole('button', { name: 'Anonymiser le dossier' }));

    expect(await screen.findByText(/n’est pas encore parti/)).toBeInTheDocument();
    // Aucun champ de confirmation : la porte n'est pas ouverte.
    expect(screen.queryByRole('button', { name: 'Anonymiser définitivement' })).toBeNull();
  });
});

describe('Registre — CA-6', () => {
  it('porte la date, le demandeur, le statut et le délai', async () => {
    const utilisateur = userEvent.setup();
    render(<ConfidentialiteEcran />);

    await utilisateur.click(screen.getByRole('tab', { name: 'Registre' }));

    expect((await screen.findAllByText('2026-11-02')).length).toBe(2);
    expect(screen.getAllByText('Amina Ben Salah').length).toBeGreaterThan(0);
    // Le retard est dit par un mot, jamais par une couleur.
    expect(screen.getByText('En retard — 35 j')).toBeInTheDocument();
    expect(screen.getByText('4 j')).toBeInTheDocument();
  });
});

describe('Lecture seule et accessibilité', () => {
  it('explique la lecture seule plutôt que de retirer les boutons en silence', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER]));
    render(<ConfidentialiteEcran />);

    expect(await screen.findByRole('note')).toHaveTextContent(/Lecture seule/);
    expect(screen.queryByRole('button', { name: 'Régler' })).toBeNull();
  });

  it('ne présente aucune violation d’accessibilité', async () => {
    const { container } = render(<ConfidentialiteEcran />);
    await screen.findByText('Dossier employé');
    attendreAucuneViolation(container, 'CFG-PRV-001');
  });
});

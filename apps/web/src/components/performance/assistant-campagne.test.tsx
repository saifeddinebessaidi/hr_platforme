import {
  PERMISSIONS,
  SCOPES,
  type ApercuCampagne,
  type CampagneFiche,
  type ContexteUtilisateur,
  type ModeleFiche,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { AssistantCampagnes } from './assistant-campagne';
import { render, screen } from '@/test/render';

/**
 * Écran `PERF-CYC-001` (HRP-079).
 *
 * Ce qui s'y vérifie est ce que le ticket dit être le cœur de l'écran : la
 * prévisualisation. Les compteurs et la répartition (`CA-1`), le blocage qui
 * exige un choix explicite et ne porte **que** sur l'absence de manager
 * (`CA-2`), la lecture seule d'une campagne lancée (`CA-3`), la confirmation
 * qui rappelle les deux chiffres (`CA-6`) et la suppression réservée au
 * brouillon (`CA-7`).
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
  statut: 'PUBLIE',
  version: 1,
  parentId: null,
  echelle: { minimum: 1, maximum: 5, pas: 'ENTIER', libelles: {} },
  criteres: [],
  utilise: false,
  campagnesBloquantes: [],
  creeLe: '2027-01-01T08:00:00.000Z',
};

const CAMPAGNE: CampagneFiche = {
  id: 'c-1',
  nom: 'Entretiens 2027',
  description: null,
  statut: 'BROUILLON',
  modeleId: 'm-1',
  modeleNom: 'Entretien annuel',
  periodeDebut: '2027-01-01',
  periodeFin: '2027-12-31',
  ouvertureLe: '2028-01-05',
  clotureLe: '2028-01-31',
  criteres: { departementIds: [], siteIds: [], ancienneteMinMois: 0, statuts: ['ACTIVE'] },
  finalisationAutomatique: true,
  visibleParEmploye: true,
  seuilsRappel: [7, 0],
  lanceeLe: null,
  evaluations: 0,
  entretiens: 0,
  creeLe: '2027-01-01T08:00:00.000Z',
};

const APERCU_NET: ApercuCampagne = {
  evaluations: 12,
  evaluateurs: 3,
  eligibles: 12,
  anomalies: [],
  repartition: [
    { departementId: 'd-1', departement: 'Produit', eligibles: 8, evaluations: 8 },
    { departementId: null, departement: null, eligibles: 4, evaluations: 4 },
  ],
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

function router(options: {
  campagnes?: CampagneFiche[];
  apercu?: ApercuCampagne;
  droits?: readonly string[];
  surLancement?: (corps: unknown) => unknown;
}): void {
  const droits = options.droits ?? CONFIGURER;
  apiFetch.mockImplementation((chemin: string, appel?: ClientApi.ApiFetchOptions) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    if (chemin === '/performance/campagnes') return Promise.resolve(options.campagnes ?? []);
    if (chemin === '/performance/modeles') return Promise.resolve([GRILLE]);
    if (chemin === '/departements' || chemin === '/sites') return Promise.resolve([]);
    if (chemin.endsWith('/apercu')) return Promise.resolve(options.apercu ?? APERCU_NET);
    if (chemin.endsWith('/lancer')) {
      options.surLancement?.(appel?.body);
      return Promise.resolve({ evaluations: 12, evaluateurs: 3, ecartes: [] });
    }
    return Promise.resolve({});
  });
}

function rendre(): void {
  render(
    <FournisseurContexte>
      <AssistantCampagnes />
    </FournisseurContexte>,
  );
}

const CONFIGURER = [
  PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER,
  PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER,
];
const LIRE = [PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER];

/** Ouvre la campagne puis se place sur l'étape de prévisualisation. */
async function ouvrirPrevisualisation(utilisateur: ReturnType<typeof userEvent.setup>) {
  await utilisateur.click(await screen.findByRole('button', { name: 'Entretiens 2027' }));
  await utilisateur.click(await screen.findByRole('button', { name: /Prévisualisation/ }));
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('CA-1 — ce que la prévisualisation montre', () => {
  it('annonce les évalués, les évaluateurs et la répartition', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE] });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    // Le chiffre est relevé **à côté de son libellé** : « 12 » paraît deux
    // fois à l'écran, et une assertion sur le seul texte ne dirait pas
    // lequel des deux compteurs on regarde.
    expect((await screen.findByText('Évaluations à créer')).nextElementSibling).toHaveTextContent(
      '12',
    );
    expect(screen.getByText('Managers mobilisés').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Employés dans le périmètre').nextElementSibling).toHaveTextContent(
      '12',
    );
    expect(screen.getByText('Produit — 8 évaluation(s) sur 8 employé(s)')).toBeInTheDocument();
    // Les sans-département sont une case à part, pas un libellé vide.
    expect(
      screen.getByText('Sans département — 4 évaluation(s) sur 4 employé(s)'),
    ).toBeInTheDocument();
  });

  it('dit explicitement qu’il n’y a aucune anomalie', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE] });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    expect(await screen.findByText(/Aucune anomalie/)).toBeInTheDocument();
  });
});

describe('CA-2 — le choix explicite', () => {
  const AVEC_ORPHELIN: ApercuCampagne = {
    ...APERCU_NET,
    evaluations: 11,
    anomalies: [{ employeId: 'e-9', nom: 'Awa Diallo', motif: 'SANS_MANAGER' }],
  };

  it('empêche de lancer tant que rien n’a été tranché, et le dit', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE], apercu: AVEC_ORPHELIN });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    expect(await screen.findByText(/Awa Diallo n’a pas de manager/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lancer la campagne' })).toBeDisabled();
    // Un bouton grisé muet se lit comme une panne : la raison est écrite.
    expect(screen.getByText(/écartez-les ou désignez leur manager/)).toBeInTheDocument();
  });

  it('ouvre le lancement une fois l’exclusion assumée', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE], apercu: AVEC_ORPHELIN });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    await utilisateur.click(await screen.findByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Lancer la campagne' })).toBeEnabled();
  });

  it('une charge élevée et un préavis se signalent sans bloquer', async () => {
    const utilisateur = userEvent.setup();
    router({
      campagnes: [CAMPAGNE],
      apercu: {
        ...APERCU_NET,
        anomalies: [
          { employeId: 'm-9', nom: 'Sami Ben Ali', motif: 'CHARGE_ELEVEE', nombre: 18 },
          { employeId: 'e-8', nom: 'Lina Haddad', motif: 'EN_PREAVIS' },
        ],
      },
    });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    expect(await screen.findByText(/Sami Ben Ali mènerait 18 entretiens/)).toBeInTheDocument();
    expect(screen.getByText(/Lina Haddad est en préavis/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lancer la campagne' })).toBeEnabled();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});

describe('CA-6 — la confirmation rappelle les chiffres', () => {
  it('redit les évaluations et les managers avant d’écrire', async () => {
    const utilisateur = userEvent.setup();
    const corps = vi.fn();
    router({ campagnes: [CAMPAGNE], surLancement: corps });
    rendre();
    await ouvrirPrevisualisation(utilisateur);

    await utilisateur.click(await screen.findByRole('button', { name: 'Lancer la campagne' }));
    expect(
      screen.getByText(/12 évaluation\(s\) vont être créées et 3 manager\(s\) notifié\(s\)/),
    ).toBeInTheDocument();
    // Rien n'est parti tant que la confirmation n'est pas donnée.
    expect(corps).not.toHaveBeenCalled();

    await utilisateur.click(screen.getByRole('button', { name: 'Je confirme le lancement' }));
    expect(corps).toHaveBeenCalledWith({ ecarterSansManager: false });
  });
});

describe('CA-3 et CA-7 — ce qu’une campagne lancée refuse', () => {
  const LANCEE: CampagneFiche = { ...CAMPAGNE, statut: 'LANCEE', evaluations: 12 };

  it('ferme le périmètre et laisse les échéances ouvertes', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [LANCEE] });
    rendre();
    await utilisateur.click(await screen.findByRole('button', { name: 'Entretiens 2027' }));

    expect(await screen.findByText(/le périmètre et la grille sont figés/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Nom de la campagne/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Ouverture des saisies/)).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Clôture des saisies/)).not.toHaveAttribute('readonly');
  });

  it('ne propose la suppression que sur un brouillon — CA-7', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [LANCEE] });
    rendre();
    await utilisateur.click(await screen.findByRole('button', { name: 'Entretiens 2027' }));

    expect(
      screen.queryByRole('button', { name: 'Supprimer le brouillon' }),
    ).not.toBeInTheDocument();
  });

  it('demande confirmation avant de supprimer un brouillon — CA-7', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE] });
    rendre();
    await utilisateur.click(await screen.findByRole('button', { name: 'Entretiens 2027' }));
    await utilisateur.click(await screen.findByRole('button', { name: 'Supprimer le brouillon' }));

    expect(screen.getByText(/Supprimer définitivement le brouillon/)).toBeInTheDocument();
    expect(apiFetch).not.toHaveBeenCalledWith(
      '/performance/campagnes/c-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});

describe('lecture seule faute de droit', () => {
  it('n’offre ni création ni lancement', async () => {
    const utilisateur = userEvent.setup();
    router({ campagnes: [CAMPAGNE], droits: LIRE });
    rendre();

    expect(await screen.findByText(/sans pouvoir les modifier/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nouvelle campagne' })).not.toBeInTheDocument();

    await ouvrirPrevisualisation(utilisateur);
    expect(screen.queryByRole('button', { name: 'Lancer la campagne' })).not.toBeInTheDocument();
  });
});

describe('accessibilité — invariants du filet de HRP-074', () => {
  it('l’étape de prévisualisation ne porte aucune violation', async () => {
    const utilisateur = userEvent.setup();
    router({
      campagnes: [CAMPAGNE],
      apercu: {
        ...APERCU_NET,
        anomalies: [{ employeId: 'e-9', nom: 'Awa Diallo', motif: 'SANS_MANAGER' }],
      },
    });
    rendre();
    await ouvrirPrevisualisation(utilisateur);
    await screen.findByText(/Awa Diallo/);

    attendreAucuneViolation(document.body, 'PERF-CYC-001');
  });
});

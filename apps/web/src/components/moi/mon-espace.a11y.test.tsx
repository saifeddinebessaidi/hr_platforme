import type {
  MonCalendrier,
  MonEquipe,
  MesInformations,
  MonEspace,
  EmployeFiche,
} from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import type { ContexteUtilisateur } from '@hrp/shared';
import { DocumentsEmploye } from '@/components/employes/documents';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { render, screen } from '@/test/render';
import { MesInformationsEcran } from './mes-informations';
import { MonCalendrierEcran } from './mon-calendrier';
import { MonEquipeEcran } from './mon-equipe';
import { MonEspaceEcran } from './mon-espace';

/**
 * Accessibilité des écrans de Mon espace (HRP-074, `CA-6`, `NFR-ACC-01`).
 *
 * **`axe-core` n'est pas installable hors ligne** (`HRP-054` l'avait déjà
 * constaté) : les règles qu'il aurait appliquées sont écrites une fois dans
 * `test/accessibilite.ts` et passées ici sur chaque écran. L'audit outillé
 * reste `HRP-101`.
 *
 * Un écran est vérifié **dans ses états**, pas seulement dans le cas
 * nominal : un message d'erreur sans rôle ou un état vide sans texte sont
 * exactement ce qu'on oublie, et exactement ce qu'un lecteur d'écran rend
 * illisible.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const INFORMATIONS = {
  employeId: 'e-1',
  matricule: 'A-001',
  prenom: 'Leïla',
  nom: 'Jaziri',
  poste: 'Ingénieure',
  emailPro: 'leila@a.tn',
  departement: 'Produit',
  site: 'Tunis',
  dateEmbauche: '2020-01-01',
  statut: 'ACTIVE' as const,
};

const ESPACE: MonEspace = {
  informations: INFORMATIONS,
  equipe: {
    etat: 'ok',
    valeur: {
      manager: { employeId: 'e-0', nom: 'Sami Trabelsi', poste: 'Directeur', estManager: true },
      collegues: [{ employeId: 'e-2', nom: 'Nour Ben Ali', poste: 'Designer', estManager: false }],
      departement: 'Produit',
    },
  },
  // Une carte en échec : `CA-5` veut un message localisé, et il doit être
  // annoncé.
  calendrier: { etat: 'erreur' },
  soldes: { etat: 'ok', valeur: [] },
  demandes: { etat: 'ok', valeur: [] },
  documents: { etat: 'ok', valeur: [] },
  developpement: { etat: 'ok', valeur: [] },
  actions: { congePossible: true, raison: null },
};

const EQUIPE: MonEquipe = {
  manager: {
    employeId: 'e-0',
    nom: 'Sami Trabelsi',
    poste: 'Directeur',
    emailPro: 's@a.tn',
    absent: false,
  },
  collegues: [
    { employeId: 'e-2', nom: 'Nour Ben Ali', poste: 'Designer', emailPro: 'n@a.tn', absent: true },
  ],
  collaborateurs: [],
  repli: null,
  departement: 'Produit',
};

const CALENDRIER: MonCalendrier = {
  mois: '2027-06',
  debut: '2027-06-01',
  fin: '2027-06-02',
  miennes: [
    {
      demandeId: 'd-1',
      typeCode: 'CP',
      typeLibelle: 'Congé payé',
      typeCouleur: '#2e7d32',
      debut: '2027-06-01',
      fin: '2027-06-01',
      statut: 'VALIDEE',
      demiJournees: 2,
    },
  ],
  collegues: [{ employeId: 'e-2', nom: 'Nour Ben Ali', debut: '2027-06-02', fin: '2027-06-02' }],
  joursFeries: [{ date: '2027-06-02', libelle: 'Fête de la République' }],
  jours: [
    { date: '2027-06-01', miennes: ['d-1'], collegues: [], ferie: null },
    { date: '2027-06-02', miennes: [], collegues: ['e-2'], ferie: 'Fête de la République' },
  ],
};

const MES_INFORMATIONS: MesInformations<EmployeFiche> = {
  employe: {
    id: 'e-1',
    matricule: 'A-001',
    prenom: 'Leïla',
    nom: 'Jaziri',
    emailPro: 'leila@a.tn',
    poste: 'Ingénieure',
    statut: 'ACTIVE',
    champsPersonnalises: {},
    coordonneesLisibles: true,
    telephone: '+216 20 000 000',
  } as unknown as EmployeFiche,
  rattachements: {
    departement: 'Produit',
    equipe: 'Web',
    site: 'Tunis',
    grade: null,
    manager: null,
  },
  sections: [
    {
      id: 'identite',
      champs: [
        {
          cle: 'matricule',
          modifiable: false,
          motif: 'reserve-rh',
          type: 'TEXT',
          obligatoire: false,
          valeursPossibles: [],
          libelle: null,
        },
      ],
    },
    {
      id: 'coordonnees',
      champs: [
        {
          cle: 'telephone',
          modifiable: true,
          motif: null,
          type: 'TEXT',
          obligatoire: false,
          valeursPossibles: [],
          libelle: null,
        },
      ],
    },
  ],
};

beforeEach(() => {
  apiFetch.mockReset();
});

describe('Accessibilité des écrans de Mon espace — CA-6', () => {
  it('EMP-ESP-001 — Mon espace, carte en échec comprise', async () => {
    apiFetch.mockResolvedValue(ESPACE);
    const { container } = render(<MonEspaceEcran />);

    await screen.findByText('Bonjour Leïla');
    // `CA-5` — le message de la carte fautive est **annoncé**, pas seulement
    // affiché.
    expect(screen.getByRole('alert')).toBeInTheDocument();
    attendreAucuneViolation(container, 'EMP-ESP-001');
  });

  it('EMP-ESP-002 — Mes informations, en consultation', async () => {
    apiFetch.mockResolvedValue(MES_INFORMATIONS);
    const { container } = render(<MesInformationsEcran />);

    await screen.findByText('Matricule');
    attendreAucuneViolation(container, 'EMP-ESP-002');
  });

  it('EMP-ESP-003 — Mon équipe', async () => {
    apiFetch.mockResolvedValue(EQUIPE);
    const { container } = render(<MonEquipeEcran />);

    await screen.findByText('Sami Trabelsi');
    attendreAucuneViolation(container, 'EMP-ESP-003');
  });

  it('Mon calendrier, grille et liste', async () => {
    apiFetch.mockResolvedValue(CALENDRIER);
    const { container } = render(<MonCalendrierEcran />);

    await screen.findAllByText('Moi — Congé payé');
    attendreAucuneViolation(container, 'Mon calendrier');
  });

  it('EMP-DOC-001 — Mes documents, rangés par catégorie', async () => {
    apiFetch.mockImplementation((chemin: string) =>
      chemin === '/moi/contexte'
        ? Promise.resolve({
            userId: '01930000-0000-7000-8000-00000000a001',
            roles: ['employee'],
            permissions: {} as ContexteUtilisateur['permissions'],
            entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
            destination: '/moi',
            mfaSetupRequired: false,
          })
        : Promise.resolve([
            {
              id: 'f-1',
              employeId: 'e-1',
              titre: 'Contrat de travail',
              categorie: 'CONTRAT',
              sensibilite: 'NORMAL',
              visibleParEmploye: true,
              partageAvecLeManager: false,
              dateExpiration: null,
              joursAvantExpiration: null,
              nomFichier: 'contrat.pdf',
              taille: 1024,
              deposeLe: '2027-01-01T08:00:00.000Z',
              deposantUserId: null,
            },
          ]),
    );

    const { container } = render(
      <FournisseurContexte>
        <DocumentsEmploye chemin="/moi/documents" />
      </FournisseurContexte>,
    );

    await screen.findByText('Contrat de travail');
    attendreAucuneViolation(container, 'EMP-DOC-001');
  });

  it('un écran en erreur reste annoncé', async () => {
    apiFetch.mockRejectedValue(new Error('réseau'));
    const { container } = render(<MonEquipeEcran />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    attendreAucuneViolation(container, 'Mon équipe (erreur)');
  });
});

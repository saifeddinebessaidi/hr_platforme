import { MOTIFS_LECTURE_SEULE, type EmployeFiche, type MesInformations } from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { MesInformationsEcran } from './mes-informations';
import { render, screen } from '@/test/render';

/**
 * Mes informations — `EMP-ESP-002`.
 *
 * L'employé **consulte** son dossier ; les RH le modifient. Ce qui se vérifie
 * est donc surtout une absence : aucun champ de saisie, quoi que dise le
 * serveur de la modifiabilité d'un champ.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const champ = (
  cle: string,
  modifications: Partial<MesInformations<EmployeFiche>['sections'][number]['champs'][number]> = {},
) => ({
  cle,
  modifiable: false,
  motif: MOTIFS_LECTURE_SEULE.RESERVE_RH,
  type: 'TEXT' as const,
  obligatoire: false,
  valeursPossibles: [],
  libelle: null,
  ...modifications,
});

const DONNEES: MesInformations<EmployeFiche> = {
  employe: {
    id: 'e-1',
    matricule: 'A-001',
    prenom: 'Leïla',
    nom: 'Jaziri',
    emailPro: 'leila@a.tn',
    poste: 'Ingénieure',
    departementId: 'd-1',
    siteId: 's-1',
    gradeId: null,
    managerId: null,
    userId: 'u-1',
    statut: 'ACTIVE',
    dateEmbauche: '2020-01-01',
    dateSortie: null,
    reembaucheDeId: null,
    champsPersonnalises: { TAILLE_TSHIRT: 'M' },
    coordonneesLisibles: true,
    rythmeTravail: [2, 2, 2, 2, 2, 0, 0],
    telephone: '+216 20 000 000',
    telephonePersonnel: null,
    emailPersonnel: null,
    adresse: null,
    codePostal: null,
    ville: 'Tunis',
    pays: null,
    contactUrgenceNom: null,
    contactUrgenceLien: null,
    contactUrgenceTelephone: null,
  } as unknown as EmployeFiche,
  rattachements: {
    departement: 'Produit',
    equipe: 'Web',
    site: 'Tunis',
    grade: null,
    manager: null,
  },
  sections: [
    { id: 'identite', champs: [champ('matricule'), champ('prenom')] },
    { id: 'organisation', champs: [champ('poste'), champ('departement')] },
    {
      id: 'coordonnees',
      champs: [
        champ('telephone', { modifiable: true, motif: null }),
        champ('telephonePersonnel', { motif: MOTIFS_LECTURE_SEULE.NON_OUVERT }),
      ],
    },
    {
      id: 'personnalises',
      champs: [
        champ('TAILLE_TSHIRT', {
          modifiable: true,
          motif: null,
          type: 'LIST',
          valeursPossibles: ['S', 'M', 'L'],
          libelle: 'Taille de t-shirt',
        }),
      ],
    },
  ],
};

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(DONNEES);
});

describe('MesInformationsEcran — consultation seulement', () => {
  it('montre le dossier, rattachements en libellés', async () => {
    render(<MesInformationsEcran />);

    expect(await screen.findByText('Produit')).toBeInTheDocument();
    expect(screen.getByText('A-001')).toBeInTheDocument();
    expect(screen.getByText('+216 20 000 000')).toBeInTheDocument();
  });

  it('n’offre aucune saisie, même pour un champ que le serveur dirait ouvert', async () => {
    render(<MesInformationsEcran />);
    await screen.findByText('Produit');

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('ne montre plus les champs personnalisés', async () => {
    render(<MesInformationsEcran />);
    await screen.findByText('Produit');

    expect(screen.queryByText(/t-shirt/i)).not.toBeInTheDocument();
  });
});

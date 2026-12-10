import { MOTIFS_LECTURE_SEULE, type EmployeFiche, type MesInformations } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { MesInformationsEcran } from './mes-informations';
import { render, screen } from '@/test/render';

/**
 * Mes informations — `EMP-ESP-002` (HRP-070).
 *
 * Trois choses s'y vérifient : le formulaire est **construit depuis la
 * configuration** (`CA-1`), un champ fermé **dit pourquoi** et reste
 * atteignable au clavier (`CA-3`), et l'enregistrement n'envoie que ce qui a
 * été modifié — jamais le dossier entier, qui se ferait refuser en bloc à la
 * première case fermée.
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
  rattachements: { departement: 'Produit', site: 'Tunis', grade: null, manager: null },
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

describe('MesInformationsEcran — CA-1 : le formulaire suit la configuration', () => {
  it('ouvre ce que l’entreprise a ouvert et ferme le reste', async () => {
    render(<MesInformationsEcran />);

    const telephone = await screen.findByLabelText(/Téléphone professionnel/);
    expect(telephone).not.toHaveAttribute('readonly');

    expect(screen.getByLabelText(/Poste/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Matricule/)).toHaveAttribute('readonly');
  });

  it('montre la valeur des rattachements en libellé, pas en identifiant', async () => {
    render(<MesInformationsEcran />);

    expect(await screen.findByLabelText(/Département/)).toHaveValue('Produit');
  });

  it('rend un champ personnalisé selon son type déclaré — CA-5', async () => {
    render(<MesInformationsEcran />);

    const liste = await screen.findByLabelText(/Taille de t-shirt/);
    expect(liste.tagName).toBe('SELECT');
    expect(liste).toHaveValue('M');
  });
});

describe('MesInformationsEcran — CA-3 : un champ fermé dit pourquoi', () => {
  it('affiche la mention et la rattache au champ', async () => {
    render(<MesInformationsEcran />);

    const poste = await screen.findByLabelText(/Poste/);
    // Rattachée au champ : elle est annoncée au moment où il prend le focus,
    // et pas seulement visible à qui survole.
    expect(poste).toHaveAccessibleDescription(/ressources humaines/);
    expect(poste).toHaveAttribute('title', expect.stringContaining('ressources humaines'));
  });

  it('distingue le définitif du configurable', async () => {
    render(<MesInformationsEcran />);

    expect(await screen.findByLabelText(/Téléphone personnel/)).toHaveAccessibleDescription(
      /n’a pas ouvert ce champ/,
    );
  });

  it('laisse un champ fermé atteignable au clavier', async () => {
    render(<MesInformationsEcran />);

    const poste = await screen.findByLabelText(/Poste/);
    // `readOnly` et non `disabled` : un champ désactivé sort du parcours de
    // tabulation, et sa mention devient inatteignable sans souris.
    expect(poste).not.toBeDisabled();
  });
});

describe('MesInformationsEcran — enregistrement', () => {
  it('n’envoie que ce qui a changé', async () => {
    const utilisateur = userEvent.setup();
    render(<MesInformationsEcran />);

    const telephone = await screen.findByLabelText(/Téléphone professionnel/);
    await utilisateur.clear(telephone);
    await utilisateur.type(telephone, '+216 20 999 999');
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(apiFetch).toHaveBeenCalledWith('/moi/informations', {
      method: 'PATCH',
      body: { telephone: '+216 20 999 999' },
    });
  });

  it('confirme l’enregistrement', async () => {
    const utilisateur = userEvent.setup();
    render(<MesInformationsEcran />);

    const telephone = await screen.findByLabelText(/Téléphone professionnel/);
    await utilisateur.type(telephone, '0');
    await utilisateur.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(await screen.findByRole('status')).toHaveTextContent('enregistrées');
  });
});

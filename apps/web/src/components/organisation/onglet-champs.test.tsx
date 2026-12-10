import {
  PERMISSIONS,
  SCOPES,
  type ChampPersonnaliseFiche,
  type ContexteUtilisateur,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { OngletChamps } from './onglet-champs';
import { render, screen, waitFor } from '@/test/render';

/**
 * Onglet « Champs » de l'écran `CFG-SET-001` (HRP-035).
 *
 * Ce qui se vérifie ici n'est pas que l'écran protège — il ne protège rien,
 * et c'est tout l'objet du ticket — mais qu'il **dit la vérité sur ce que le
 * serveur fera** : les champs réservés aux RH sont nommés plutôt que tus, la
 * liste s'envoie entière, et un champ confidentiel ne se propose pas à
 * l'écriture de l'employé.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const CONTEXTE: ContexteUtilisateur = {
  userId: '01930000-0000-7000-8000-00000000a001',
  roles: ['tenant_admin'],
  permissions: {
    [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: SCOPES.ENTREPRISE,
    [PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER]: SCOPES.ENTREPRISE,
  } as ContexteUtilisateur['permissions'],
  entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
  destination: '/tableau-de-bord',
  mfaSetupRequired: false,
};

const TAILLE: ChampPersonnaliseFiche = {
  id: 'c-1',
  code: 'TAILLE_TSHIRT',
  libelle: 'Taille de t-shirt',
  type: 'LIST',
  obligatoire: false,
  sensible: false,
  modifiableParEmploye: true,
  valeursPossibles: ['S', 'M', 'L'],
  ordre: 0,
  statut: 'ACTIVE',
};

const CONFIGURATION = {
  champsModifiables: ['telephone'],
  ouvrables: ['telephone', 'adresse', 'ville'],
  reservesRh: ['poste', 'salaire'],
};

function router(champs: ChampPersonnaliseFiche[] = [TAILLE]): void {
  apiFetch.mockImplementation((chemin: string, options?: { method?: string }) => {
    if (chemin === '/moi/contexte') return Promise.resolve(CONTEXTE);
    if (options?.method && options.method !== 'GET') return Promise.resolve({});
    if (chemin.startsWith('/champs-modifiables-employe')) return Promise.resolve(CONFIGURATION);
    if (chemin.startsWith('/champs-personnalises')) return Promise.resolve(champs);
    return Promise.resolve([]);
  });
}

function rendre(peutConfigurer = true): void {
  render(
    <FournisseurContexte>
      <OngletChamps peutConfigurer={peutConfigurer} inclureArchives={false} />
    </FournisseurContexte>,
  );
}

describe('OngletChamps', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('liste les champs personnalisés avec leur type et leur accès', async () => {
    router();
    rendre();

    expect(await screen.findAllByText(/Taille de t-shirt/)).not.toHaveLength(0);
    expect(screen.getByText('Liste à choix')).toBeInTheDocument();
    expect(screen.getByText('Ouvert à l’employé')).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-3 — les champs réservés sont nommés, pas tus
  // -------------------------------------------------------------------------

  it('nomme les champs réservés aux RH plutôt que de les laisser absents — CA-3', async () => {
    router();
    rendre();

    // Un administrateur qui ne trouve pas « salaire » dans la liste conclut à
    // une panne. L'écran dit qu'il s'agit d'une décision.
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent(/Poste/);
    expect(note).toHaveTextContent(/Salaire/);

    // Et la case n'existe pas : une case cochable que le serveur refuse
    // ensuite serait une case menteuse.
    expect(screen.queryByRole('checkbox', { name: /^Poste$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /^Salaire$/ })).not.toBeInTheDocument();
  });

  it('rappelle que le refus vient du serveur', async () => {
    router();
    rendre();

    expect(await screen.findByText(/refus est posé par le serveur/i)).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // La liste s'envoie en entier
  // -------------------------------------------------------------------------

  it('envoie la liste complète, jamais un delta', async () => {
    router();
    rendre();

    const adresse = await screen.findByRole('checkbox', { name: 'Adresse' });
    expect(screen.getByRole('checkbox', { name: 'Téléphone professionnel' })).toBeChecked();

    await userEvent.click(adresse);
    await userEvent.click(screen.getByRole('button', { name: /Enregistrer les champs ouverts/i }));

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/champs-modifiables-employe', {
        method: 'PUT',
        body: { champs: ['adresse', 'telephone'] },
      }),
    );
  });

  it('n’offre ni case ni bouton à qui ne peut que lire', async () => {
    router();
    rendre(false);

    await screen.findAllByText(/Taille de t-shirt/);

    expect(
      screen.queryByRole('button', { name: /Enregistrer les champs ouverts/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Adresse' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Ajouter un champ/i })).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // CA-5 — confidentiel et ouvert à l'employé s'excluent
  // -------------------------------------------------------------------------

  it('ferme l’ouverture à l’employé dès qu’un champ est déclaré confidentiel — CA-5', async () => {
    router([]);
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: /Ajouter un champ/i }));

    const ouvert = screen.getByRole('checkbox', { name: /Modifiable par l’employé/i });
    await userEvent.click(ouvert);
    expect(ouvert).toBeChecked();

    await userEvent.click(screen.getByRole('checkbox', { name: /^Champ confidentiel/ }));

    // Le serveur refuserait la combinaison ; l'écran évite de la composer.
    expect(ouvert).not.toBeChecked();
    expect(ouvert).toBeDisabled();
  });

  it('ne demande ses valeurs qu’à un champ de type liste — CA-4', async () => {
    router([]);
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: /Ajouter un champ/i }));
    expect(screen.queryByLabelText(/Valeurs possibles/i)).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText(/^Type/i), 'LIST');
    expect(screen.getByLabelText(/Valeurs possibles/i)).toBeInTheDocument();
  });

  it('envoie une valeur par ligne à la création d’un champ liste', async () => {
    router([]);
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: /Ajouter un champ/i }));
    await userEvent.type(screen.getByLabelText(/^Code/i), 'contrat');
    await userEvent.selectOptions(screen.getByLabelText(/^Type/i), 'LIST');
    await userEvent.type(screen.getByLabelText(/^Libellé/i), 'Type de contrat');
    await userEvent.type(screen.getByLabelText(/Valeurs possibles/i), 'CDI\nCDD\n');
    await userEvent.click(screen.getByRole('button', { name: /^Enregistrer$/ }));

    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/champs-personnalises', {
        method: 'POST',
        body: expect.objectContaining({
          code: 'contrat',
          type: 'LIST',
          libelle: 'Type de contrat',
          valeursPossibles: ['CDI', 'CDD'],
        }),
      }),
    );
  });
});

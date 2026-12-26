import { PERMISSIONS, SCOPES, type ContexteUtilisateur, type EmployeFiche } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { FormulaireEmploye } from './formulaire-employe';
import { render, screen, waitFor, within } from '@/test/render';

/**
 * Écran `EMP-PRO-002` (HRP-039).
 *
 * Ce qui se vérifie ici tient en trois points, et aucun n'est une question de
 * mise en page :
 *
 *  • le **salaire** n'apparaît que là où la permission existe (`CA-2`) ;
 *  • un refus du serveur s'affiche **sous le champ qu'il désigne**, et la
 *    boucle de managers est **nommée** (`CA-3`) ;
 *  • le matricule et la date d'embauche ne se modifient pas — l'écran le dit
 *    en les fermant, le serveur le garantit en les refusant.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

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
  managerId: null,
  userId: null,
  statut: 'ACTIVE',
  dateEmbauche: '2026-03-01',
  dateSortie: null,
  reembaucheDeId: null,
  champsPersonnalises: {},
  coordonneesLisibles: true,
  rythmeTravail: [2, 2, 2, 2, 2, 0, 0],
  telephone: null,
  telephonePersonnel: null,
  emailPersonnel: null,
  adresse: null,
  codePostal: null,
  ville: null,
  pays: null,
  contactUrgenceNom: null,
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
  /** `false` : le serveur n'a pas rendu les coordonnées (`HRP-040`, CA-3). */
  coordonnees?: boolean;
  salaire?: { montant: string; devise: string; effetAu: string } | null;
}

function router(options: Options = {}): void {
  const permissions = options.permissions ?? [PERMISSIONS.EMPLOYES_FICHE_MODIFIER];
  apiFetch.mockImplementation((chemin: string, appel?: { method?: string }) => {
    if (appel?.method && appel.method !== 'GET') return Promise.resolve(EMPLOYE);
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(permissions));
    if (chemin === '/employes/prochain-matricule') return Promise.resolve({ code: 'E-0002' });
    if (chemin.endsWith('/salaire')) return Promise.resolve({ salaire: options.salaire ?? null });
    if (chemin.startsWith('/employes/'))
      return Promise.resolve({
        employe: { ...EMPLOYE, coordonneesLisibles: options.coordonnees ?? true },
        manager: null,
        onglets: ['informations'],
      });
    if (chemin === '/employes') return Promise.resolve([EMPLOYE]);
    if (chemin.startsWith('/sites'))
      return Promise.resolve([{ id: 's-1', nom: 'Siège', statut: 'ACTIVE' }]);
    if (chemin.startsWith('/departements'))
      return Promise.resolve([
        { id: 'd-1', nom: 'Tech', statut: 'ACTIVE' },
        { id: 'd-2', nom: 'RH', statut: 'ACTIVE' },
      ]);
    if (chemin.startsWith('/equipes'))
      return Promise.resolve([
        { id: 'q-1', nom: 'Développement', departementId: 'd-1', statut: 'ACTIVE' },
        { id: 'q-2', nom: 'Recrutement', departementId: 'd-2', statut: 'ACTIVE' },
      ]);
    if (chemin.startsWith('/roles-rh'))
      return Promise.resolve([
        { id: 'r-1', nom: 'Développeuse', equipeId: 'q-1', statut: 'ACTIVE' },
        { id: 'r-2', nom: 'Recruteuse', equipeId: 'q-2', statut: 'ACTIVE' },
      ]);
    return Promise.resolve([]);
  });
}

function rendre(employeId?: string): void {
  render(
    <FournisseurContexte>
      <FormulaireEmploye {...(employeId ? { employeId } : {})} />
    </FournisseurContexte>,
  );
}

/** Une liste déroulante, une fois l'option attendue arrivée du serveur. */
async function choix(libelle: RegExp, option: string): Promise<HTMLElement> {
  const liste = screen.getByLabelText(libelle);
  await within(liste).findByRole('option', { name: option });
  return liste;
}

describe('FormulaireEmploye', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    push.mockReset();
  });

  // -------------------------------------------------------------------------
  // CA-1 — création
  // -------------------------------------------------------------------------

  it('crée le dossier et bascule sur son formulaire de modification', async () => {
    router();
    rendre();

    await userEvent.type(await screen.findByLabelText(/^Prénom/), 'Amina');
    await userEvent.type(screen.getByLabelText(/^Nom/), 'Ben Salah');
    await userEvent.type(screen.getByLabelText(/Adresse professionnelle/), 'amina@a.tn');
    // Département, puis ses équipes, puis les rôles de l'équipe choisie.
    await userEvent.selectOptions(await choix(/^Département/, 'Tech'), 'd-1');
    await userEvent.selectOptions(await choix(/^Équipe/, 'Développement'), 'q-1');
    expect(screen.queryByRole('option', { name: 'Recrutement' })).not.toBeInTheDocument();
    await userEvent.selectOptions(await choix(/^Rôle RH/, 'Développeuse'), 'r-1');
    const embauche = new Date().toISOString().slice(0, 10);
    await userEvent.type(screen.getByLabelText(/Date d’embauche/), embauche);
    await userEvent.click(screen.getByRole('button', { name: 'Créer le dossier' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/employes/e-1'));

    const [chemin, appel] = apiFetch.mock.calls.find(([, o]) => o?.method === 'POST') ?? [];
    expect(chemin).toBe('/employes');
    expect(appel.body).toMatchObject({
      departementId: 'd-1',
      equipeId: 'q-1',
      roleId: 'r-1',
      poste: 'Développeuse',
      regimeHeures: 40,
      dateEmbauche: embauche,
    });
    // Attribué par le serveur : l'écran le montre, il ne l'envoie pas.
    expect(appel.body).not.toHaveProperty('matricule');
  });

  it('montre le matricule attribué, sans le laisser modifier', async () => {
    router();
    rendre();

    await waitFor(() => expect(screen.getByLabelText(/^Matricule/)).toHaveValue('E-0002'));
    expect(screen.getByLabelText(/^Matricule/)).toHaveAttribute('readonly');
  });

  it('accepte une embauche passée et s’arrête à la fin de l’année prochaine', async () => {
    router();
    rendre();

    const champ = await screen.findByLabelText(/Date d’embauche/);
    const annee = new Date().getUTCFullYear();
    for (const refusee of ['31/12/1949', `01/01/${String(annee + 2)}`]) {
      await userEvent.clear(champ);
      await userEvent.type(champ, refusee);
      expect(champ).toBeInvalid();
    }
    for (const admise of ['01/03/2015', `31/12/${String(annee + 1)}`]) {
      await userEvent.clear(champ);
      await userEvent.type(champ, admise);
      expect(champ).toBeValid();
    }
  });

  it('dit quels champs partent à l’approbation d’un autre responsable (quatre yeux)', async () => {
    router();
    const reel = apiFetch.getMockImplementation();
    apiFetch.mockImplementation((chemin: string, appel?: { method?: string }) =>
      appel?.method === 'PATCH'
        ? Promise.resolve({
            ...EMPLOYE,
            changement: {
              id: 'c-1',
              lignes: [
                { champ: 'poste', avant: 'Développeuse', apres: 'Architecte' },
                { champ: 'departementId', avant: 'Tech', apres: 'RH' },
              ],
            },
          })
        : reel?.(chemin, appel),
    );
    rendre('e-1');

    await userEvent.click(await screen.findByRole('button', { name: 'Enregistrer' }));

    expect(
      await screen.findByText(
        'Dossier enregistré. Le changement de poste, département attend l’approbation d’un autre responsable : il ne s’applique qu’une fois approuvé.',
      ),
    ).toBeInTheDocument();
  });

  it('rend le rythme de travail et renvoie la semaine modifiée (HRP-059)', async () => {
    router();
    rendre('e-1');

    const mercredi = await screen.findByRole('button', { name: 'Mercredi' });
    expect(screen.getByRole('button', { name: 'Lundi' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Samedi' })).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(mercredi);
    expect(mercredi).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Dossier enregistré'));

    const appel = apiFetch.mock.calls.find(([, o]) => o?.method === 'PATCH')?.[1];
    expect(appel.body.rythmeTravail).toEqual([2, 2, 0, 2, 2, 0, 0]);
  });

  it('ferme le matricule et la date d’embauche en modification', async () => {
    router();
    rendre('e-1');

    expect(await screen.findByLabelText(/^Matricule/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Date d’embauche/)).toBeDisabled();

    // Et ils ne repartent pas au serveur : ce que l'écran ferme, il ne
    // l'envoie pas non plus.
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Dossier enregistré'));

    const appel = apiFetch.mock.calls.find(([, o]) => o?.method === 'PATCH')?.[1];
    expect(appel.body).not.toHaveProperty('matricule');
    expect(appel.body).not.toHaveProperty('dateEmbauche');
  });

  // -------------------------------------------------------------------------
  // CA-2 — le salaire
  // -------------------------------------------------------------------------

  describe('CA-2 — le salaire ne s’affiche qu’avec sa permission', () => {
    it('n’affiche aucune section salaire sans la permission de lecture', async () => {
      router();
      rendre('e-1');

      await waitFor(() => expect(screen.getByLabelText(/^Prénom/)).toHaveValue('Amina'));
      expect(screen.queryByText('Salaire')).not.toBeInTheDocument();
      expect(apiFetch.mock.calls.some(([chemin]) => chemin.endsWith('/salaire'))).toBe(false);
    });

    it('l’affiche en lecture seule au porteur du seul droit de consultation', async () => {
      router({
        permissions: [PERMISSIONS.EMPLOYES_FICHE_MODIFIER, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
        salaire: { montant: '2500.00', devise: 'TND', effetAu: '2026-03-01' },
      });
      rendre('e-1');

      await waitFor(() => expect(screen.getByLabelText(/^Montant/)).toHaveValue('2500.00'));
      expect(screen.getByLabelText(/^Montant/)).toBeDisabled();
      expect(
        screen.queryByRole('button', { name: 'Enregistrer le salaire' }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent('pas le modifier');
    });

    it('l’ouvre à l’écriture au porteur du droit de modification', async () => {
      router({
        permissions: [
          PERMISSIONS.EMPLOYES_FICHE_MODIFIER,
          PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
          PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER,
        ],
        salaire: { montant: '2500.00', devise: 'TND', effetAu: '2026-03-01' },
      });
      rendre('e-1');

      // Attendre la **valeur** et non le bouton : la section s'affiche dès
      // que la permission est connue, le montant arrive avec sa requête.
      await waitFor(() => expect(screen.getByLabelText(/^Montant/)).toHaveValue('2500.00'));
      await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le salaire' }));

      const appel = apiFetch.mock.calls.find(([, o]) => o?.method === 'PUT');
      expect(appel?.[0]).toBe('/employes/e-1/salaire');
      expect(appel?.[1].body).toMatchObject({ montant: '2500.00', devise: 'TND' });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — les refus du serveur, sous le champ qu'ils désignent
  // -------------------------------------------------------------------------

  describe('CA-3 — la boucle de managers est nommée', () => {
    it('affiche la chaîne refusée sous le champ « manager »', async () => {
      router();
      rendre('e-1');
      await waitFor(() => expect(screen.getByLabelText(/^Prénom/)).toHaveValue('Amina'));

      const { ApiError } = await import('@/lib/api');
      apiFetch.mockImplementation((_chemin: string, appel?: { method?: string }) => {
        if (appel?.method === 'PATCH') {
          return Promise.reject(
            new ApiError('CONFLICT', 'manager loop', 409, [
              {
                field: 'managerId',
                rule: 'employe-boucle-manager',
                params: { chemin: 'Amina Ben Salah → Sami Trabelsi', longueur: 2 },
              },
            ]),
          );
        }
        return Promise.resolve(EMPLOYE);
      });

      await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));

      const alertes = await screen.findAllByRole('alert');
      expect(alertes.map((noeud) => noeud.textContent).join(' ')).toContain(
        'Amina Ben Salah → Sami Trabelsi',
      );
    });
  });
});

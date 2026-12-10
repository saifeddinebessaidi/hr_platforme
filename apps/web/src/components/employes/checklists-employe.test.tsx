import {
  PERMISSIONS,
  SCOPES,
  type ChecklistFiche,
  type ContexteUtilisateur,
  type TacheFiche,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { ChecklistsEmploye } from './checklists-employe';
import { render, screen } from '@/test/render';

/**
 * Écran `EMP-LIF-001` (HRP-055).
 *
 * L'écran ne décide rien : c'est le serveur qui dit, tâche par tâche, si elle
 * est cochable et si elle est en retard. Ce qui se vérifie ici est qu'il s'y
 * range — toutes les tâches montrées (`CA-5`), seules les siennes actives.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const tache = (partiel: Partial<TacheFiche> = {}): TacheFiche => ({
  id: 't-1',
  libelle: 'Préparer le poste de travail',
  responsableId: 'e-9',
  responsableNom: 'Sami Trabelsi',
  roleOrigine: 'manager',
  echeance: '2026-04-01',
  statut: 'A_FAIRE',
  faiteLe: null,
  faitePar: null,
  automatique: false,
  position: 0,
  enRetard: false,
  cochable: false,
  ...partiel,
});

const checklist = (taches: TacheFiche[]): ChecklistFiche => ({
  id: 'c-1',
  employeId: 'e-1',
  type: 'INTEGRATION',
  statut: 'EN_COURS',
  dateReference: '2026-04-01',
  termineeLe: null,
  taches,
});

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

function router(listes: ChecklistFiche[], droits: readonly string[] = []): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    return Promise.resolve(listes);
  });
}

const rendre = (): void => {
  render(
    <FournisseurContexte>
      <ChecklistsEmploye employeId="e-1" />
    </FournisseurContexte>,
  );
};

describe('ChecklistsEmploye', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('CA-5 — montre toutes les tâches, pas seulement les siennes', async () => {
    router(
      [
        checklist([
          tache({ id: 't-1', libelle: 'La mienne', cochable: true }),
          tache({ id: 't-2', libelle: 'Celle du voisin', cochable: false }),
        ]),
      ],
      [PERMISSIONS.EMPLOYES_CHECKLIST_COCHER],
    );
    rendre();

    expect(await screen.findByLabelText('La mienne')).toBeEnabled();
    expect(screen.getByLabelText('Celle du voisin')).toBeDisabled();
  });

  it('CA-4 — une tâche automatique est montrée et jamais cochable', async () => {
    router(
      [
        checklist([
          tache({ libelle: 'Désactivation du compte', automatique: true, cochable: false }),
        ]),
      ],
      [PERMISSIONS.EMPLOYES_CHECKLIST_COCHER, PERMISSIONS.EMPLOYES_CHECKLIST_CONFIGURER],
    );
    rendre();

    expect(await screen.findByText('Automatique')).toBeInTheDocument();
    expect(screen.getByLabelText('Désactivation du compte')).toBeDisabled();
  });

  it('CA-3 — le retard se dit par un mot, pas par la seule couleur', async () => {
    router([checklist([tache({ enRetard: true })])]);
    rendre();

    expect(await screen.findByText('En retard')).toBeInTheDocument();
  });

  it('coche par l’API, puis recharge pour voir la clôture éventuelle', async () => {
    router([checklist([tache({ cochable: true })])], [PERMISSIONS.EMPLOYES_CHECKLIST_COCHER]);
    rendre();

    await userEvent.click(await screen.findByLabelText('Préparer le poste de travail'));

    expect(apiFetch).toHaveBeenCalledWith(
      '/checklists/taches/t-1',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ faite: true }) }),
    );
  });

  it('sans le droit de cocher, rien n’est actif', async () => {
    router([checklist([tache({ cochable: true })])]);
    rendre();

    expect(await screen.findByLabelText('Préparer le poste de travail')).toBeDisabled();
  });

  it('dit qu’une tâche n’a pas de responsable plutôt que de laisser un vide', async () => {
    router([checklist([tache({ responsableId: null, responsableNom: null })])]);
    rendre();

    expect(await screen.findByText('Sans responsable')).toBeInTheDocument();
  });

  it('annonce l’absence de checklist', async () => {
    router([]);
    rendre();

    expect(await screen.findByText('Aucune checklist pour ce dossier.')).toBeInTheDocument();
  });
});

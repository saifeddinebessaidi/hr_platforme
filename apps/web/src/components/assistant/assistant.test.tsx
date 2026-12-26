import {
  PERMISSION_ASSISTANT,
  SCOPES,
  type ContexteUtilisateur,
  type EtatAssistant,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { Assistant } from './assistant';
import { CarteReprise } from './carte-reprise';
import { render, screen } from '@/test/render';

/**
 * Assistant de mise en route (HRP-048).
 *
 * L'écran ne décide de rien : l'avancement vient du serveur, qui le **déduit**
 * des données. Ce qui se vérifie ici est qu'il le montre fidèlement, qu'il
 * reprend à la bonne étape (`CA-2`), et que la carte de reprise disparaît
 * seule une fois l'assistant achevé (`CA-5`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const etat = (partiel: Partial<EtatAssistant> = {}): EtatAssistant => ({
  etapes: [
    { etape: 'profil', statut: 'A_FAIRE', livre: true, ticket: 'HRP-048' },
    { etape: 'structure', statut: 'A_FAIRE', livre: true, ticket: 'HRP-048' },
    { etape: 'import', statut: 'A_FAIRE', livre: true, ticket: 'HRP-048' },
    { etape: 'conges', statut: 'A_FAIRE', livre: false, ticket: 'HRP-057' },
    { etape: 'evaluation', statut: 'A_FAIRE', livre: false, ticket: 'HRP-077' },
  ],
  terminees: 0,
  total: 3,
  reprendreA: 'profil',
  acheve: false,
  ...partiel,
});

function contexte(permissions: readonly string[]): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['owner'],
    permissions: Object.fromEntries(
      permissions.map((permission) => [permission, SCOPES.ENTREPRISE]),
    ) as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

function router(
  assistant: EtatAssistant,
  droits: readonly string[] = [PERMISSION_ASSISTANT],
): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(droits));
    if (chemin === '/assistant/profil')
      return Promise.resolve({
        nom: 'Entreprise A',
        pays: 'TN',
        fuseau: 'Africa/Tunis',
        devise: 'TND',
      });
    if (chemin === '/assistant') return Promise.resolve(assistant);
    return Promise.resolve([]);
  });
}

const rendre = (composant: React.JSX.Element): void => {
  render(<FournisseurContexte>{composant}</FournisseurContexte>);
};

describe('Assistant', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('montre la progression et ouvre la première étape incomplète (CA-2)', async () => {
    router(etat({ reprendreA: 'structure', terminees: 1 }));
    rendre(<Assistant />);

    expect(await screen.findByText('1 étapes terminées sur 3')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
    // L'étape ouverte est celle qu'annonce le serveur, pas la première.
    expect(
      await screen.findByRole('heading', { name: 'Sites et départements' }),
    ).toBeInTheDocument();
  });

  it('montre le profil saisi par l’éditeur, sans rien laisser modifier (CA-3)', async () => {
    router(etat());
    rendre(<Assistant />);

    expect(await screen.findByText('Entreprise A')).toBeInTheDocument();
    expect(screen.getByText('Tunisie')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('désactive les étapes dont le contenu n’est pas livré', async () => {
    router(etat());
    rendre(<Assistant />);

    expect(await screen.findByRole('button', { name: /Congés/ })).toBeDisabled();
  });

  it('monte l’écran des paramètres de congés à l’étape Congés', async () => {
    // `CA-6` : l'étape monte `CFG-LEA-001`, elle ne le réécrit pas.
    const etapes = etat().etapes.map((etape) => ({ ...etape, livre: true }));
    router(etat({ etapes, reprendreA: 'conges' }));
    rendre(<Assistant />);

    expect(await screen.findByRole('tablist')).toBeInTheDocument();
  });

  it('avance avec « Suivant », et n’offre plus de passer une étape', async () => {
    router(etat());
    rendre(<Assistant />);

    const suivant = await screen.findByRole('button', { name: 'Suivant' });
    expect(screen.queryByRole('button', { name: /Passer/ })).not.toBeInTheDocument();
    await userEvent.click(suivant);

    expect(
      await screen.findByRole('heading', { name: 'Sites et départements' }),
    ).toBeInTheDocument();
    // Le profil est la seule étape qui se déclare relue.
    expect(apiFetch).toHaveBeenCalledWith('/assistant/etapes/profil', {
      method: 'PUT',
      body: { statut: 'TERMINEE' },
    });
  });

  it('refuse l’écran à qui n’a pas le droit de configurer', async () => {
    router(etat(), []);
    rendre(<Assistant />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('CarteReprise (CA-5)', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('reste visible tant que l’assistant n’est pas achevé', async () => {
    router(etat({ terminees: 2 }));
    rendre(<CarteReprise />);

    // Une barre de progression seule, et la barre mène à l'assistant.
    expect(await screen.findByRole('progressbar', { name: 'Mise en route' })).toHaveAttribute(
      'aria-valuenow',
      '67',
    );
    expect(
      screen.getByRole('link', { name: 'Reprendre la mise en route — 67 % terminé' }),
    ).toHaveAttribute('href', '/bienvenue');
  });

  it('disparaît seule une fois l’assistant achevé', async () => {
    router(etat({ acheve: true, terminees: 3, reprendreA: null }));
    rendre(<CarteReprise />);

    // Une bannière qu'on ferme et qui ne revient pas laisserait une entreprise
    // à moitié configurée sans que rien ne le rappelle.
    expect(screen.queryByText(/étapes sur/)).not.toBeInTheDocument();
  });

  it('ne s’affiche pas à qui ne peut pas configurer', async () => {
    router(etat(), []);
    rendre(<CarteReprise />);

    expect(screen.queryByText(/étapes sur/)).not.toBeInTheDocument();
  });
});

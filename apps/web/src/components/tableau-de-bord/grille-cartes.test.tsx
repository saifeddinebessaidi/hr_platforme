import { PERMISSIONS, SCOPES, type ContexteUtilisateur } from '@hrp/shared';
import type * as ClientApi from '@/lib/api';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { cartesPour, type CarteTableauDeBord } from './cartes';
import { GrilleCartes } from './grille-cartes';
import { render, screen } from '@/test/render';

/**
 * Cadre du tableau de bord `PLT-DSH-001` (HRP-031).
 *
 * Ce qui s'éprouve ici est le **cadre**, pas les cartes : il filtre par les
 * permissions, et il a un état vide utile quand il ne reste rien.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const CONTEXTE: ContexteUtilisateur = {
  userId: '01930000-0000-7000-8000-00000000a001',
  roles: ['employee'],
  permissions: { [PERMISSIONS.MOI_DOSSIER_CONSULTER]: SCOPES.PROPRE },
  entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
  destination: '/moi',
  mfaSetupRequired: false,
};

const afficher = (cartes?: readonly CarteTableauDeBord[]): ReturnType<typeof render> =>
  render(
    <FournisseurContexte>
      <GrilleCartes {...(cartes ? { cartes } : {})} />
    </FournisseurContexte>,
  );

describe('Tableau de bord — cadre à cartes', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue(CONTEXTE);
  });

  it('rend la carte des notifications, et plus de raccourcis', async () => {
    afficher();

    expect(
      await screen.findByRole('heading', { name: 'Notifications', level: 2 }),
    ).toBeInTheDocument();
    // Les raccourcis doublaient le menu : ils ont été retirés.
    expect(screen.queryByRole('heading', { name: 'Raccourcis' })).not.toBeInTheDocument();
  });

  // CA-5
  it('affiche un état vide utile quand aucune carte n’est disponible', async () => {
    afficher([]);

    expect(await screen.findByText('Rien ne vous attend pour l’instant')).toBeInTheDocument();
  });

  it('attend le contexte plutôt que d’afficher un cadre qui se remplira', () => {
    apiFetch.mockReturnValue(new Promise(() => undefined));
    afficher();

    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });

  describe('filtrage du registre', () => {
    const carte = (id: string, permission: string | null): CarteTableauDeBord => ({
      id,
      permissionRequise: permission as CarteTableauDeBord['permissionRequise'],
      Rendu: () => null,
    });

    it('garde les cartes ouvertes à tous', () => {
      expect(cartesPour(new Set(), [carte('a', null)]).map((c) => c.id)).toEqual(['a']);
    });

    it('écarte celles dont la permission n’est pas détenue', () => {
      const registre = [carte('a', null), carte('b', PERMISSIONS.EMPLOYES_FICHE_CONSULTER)];

      expect(cartesPour(new Set(), registre).map((c) => c.id)).toEqual(['a']);
      expect(
        cartesPour(new Set([PERMISSIONS.EMPLOYES_FICHE_CONSULTER]), registre).map((c) => c.id),
      ).toEqual(['a', 'b']);
    });
  });
});

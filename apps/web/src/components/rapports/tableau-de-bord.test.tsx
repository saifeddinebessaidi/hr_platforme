import { PERMISSIONS, INDICATEURS, type TableauDeBord } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { TableauDeBordRapports } from './tableau-de-bord';
import { fireEvent, render, screen, within } from '@/test/render';

/**
 * Écran `REP-DSH-001` — tableau de bord analytique RH (HRP-096).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : les sections telles
 * que le serveur les range (`CA-1`), la définition qui s'ouvre sans quitter
 * l'écran (`CA-2`), la porte choisie par les droits (`CA-3`), la période qui
 * part dans l'URL (`CA-4`), le lien vers le détail (`CA-5`), la mention de
 * masquage (`CA-7`) et la table qui double le graphique (`CA-8`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { permissions, push } = vi.hoisted(() => ({ permissions: vi.fn(), push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/rapports',
  useSearchParams: () => new URLSearchParams('debut=2026-01-01&fin=2026-12-31'),
}));

vi.mock('@/components/layout/contexte-utilisateur', () => ({
  usePermissions: permissions,
}));

function carte(code: keyof typeof INDICATEURS, valeur: number | null, masque = false) {
  return {
    ...INDICATEURS[code],
    reference:
      INDICATEURS[code].temporalite === 'INSTANT'
        ? { type: 'INSTANT' as const, date: '2026-12-06' }
        : {
            type: 'PERIODE' as const,
            debut: '2026-01-01',
            fin: '2026-12-31',
            bornes: 'INCLUSES' as const,
          },
    population: 16,
    valeur,
    masque,
    motifMasquage: masque ? ('EFFECTIF_INSUFFISANT' as const) : null,
    compositionMasquee: masque,
    series: [],
  };
}

const BORD: TableauDeBord = {
  periode: { debut: '2026-01-01', fin: '2026-12-31', bornes: 'INCLUSES' },
  instant: '2026-12-06',
  perimetre: { departement: null, site: null },
  population: 16,
  sections: [
    {
      code: 'EFFECTIFS',
      libelle: 'Effectifs',
      indicateurs: [
        carte('effectif', 16),
        carte('turnover', 1_379),
        {
          ...carte('repartition_departement', 16),
          series: [
            {
              cle: 'd-1',
              libelle: 'Produit',
              population: 14,
              valeur: 14,
              masque: false,
              motifMasquage: null,
            },
            {
              cle: 'd-2',
              libelle: 'Juridique',
              population: 2,
              valeur: null,
              masque: true,
              motifMasquage: 'EFFECTIF_INSUFFISANT',
            },
          ],
        },
      ],
    },
    {
      code: 'ALERTES',
      libelle: 'Alertes',
      indicateurs: [carte('demandes_en_attente', 2), carte('documents_expirant', null, true)],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER]));
  apiFetch.mockImplementation((chemin: string) =>
    chemin.startsWith('/rapports') ? Promise.resolve(BORD) : Promise.resolve([]),
  );
});

describe('REP-DSH-001', () => {
  it('rend les sections telles que le serveur les range — CA-1', async () => {
    render(<TableauDeBordRapports />);

    expect(await screen.findByRole('heading', { name: 'Effectifs' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Alertes' })).toBeInTheDocument();
    expect(screen.getByText(/16 personne/)).toBeInTheDocument();
  });

  it('ouvre la définition et la formule sans quitter l’écran — CA-2', async () => {
    render(<TableauDeBordRapports />);
    const definitions = await screen.findAllByText('Définition');

    await userEvent.click(definitions[0] as HTMLElement);

    expect(screen.getByText(INDICATEURS.effectif.definition)).toBeVisible();
    expect(screen.getAllByText(/bornes incluses/).length).toBeGreaterThan(0);
  });

  /*
   * `CA-2` — une alerte dit « à ce jour » et jamais la période sélectionnée :
   * la référence vient du serveur, l'écran ne la recompose pas.
   */
  it('dit « état au » pour une alerte, et « période » pour le reste', async () => {
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    // Les deux alertes du jeu de données, et elles seules.
    expect(screen.getAllByText('État au 2026-12-06')).toHaveLength(2);
  });

  it('emprunte la porte des RH quand le droit est là — CA-3', async () => {
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/rapports/tableau-de-bord'),
      expect.anything(),
    );
  });

  it('emprunte celle de l’équipe quand c’est le seul droit — CA-3', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER]));
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/rapports/equipe/tableau-de-bord'),
      expect.anything(),
    );
  });

  it('ne charge pas les référentiels sans le droit de les lire', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER]));
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    expect(apiFetch).not.toHaveBeenCalledWith('/departements', expect.anything());
    expect(screen.queryByLabelText('Département')).not.toBeInTheDocument();
  });

  it('écrit la période dans l’URL plutôt que dans un état de composant — CA-4', async () => {
    render(<TableauDeBordRapports />);
    const debut = await screen.findByLabelText('Du');

    fireEvent.change(debut, { target: { value: '2026-07-01' } });

    expect(push).toHaveBeenCalledWith('/rapports?debut=2026-07-01&fin=2026-12-31');
  });

  it('mène au détail de l’indicateur, période comprise — CA-5', async () => {
    render(<TableauDeBordRapports />);
    const lien = await screen.findByRole('link', { name: INDICATEURS.effectif.libelle });

    expect(lien).toHaveAttribute('href', '/rapports/effectif?debut=2026-01-01&fin=2026-12-31');
  });

  it('dit pourquoi une valeur est masquée plutôt que d’afficher un tiret — CA-7', async () => {
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Alertes' });

    expect(screen.getByText(/moins de cinq personnes/)).toBeInTheDocument();
  });

  /*
   * `CA-8` — le graphique est décoratif au sens strict : tout ce qu'il montre
   * se lit dans la table, et une ligne masquée y reste nommée.
   */
  it('double le graphique d’une table, et masque la ligne sous le seuil — CA-8', async () => {
    render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    const table = screen.getByRole('table', {
      name: `Répartition — ${INDICATEURS.repartition_departement.libelle}`,
    });
    expect(within(table).getByRole('rowheader', { name: 'Produit' })).toBeInTheDocument();
    expect(within(table).getByText('14')).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: 'Juridique' })).toBeInTheDocument();
    expect(within(table).getByText('Masqué')).toBeInTheDocument();
  });

  it('ne pose aucune violation d’accessibilité', async () => {
    const { container } = render(<TableauDeBordRapports />);
    await screen.findByRole('heading', { name: 'Effectifs' });

    attendreAucuneViolation(container, 'REP-DSH-001');
  });
});

import {
  INDICATEURS,
  PERMISSIONS,
  type CompositionIndicateur,
  type ResultatIndicateur,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { DetailIndicateur } from './detail-indicateur';
import { render, screen, within } from '@/test/render';

/**
 * Écran `REP-DET-001` — détail et export d'un indicateur (`HRP-097`).
 *
 * Ce qui s'y vérifie est ce sur quoi le ticket engage : le chiffre, le
 * graphique, les filtres et la définition (`CA-1`), la composition et ses
 * colonnes soumises aux permissions (`CA-2`), l'export réservé à qui le
 * détient (`CA-4`), et la composition qui **ne se demande pas** sous le
 * seuil (`CA-6`).
 */

const { apiFetch, apiTelecharger } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiTelecharger: vi.fn(),
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch, apiTelecharger };
});

const { permissions, push, recherche } = vi.hoisted(() => ({
  permissions: vi.fn(),
  push: vi.fn(),
  recherche: { valeur: 'debut=2026-01-01&fin=2026-12-31' },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/rapports/turnover',
  useSearchParams: () => new URLSearchParams(recherche.valeur),
}));

vi.mock('@/components/layout/contexte-utilisateur', () => ({ usePermissions: permissions }));

const TURNOVER: ResultatIndicateur = {
  ...INDICATEURS.turnover,
  reference: { type: 'PERIODE', debut: '2026-01-01', fin: '2026-12-31', bornes: 'INCLUSES' },
  population: 16,
  valeur: 1_379,
  masque: false,
  motifMasquage: null,
  compositionMasquee: false,
  series: [],
};

const COMPOSITION: CompositionIndicateur = {
  code: 'turnover',
  libelle: INDICATEURS.turnover.libelle,
  type: 'EMPLOYE',
  libelleLigne: 'Une personne partie pendant la période.',
  colonnes: [
    { cle: 'matricule', entete: 'Matricule' },
    { cle: 'nom', entete: 'Nom' },
    { cle: 'dateDepart', entete: 'Date de départ', format: 'DATE' },
  ],
  items: [
    { id: 'e-1', valeurs: { matricule: 'E-001', nom: 'Martin', dateDepart: '2026-03-31' } },
    { id: 'e-2', valeurs: { matricule: 'E-002', nom: 'Durand', dateDepart: '2026-06-30' } },
  ],
  total: 42,
  page: 1,
  pageSize: 25,
};

function repondre(chemin: string): Promise<unknown> {
  if (chemin.includes('/composition')) return Promise.resolve(COMPOSITION);
  if (chemin.includes('/indicateurs/')) return Promise.resolve(TURNOVER);
  return Promise.resolve([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  permissions.mockReturnValue(
    new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.RAPPORTS_RH_EXPORTER]),
  );
  apiFetch.mockImplementation(repondre);
  apiTelecharger.mockResolvedValue(undefined);
});

describe('REP-DET-001', () => {
  it('montre le chiffre, les filtres appliqués et la définition — CA-1', async () => {
    render(<DetailIndicateur code="turnover" />);

    expect(
      await screen.findByRole('heading', { name: INDICATEURS.turnover.libelle }),
    ).toBeInTheDocument();
    expect(screen.getByText('13,79 %')).toBeInTheDocument();
    expect(screen.getByLabelText('Du')).toHaveValue('01/01/2026');
    expect(screen.getByText(INDICATEURS.turnover.definition)).toBeVisible();
    expect(screen.getByText(/bornes incluses/)).toBeVisible();
  });

  it('liste les enregistrements qui composent le chiffre — CA-2', async () => {
    render(<DetailIndicateur code="turnover" />);
    const table = await screen.findByRole('table');

    expect(within(table).getByRole('columnheader', { name: 'Matricule' })).toBeInTheDocument();
    expect(within(table).getByText('E-001')).toBeInTheDocument();
    expect(within(table).getByText('Durand')).toBeInTheDocument();
    expect(screen.getByText(/42 enregistrements — Une personne partie/)).toBeInTheDocument();
  });

  /*
   * Les colonnes viennent du serveur : celle qu'une permission ferme est
   * **absente** et non vide (`HRP-040`), et l'écran n'a rien à décider.
   */
  it('ne rend que les colonnes servies par le serveur — CA-2', async () => {
    render(<DetailIndicateur code="turnover" />);
    const table = await screen.findByRole('table');

    expect(within(table).queryByRole('columnheader', { name: 'Salaire' })).not.toBeInTheDocument();
    expect(within(table).getAllByRole('columnheader')).toHaveLength(3);
  });

  it('exporte en reprenant les filtres de l’écran, jamais la page — CA-3', async () => {
    render(<DetailIndicateur code="turnover" />);
    const bouton = await screen.findByRole('button', { name: 'Exporter en CSV' });

    await userEvent.click(bouton);

    expect(apiTelecharger).toHaveBeenCalledWith(
      '/rapports/indicateurs/turnover/export?debut=2026-01-01&fin=2026-12-31',
      'rapport-turnover.csv',
    );
  });

  it('n’offre pas l’export à qui ne le détient pas — CA-4', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER]));
    render(<DetailIndicateur code="turnover" />);
    await screen.findByRole('heading', { name: INDICATEURS.turnover.libelle });

    expect(screen.queryByRole('button', { name: 'Exporter en CSV' })).not.toBeInTheDocument();
  });

  /*
   * `CA-6` — et le point n'est pas seulement la mention : l'écran **ne
   * demande pas** une composition que le serveur refusera, le drapeau venant
   * de lui et n'étant pas recalculé ici.
   */
  it('dit pourquoi la composition est fermée, et ne la demande pas — CA-6', async () => {
    apiFetch.mockImplementation((chemin: string) =>
      chemin.includes('/indicateurs/turnover?')
        ? Promise.resolve({
            ...TURNOVER,
            population: 2,
            valeur: null,
            masque: true,
            motifMasquage: 'EFFECTIF_INSUFFISANT',
            compositionMasquee: true,
          })
        : repondre(chemin),
    );

    render(<DetailIndicateur code="turnover" />);
    await screen.findByText(/Composition masquée/);

    expect(screen.getAllByText(/moins de cinq personnes/).length).toBeGreaterThan(0);
    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/composition'),
      expect.anything(),
    );
  });

  it('emprunte la porte de l’équipe quand c’est le seul droit', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER]));
    render(<DetailIndicateur code="turnover" />);
    await screen.findByRole('heading', { name: INDICATEURS.turnover.libelle });

    expect(apiFetch).toHaveBeenCalledWith(
      expect.stringContaining('/rapports/equipe/indicateurs/turnover'),
      expect.anything(),
    );
  });

  it('pagine la composition par l’URL — CA-2', async () => {
    render(<DetailIndicateur code="turnover" />);
    const suivante = await screen.findByRole('button', { name: 'Page suivante' });

    await userEvent.click(suivante);

    expect(push).toHaveBeenCalledWith('/rapports/turnover?debut=2026-01-01&fin=2026-12-31&page=2');
  });

  it('ramène au tableau de bord avec la période', async () => {
    render(<DetailIndicateur code="turnover" />);
    const retour = await screen.findByRole('link', { name: /Retour au tableau de bord/ });

    expect(retour).toHaveAttribute('href', '/rapports?debut=2026-01-01&fin=2026-12-31');
  });

  it('ramène à l’accueil quand on en vient', async () => {
    recherche.valeur = 'debut=2026-01-01&fin=2026-12-31&depuis=accueil';
    try {
      render(<DetailIndicateur code="turnover" />);
      const retour = await screen.findByRole('link', { name: /Retour au tableau de bord/ });

      expect(retour).toHaveAttribute('href', '/tableau-de-bord');
      // `depuis` n'est pas un filtre : l'API ne le reçoit pas.
      expect(apiFetch.mock.calls.some(([chemin]) => String(chemin).includes('depuis'))).toBe(false);
    } finally {
      recherche.valeur = 'debut=2026-01-01&fin=2026-12-31';
    }
  });

  it('ne pose aucune violation d’accessibilité', async () => {
    const { container } = render(<DetailIndicateur code="turnover" />);
    await screen.findByRole('table');

    attendreAucuneViolation(container, 'REP-DET-001');
  });
});

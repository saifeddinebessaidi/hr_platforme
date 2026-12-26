import { INDICATEURS, PERMISSIONS, type TableauDeBord } from '@hrp/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { VueEnsemble } from './vue-ensemble';
import { render, screen, within } from '@/test/render';

/**
 * Vue d'ensemble du tableau de bord `PLT-DSH-001`.
 *
 * Ce qui s'y vérifie : la porte choisie par les droits, un indicateur absent
 * de la réponse qui n'est pas dessiné, le masquage dit et non remplacé par un
 * zéro, et l'effectif par département trié et lisible sans le dessin.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const { permissions } = vi.hoisted(() => ({ permissions: vi.fn() }));

vi.mock('@/components/layout/contexte-utilisateur', () => ({
  usePermissions: permissions,
}));

function carte(
  code: keyof typeof INDICATEURS,
  valeur: number | null,
  options: {
    masque?: boolean;
    series?: TableauDeBord['sections'][number]['indicateurs'][number]['series'];
  } = {},
) {
  const masque = options.masque ?? false;
  return {
    ...INDICATEURS[code],
    reference:
      INDICATEURS[code].temporalite === 'INSTANT'
        ? { type: 'INSTANT' as const, date: '2026-12-09' }
        : {
            type: 'PERIODE' as const,
            debut: '2026-01-01',
            fin: '2026-12-09',
            bornes: 'INCLUSES' as const,
          },
    population: 42,
    valeur: masque ? null : valeur,
    masque,
    motifMasquage: masque ? ('EFFECTIF_INSUFFISANT' as const) : null,
    compositionMasquee: masque,
    series: options.series ?? [],
  };
}

const ligne = (cle: string, libelle: string, valeur: number | null) => ({
  cle,
  libelle,
  population: valeur ?? 2,
  valeur,
  masque: valeur === null,
  motifMasquage: valeur === null ? ('EFFECTIF_INSUFFISANT' as const) : null,
});

const BORD: TableauDeBord = {
  periode: { debut: '2026-01-01', fin: '2026-12-09', bornes: 'INCLUSES' },
  instant: '2026-12-09',
  perimetre: { departement: null, site: null },
  population: 42,
  sections: [
    {
      code: 'EFFECTIFS',
      libelle: 'Effectifs',
      indicateurs: [
        carte('effectif', 40),
        carte('entrees', 6),
        carte('sorties', 2),
        carte('turnover', 500),
        carte('repartition_departement', 40, {
          series: [
            ligne('d-1', 'Finance', 8),
            ligne('d-2', 'Juridique', null),
            ligne('d-3', 'Production', 30),
          ],
        }),
      ],
    },
    {
      code: 'CONGES',
      libelle: 'Congés',
      indicateurs: [
        carte('absents_aujourdhui', 3),
        carte('absence_jours', 425),
        carte('solde_moyen', 1800),
        carte('absences_a_venir', 5),
      ],
    },
    {
      code: 'ALERTES',
      libelle: 'Alertes',
      indicateurs: [carte('evaluations_en_retard', 0), carte('demandes_en_attente', 4)],
    },
  ],
};

describe('Vue d’ensemble du tableau de bord', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER]));
    apiFetch.mockResolvedValue(BORD);
  });

  it('lit l’entreprise par la porte RH, du premier du mois à aujourd’hui, en un appel', async () => {
    render(<VueEnsemble />);
    await screen.findByText('Effectif par département');

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const chemin = String(apiFetch.mock.calls[0]?.[0]);
    expect(chemin).toMatch(
      /^\/rapports\/tableau-de-bord\?debut=\d{4}-\d{2}-01&fin=\d{4}-\d{2}-\d{2}$/,
    );
  });

  it('lit l’équipe par la porte du manager', async () => {
    permissions.mockReturnValue(new Set([PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER]));
    render(<VueEnsemble />);
    await screen.findByText('Effectif par département');

    expect(String(apiFetch.mock.calls[0]?.[0])).toMatch(/^\/rapports\/equipe\/tableau-de-bord\?/);
  });

  it('ne rend rien et n’appelle rien sans droit de lecture des rapports', () => {
    permissions.mockReturnValue(new Set());
    const { container } = render(<VueEnsemble />);

    expect(container).toBeEmptyDOMElement();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('affiche l’effectif et les absents du jour tels que le serveur les rend', async () => {
    render(<VueEnsemble />);

    const effectif = await screen.findByRole('link', { name: /^Effectif/ });
    expect(effectif).toHaveTextContent('40');
    expect(screen.getByRole('link', { name: /^En congé aujourd’hui/ })).toHaveTextContent('3');
    expect(screen.getByRole('link', { name: /^Turnover/ })).toHaveTextContent('5 %');
  });

  it('trie les départements, et dit le masquage au lieu d’afficher zéro', async () => {
    render(<VueEnsemble />);

    const panneau = (await screen.findByText('Effectif par département')).closest('section');
    const lignes = within(panneau as HTMLElement).getAllByRole('listitem');

    expect(lignes.map((l) => l.textContent)).toEqual([
      'Production30',
      'Finance8',
      'JuridiqueMasqué',
    ]);
  });

  it('ne dessine pas ce que le serveur n’a pas rendu', async () => {
    render(<VueEnsemble />);
    await screen.findByText('Effectif par département');

    // Ni performance, ni documents : la réponse ne les porte pas.
    expect(screen.queryByText('Performance')).not.toBeInTheDocument();
    expect(screen.queryByText(INDICATEURS.documents_expirant.libelle)).not.toBeInTheDocument();
    // Et aucun mode de travail : la donnée n'existe pas dans le modèle.
    expect(screen.queryByText(/télétravail/i)).not.toBeInTheDocument();
  });

  it('passe le filet d’accessibilité', async () => {
    const { container } = render(<VueEnsemble />);
    await screen.findByText('Effectif par département');

    attendreAucuneViolation(container, 'Vue d’ensemble');
  });

  describe('Absents cette semaine', () => {
    const absence = (
      nom: string,
      debut: string,
      fin: string,
      statut: 'VALIDEE' | 'EN_ATTENTE' = 'VALIDEE',
    ) => ({
      demandeId: `d-${nom}`,
      employeId: `e-${nom}`,
      nom,
      typeCode: 'CP',
      typeLibelle: 'Congés payés',
      typeCouleur: '#4f46e5',
      debut,
      fin,
      statut,
    });

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 9, 10));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function servir(calendriers: Record<string, unknown>) {
      apiFetch.mockImplementation((chemin: string) => {
        const calendrier = Object.entries(calendriers).find(([prefixe]) =>
          chemin.startsWith(prefixe),
        );
        return Promise.resolve(calendrier ? calendrier[1] : BORD);
      });
    }

    it('remplace les moyennes de congés par la liste des absents des sept jours', async () => {
      permissions.mockReturnValue(
        new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.CONGES_DEMANDE_VALIDER]),
      );
      servir({
        '/conges/calendrier?mois=2026-12': {
          absences: [
            absence('Sami Haddad', '2026-12-14', '2026-12-18'),
            absence('Amel Trabelsi', '2026-12-08', '2026-12-10'),
            absence('Nour Ben Ali', '2026-12-11', '2026-12-11', 'EN_ATTENTE'),
            absence('Yasmine Gharbi', '2026-12-21', '2026-12-24'),
          ],
        },
      });
      render(<VueEnsemble />);

      const titre = await screen.findByRole('heading', { name: 'Absents cette semaine' });
      const panneau = titre.closest('section') as HTMLElement;
      await within(panneau).findByText('Amel Trabelsi');

      const noms = within(panneau)
        .getAllByRole('listitem')
        .map((l) => l.textContent ?? '');
      expect(noms).toHaveLength(2);
      expect(noms[0]).toContain('Amel Trabelsi');
      expect(noms[0]).toContain('Absent aujourd’hui');
      expect(noms[1]).toContain('Sami Haddad');
      // Une demande en attente n'est pas une absence, et le 21 est hors fenêtre.
      expect(within(panneau).queryByText('Nour Ben Ali')).not.toBeInTheDocument();
      expect(within(panneau).queryByText('Yasmine Gharbi')).not.toBeInTheDocument();
      // Les deux moyennes ont quitté l'accueil.
      expect(screen.queryByText(INDICATEURS.absence_jours.libelle)).not.toBeInTheDocument();
      expect(screen.queryByText(INDICATEURS.solde_moyen.libelle)).not.toBeInTheDocument();
      expect(within(panneau).getByRole('link')).toHaveAttribute('href', '/conges?vue=perimetre');
    });

    it('lit les présences sans type pour qui supervise sans valider, mois suivant compris', async () => {
      vi.setSystemTime(new Date(2026, 11, 29, 10));
      permissions.mockReturnValue(
        new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.CONGES_CALENDRIER_SUPERVISER]),
      );
      servir({
        '/conges/calendrier/presences?mois=2026-12': { absences: [] },
        '/conges/calendrier/presences?mois=2027-01': {
          absences: [
            { employeId: 'e-1', nom: 'Sami Haddad', debut: '2027-01-02', fin: '2027-01-03' },
          ],
        },
      });
      render(<VueEnsemble />);

      expect(await screen.findByText('Sami Haddad')).toBeInTheDocument();
      const chemins = apiFetch.mock.calls.map((c) => String(c[0]));
      expect(chemins).toContain('/conges/calendrier/presences?mois=2026-12');
      expect(chemins).toContain('/conges/calendrier/presences?mois=2027-01');
      expect(chemins.some((c) => c.startsWith('/conges/calendrier?'))).toBe(false);
    });

    it('dit qu’il n’y a personne plutôt que de laisser un panneau vide', async () => {
      permissions.mockReturnValue(
        new Set([PERMISSIONS.RAPPORTS_RH_CONSULTER, PERMISSIONS.CONGES_DEMANDE_VALIDER]),
      );
      servir({ '/conges/calendrier?mois=2026-12': { absences: [] } });
      const { container } = render(<VueEnsemble />);

      expect(await screen.findByText('Personne n’est absent cette semaine.')).toBeInTheDocument();
      attendreAucuneViolation(container, 'Vue d’ensemble avec absences');
    });

    it('n’existe pas sans droit sur un calendrier', async () => {
      render(<VueEnsemble />);
      await screen.findByText('Effectif par département');

      expect(screen.queryByText('Absents cette semaine')).not.toBeInTheDocument();
      expect(apiFetch).toHaveBeenCalledTimes(1);
    });
  });
});

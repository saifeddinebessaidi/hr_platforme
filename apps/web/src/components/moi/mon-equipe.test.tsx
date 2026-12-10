import type { MonEquipe } from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { MonEquipeEcran } from './mon-equipe';
import { render, screen } from '@/test/render';

/**
 * Mon équipe — `EMP-ESP-003` (HRP-071).
 *
 * Quatre choses s'y vérifient : les deux sections d'un manager (`CA-2`),
 * l'absence dite **sans son motif** (`CA-4`), le repli **expliqué**
 * (`CA-5`), et le fait qu'aucune coordonnée personnelle ne puisse s'afficher
 * — l'écran n'en reçoit pas.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const membre = (nom: string, absent = false) => ({
  employeId: nom,
  nom,
  poste: 'Ingénieure',
  emailPro: `${nom}@a.tn`,
  absent,
});

const EQUIPE: MonEquipe = {
  manager: membre('Sami Trabelsi'),
  collegues: [membre('Nour Ben Ali'), membre('Karim Saidi', true)],
  collaborateurs: [],
  repli: null,
  departement: 'Produit',
};

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(EQUIPE);
});

describe('MonEquipeEcran — CA-1 et CA-2', () => {
  it('montre le manager et les collègues', async () => {
    render(<MonEquipeEcran />);

    expect(await screen.findByText('Sami Trabelsi')).toBeInTheDocument();
    expect(screen.getByText('Nour Ben Ali')).toBeInTheDocument();
    // L'adresse professionnelle est **joignable** : c'est ce pour quoi
    // l'écran existe.
    expect(screen.getByRole('link', { name: 'Nour Ben Ali@a.tn' })).toHaveAttribute(
      'href',
      'mailto:Nour Ben Ali@a.tn',
    );
  });

  it('n’affiche la section des collaborateurs que pour qui encadre — CA-2', async () => {
    render(<MonEquipeEcran />);
    await screen.findByText('Sami Trabelsi');

    expect(screen.queryByText('Mes collaborateurs')).not.toBeInTheDocument();
  });

  it('affiche les deux sections pour un manager', async () => {
    apiFetch.mockResolvedValue({ ...EQUIPE, collaborateurs: [membre('Yosr Gharbi')] });
    render(<MonEquipeEcran />);

    expect(await screen.findByText('Mes collègues')).toBeInTheDocument();
    expect(screen.getByText('Mes collaborateurs')).toBeInTheDocument();
    expect(screen.getByText('Yosr Gharbi')).toBeInTheDocument();
  });
});

describe('MonEquipeEcran — CA-4 : l’absence', () => {
  it('dit « Absent(e) » sans type ni motif', async () => {
    render(<MonEquipeEcran />);

    expect(await screen.findByText('Absent(e) aujourd’hui')).toBeInTheDocument();
    // La présence est dite aussi : une colonne à moitié vide se lirait comme
    // une donnée manquante.
    expect(screen.getAllByText('Présent(e)')).toHaveLength(2);
  });
});

describe('MonEquipeEcran — CA-5 : sans manager', () => {
  it('explique le repli avant d’afficher la liste', async () => {
    apiFetch.mockResolvedValue({
      ...EQUIPE,
      manager: null,
      repli: 'DEPARTEMENT',
      departement: 'Produit',
    });
    render(<MonEquipeEcran />);

    expect(await screen.findByText(/pas de manager désigné.*Produit/)).toBeInTheDocument();
    expect(screen.getByText('Mon département')).toBeInTheDocument();
    expect(screen.queryByText('Mon manager')).not.toBeInTheDocument();
  });

  it('dit le vide plutôt que de montrer une section muette', async () => {
    apiFetch.mockResolvedValue({ ...EQUIPE, collegues: [] });
    render(<MonEquipeEcran />);

    expect(await screen.findByText(/pas de collègue direct/)).toBeInTheDocument();
  });
});

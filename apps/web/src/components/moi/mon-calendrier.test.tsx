import type { MonCalendrier } from '@hrp/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientApi from '@/lib/api';
import { MonCalendrierEcran } from './mon-calendrier';
import { render, screen } from '@/test/render';

/**
 * Mon calendrier — `CA-ESP-03` (HRP-072).
 *
 * L'écran n'a pas besoin de filtrer quoi que ce soit : la réponse qu'il
 * reçoit ne **contient** pas le type d'un collègue. Ce que ces tests
 * vérifient est l'autre moitié — « Absent(e) » est bien écrit ici, mes
 * propres congés gardent leur type, et le férié se distingue d'une absence.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const CALENDRIER: MonCalendrier = {
  mois: '2027-06',
  debut: '2027-06-01',
  fin: '2027-06-03',
  miennes: [
    {
      demandeId: 'd-1',
      typeCode: 'CP',
      typeLibelle: 'Congé payé',
      typeCouleur: '#2e7d32',
      debut: '2027-06-01',
      fin: '2027-06-01',
      statut: 'VALIDEE',
      demiJournees: 2,
    },
    {
      demandeId: 'd-2',
      typeCode: 'RTT',
      typeLibelle: 'RTT',
      typeCouleur: '#1565c0',
      debut: '2027-06-03',
      fin: '2027-06-03',
      statut: 'EN_ATTENTE',
      demiJournees: 2,
    },
  ],
  collegues: [{ employeId: 'e-2', nom: 'Nour Ben Ali', debut: '2027-06-02', fin: '2027-06-02' }],
  joursFeries: [{ date: '2027-06-02', libelle: 'Fête de la République' }],
  jours: [
    { date: '2027-06-01', miennes: ['d-1'], collegues: [], ferie: null },
    { date: '2027-06-02', miennes: [], collegues: ['e-2'], ferie: 'Fête de la République' },
    { date: '2027-06-03', miennes: ['d-2'], collegues: [], ferie: null },
  ],
};

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(CALENDRIER);
});

describe('MonCalendrierEcran — CA-1 : l’absence d’un collègue', () => {
  it('écrit « Absent(e) » et rien d’autre', async () => {
    render(<MonCalendrierEcran />);

    // Deux vues coexistent (`CA-6`) : le texte s'y trouve deux fois.
    expect(await screen.findAllByText('Nour Ben Ali — Absent(e)')).toHaveLength(2);
  });
});

describe('MonCalendrierEcran — CA-3 : mes congés', () => {
  it('montre leur type et distingue l’attente', async () => {
    render(<MonCalendrierEcran />);

    expect(await screen.findAllByText('Moi — Congé payé')).toHaveLength(2);
    expect(screen.getAllByText('Moi — RTT (en attente)')).toHaveLength(2);
  });
});

describe('MonCalendrierEcran — CA-5 : les jours fériés', () => {
  it('nomme le férié sans effacer l’absence de ce jour', async () => {
    render(<MonCalendrierEcran />);

    expect(await screen.findByText('Férié : Fête de la République')).toBeInTheDocument();
    // L'absence du 2 juin est toujours là.
    expect(screen.getAllByText('Nour Ben Ali — Absent(e)').length).toBeGreaterThan(0);
  });
});

describe('MonCalendrierEcran — navigation', () => {
  it('demande le mois voisin au serveur plutôt que de le calculer', async () => {
    const utilisateur = (await import('@testing-library/user-event')).default.setup();
    render(<MonCalendrierEcran />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Mois suivant' }));

    expect(apiFetch).toHaveBeenLastCalledWith('/moi/calendrier?mois=2027-07', expect.anything());
  });

  it('franchit le changement d’année sans fuseau', async () => {
    const utilisateur = (await import('@testing-library/user-event')).default.setup();
    apiFetch.mockResolvedValue({ ...CALENDRIER, mois: '2027-12' });
    render(<MonCalendrierEcran />);

    await utilisateur.click(await screen.findByRole('button', { name: 'Mois suivant' }));

    expect(apiFetch).toHaveBeenLastCalledWith('/moi/calendrier?mois=2028-01', expect.anything());
  });
});

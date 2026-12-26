import type { AuditEntryResponse, AuditFiltresResponse, Paginated } from '@hrp/shared';
import type * as ClientApi from '@/lib/api';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JournalAudit } from './journal-audit';
import { render, screen, waitFor } from '@/test/render';

/**
 * Écran `CFG-AUD-001` (HRP-027).
 *
 * L'appel à l'API est simulé : ce qui est éprouvé ici est l'écran — les
 * filtres partent bien à l'API, la différence s'affiche champ par champ, et
 * une valeur masquée reste visible comme ayant changé.
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

const ENTREE: AuditEntryResponse = {
  id: 'a-1',
  occurredAt: '2026-11-18T09:30:00.000Z',
  actorUserId: '01930000-0000-7000-8000-00000000a001',
  actorRoles: ['hr_manager'],
  resourceType: 'employe',
  resourceId: 'emp-42',
  action: 'modifier',
  before: { poste: 'Développeuse', salaire: '•••' },
  after: { poste: 'Développeuse senior', salaire: '•••' },
  sensitiveFields: ['salaire'],
  reason: 'promotion annuelle',
  ipAddress: '10.0.0.7',
  traceId: 'tr-1',
};

const page = (items: AuditEntryResponse[]): Paginated<AuditEntryResponse> => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
});

const FILTRES: AuditFiltresResponse = {
  acteurs: [{ id: ENTREE.actorUserId ?? '', nom: 'Amina Ben Salah' }],
  typesRessource: ['employe', 'role'],
  actions: ['creer', 'modifier'],
};

function repondre(entrees: Paginated<AuditEntryResponse>): void {
  apiFetch.mockImplementation((chemin: string) =>
    Promise.resolve(chemin === '/audit/filtres' ? FILTRES : entrees),
  );
}

describe('Journal d’audit', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    repondre(page([ENTREE]));
  });

  it('liste les entrées et annonce le compteur', async () => {
    render(<JournalAudit />);

    expect(await screen.findByRole('cell', { name: 'Modifier' })).toBeInTheDocument();
    // Un nom, pas un identifiant technique.
    expect(await screen.findByRole('cell', { name: 'Amina Ben Salah' })).toBeInTheDocument();
    expect(screen.getByText('1 entrée')).toBeInTheDocument();
  });

  it('envoie les filtres à l’API plutôt que de trier côté navigateur (CA-1, CA-3)', async () => {
    const utilisateur = userEvent.setup();
    render(<JournalAudit />);
    await screen.findByRole('cell', { name: 'Modifier' });

    await utilisateur.selectOptions(await screen.findByLabelText('Type de ressource'), 'Role');
    await utilisateur.click(screen.getByRole('button', { name: 'Appliquer' }));

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith(
        expect.stringContaining('typeRessource=role'),
        expect.anything(),
      );
    });
  });

  it('affiche un état vide explicite', async () => {
    repondre(page([]));
    render(<JournalAudit />);

    expect(
      await screen.findByText('Aucune entrée ne correspond à ces filtres.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Aucune entrée')).toBeInTheDocument();
  });

  it('affiche la différence champ par champ (CA-2)', async () => {
    const utilisateur = userEvent.setup();
    render(<JournalAudit />);
    await screen.findByRole('cell', { name: 'Modifier' });

    await utilisateur.click(screen.getByRole('button', { name: 'Voir le détail' }));

    expect(await screen.findByText('Ce qui a changé')).toBeInTheDocument();
    expect(screen.getByText('poste')).toBeInTheDocument();
    expect(screen.getByText('Développeuse')).toBeInTheDocument();
    expect(screen.getByText('Développeuse senior')).toBeInTheDocument();
    expect(screen.getByText('promotion annuelle')).toBeInTheDocument();
  });

  it('montre qu’un champ sensible a changé sans en montrer la valeur (CA-4)', async () => {
    const utilisateur = userEvent.setup();
    render(<JournalAudit />);
    await screen.findByRole('cell', { name: 'Modifier' });

    await utilisateur.click(screen.getByRole('button', { name: 'Voir le détail' }));

    // La ligne existe — le changement est visible — mais la valeur est masquée.
    expect(await screen.findByText('salaire')).toBeInTheDocument();
    expect(screen.getAllByTitle(/n’avez pas le droit de voir ce champ/)).toHaveLength(2);
  });

  it('affiche l’erreur de l’API au lieu d’un tableau vide trompeur', async () => {
    const { ApiError } = await vi.importActual<typeof ClientApi>('@/lib/api');
    apiFetch.mockRejectedValue(new ApiError('FORBIDDEN', 'forbidden', 403));

    render(<JournalAudit />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

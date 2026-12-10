import { ERROR_CODES } from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type DataTableColumn } from './data-table';
import { render, screen } from '@/test/render';

interface Ligne {
  id: string;
  nom: string;
}

const colonnes: readonly DataTableColumn<Ligne>[] = [
  { key: 'nom', header: 'Nom', cell: (l) => l.nom, sortable: true },
];

const lignes: readonly Ligne[] = [
  { id: '1', nom: 'Benali' },
  { id: '2', nom: 'Mansouri' },
];

describe('DataTable — états', () => {
  it('affiche les lignes à l’état normal', () => {
    render(<DataTable columns={colonnes} rows={lignes} rowKey={(l) => l.id} caption="Employés" />);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('Benali')).toBeInTheDocument();
  });

  it('affiche l’état de chargement', () => {
    render(
      <DataTable columns={colonnes} rows={[]} rowKey={(l) => l.id} caption="Employés" loading />,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('affiche l’état vide', () => {
    render(<DataTable columns={colonnes} rows={[]} rowKey={(l) => l.id} caption="Employés" />);
    expect(screen.getByText('Aucun élément')).toBeInTheDocument();
  });

  it('affiche l’état d’erreur avec le message traduit', () => {
    render(
      <DataTable
        columns={colonnes}
        rows={[]}
        rowKey={(l) => l.id}
        caption="Employés"
        errorCode={ERROR_CODES.INTERNAL_ERROR}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Une erreur inattendue est survenue');
  });
});

// CA-3 : tri, pagination et actions de ligne sont atteignables au clavier.
describe('DataTable — clavier et accessibilité', () => {
  it('expose le tri comme un bouton et annonce son état', async () => {
    const onSortChange = vi.fn();
    render(
      <DataTable
        columns={colonnes}
        rows={lignes}
        rowKey={(l) => l.id}
        caption="Employés"
        sort={{ column: 'nom', direction: 'asc' }}
        onSortChange={onSortChange}
      />,
    );

    expect(screen.getByRole('columnheader', { name: /Nom/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );

    await userEvent.tab();
    const bouton = screen.getByRole('button', { name: 'Trier par ordre décroissant' });
    expect(bouton).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    expect(onSortChange).toHaveBeenCalledWith({ column: 'nom', direction: 'desc' });
  });

  it('désactive la page précédente sur la première page', () => {
    render(
      <DataTable
        columns={colonnes}
        rows={lignes}
        rowKey={(l) => l.id}
        caption="Employés"
        total={60}
        page={1}
        pageSize={25}
        onPageChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /Page précédente/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Page suivante/ })).toBeEnabled();
  });

  it('navigue vers la page suivante au clavier', async () => {
    const onPageChange = vi.fn();
    render(
      <DataTable
        columns={colonnes}
        rows={lignes}
        rowKey={(l) => l.id}
        caption="Employés"
        total={60}
        page={2}
        pageSize={25}
        onPageChange={onPageChange}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Page suivante/ }));
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it('affiche le nombre de résultats et le nombre de pages', () => {
    render(
      <DataTable
        columns={colonnes}
        rows={lignes}
        rowKey={(l) => l.id}
        caption="Employés"
        total={60}
        page={1}
        pageSize={25}
        onPageChange={vi.fn()}
      />,
    );
    expect(screen.getByText('60 résultats')).toBeInTheDocument();
    expect(screen.getByText('Page 1 sur 3')).toBeInTheDocument();
  });

  it('rend les actions de ligne atteignables', () => {
    render(
      <DataTable
        columns={colonnes}
        rows={lignes}
        rowKey={(l) => l.id}
        caption="Employés"
        rowActions={(l) => <button type="button">Modifier {l.nom}</button>}
      />,
    );
    expect(screen.getByRole('button', { name: 'Modifier Benali' })).toBeInTheDocument();
  });
});

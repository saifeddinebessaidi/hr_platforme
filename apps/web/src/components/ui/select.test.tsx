import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Select } from './select';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';
import { render, screen, within } from '@/test/render';

function Champ({ onChange }: { onChange: (valeur: string) => void }): React.JSX.Element {
  const [valeur, setValeur] = React.useState('');
  return (
    <Select
      aria-label="Pays"
      value={valeur}
      onChange={(evenement) => {
        setValeur(evenement.target.value);
        onChange(evenement.target.value);
      }}
    >
      <option value="">Choisir</option>
      <option value="DZ">Algérie</option>
      <option value="EG" disabled>
        Égypte
      </option>
      <option value="TN">Tunisie</option>
    </Select>
  );
}

const champ = () => screen.getByLabelText('Pays', { selector: 'select' });

describe('Select', () => {
  it('montre ses options et n’en choisit aucune à l’ouverture', async () => {
    const onChange = vi.fn();
    render(<Champ onChange={onChange} />);
    await userEvent.click(champ());
    const liste = screen.getByRole('listbox');
    expect(within(liste).getAllByRole('option')).toHaveLength(4);
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.click(within(liste).getByText('Tunisie'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('TN');
    expect(champ()).toHaveValue('TN');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('se parcourt au clavier, options fermées sautées', async () => {
    const onChange = vi.fn();
    render(<Champ onChange={onChange} />);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('TN');
  });

  it('trouve une ligne à la frappe', async () => {
    const onChange = vi.fn();
    render(<Champ onChange={onChange} />);
    await userEvent.tab();
    await userEvent.keyboard('{Enter}tu{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('TN');
  });

  it('dans un dialogue : choisir et Échap laissent le dialogue ouvert', async () => {
    const onChange = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent closeLabel="Fermer">
          <DialogTitle>Site</DialogTitle>
          <DialogDescription>Ajouter</DialogDescription>
          <Champ onChange={onChange} />
        </DialogContent>
      </Dialog>,
    );
    await userEvent.click(champ());
    await userEvent.click(within(document.querySelector('ul[popover]')!).getByText('Algérie'));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('DZ');

    await userEvent.click(champ());
    await userEvent.keyboard('{Escape}');
    expect(document.querySelector('ul[popover]')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

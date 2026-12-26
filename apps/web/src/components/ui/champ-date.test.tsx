import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@/test/render';
import { FormField } from '@/components/common/form-field';
import { Input } from './input';

function Essai({
  depart = '',
  min,
  max,
  vu,
}: {
  depart?: string;
  min?: string;
  max?: string;
  vu: (valeur: string) => void;
}): React.JSX.Element {
  const [valeur, setValeur] = React.useState(depart);
  return (
    <FormField id="jour" label="Jour" required>
      <Input
        type="date"
        min={min}
        max={max}
        value={valeur}
        onChange={(evenement) => {
          setValeur(evenement.target.value);
          vu(evenement.target.value);
        }}
      />
    </FormField>
  );
}

const champ = () => screen.getByRole('textbox', { name: /Jour/ });

describe('champ de date', () => {
  it('affiche la date en français et transmet le format technique', async () => {
    const vu = vi.fn();
    render(<Essai depart="2026-12-25" vu={vu} />);
    expect(champ()).toHaveValue('25/12/2026');

    await userEvent.clear(champ());
    await userEvent.type(champ(), '03/01/2027');
    expect(vu).toHaveBeenLastCalledWith('2027-01-03');
  });

  it('ne transmet pas une saisie incomplète, et le dit en sortant du champ', async () => {
    const vu = vi.fn();
    render(<Essai vu={vu} />);
    await userEvent.type(champ(), '31/02/2027');
    await userEvent.tab();
    expect(vu).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('JJ/MM/AAAA');
    expect(champ()).toBeInvalid();
  });

  it('se choisit dans le calendrier, à la souris comme au clavier', async () => {
    const vu = vi.fn();
    render(<Essai depart="2026-12-25" vu={vu} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir le calendrier' }));
    const calendrier = screen.getByRole('dialog', { name: 'Calendrier' });
    await userEvent.click(within(calendrier).getByRole('button', { name: /28 décembre 2026/ }));
    expect(vu).toHaveBeenLastCalledWith('2026-12-28');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir le calendrier' }));
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(vu).toHaveBeenLastCalledWith('2027-01-04');
  });

  it('ferme au clavier sans rien changer', async () => {
    const vu = vi.fn();
    render(<Essai depart="2026-12-25" vu={vu} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir le calendrier' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(vu).not.toHaveBeenCalled();
  });

  it('refuse les jours hors des bornes et signale une date tapée au-dehors', async () => {
    const vu = vi.fn();
    render(<Essai depart="2026-12-26" min="2026-12-26" max="2027-12-31" vu={vu} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir le calendrier' }));
    expect(screen.getByRole('button', { name: /25 décembre 2026/ })).toBeDisabled();
    await userEvent.keyboard('{Escape}');

    await userEvent.clear(champ());
    await userEvent.type(champ(), '01/01/2026');
    expect(screen.getByRole('alert')).toHaveTextContent('entre le 26/12/2026 et le 31/12/2027');
  });
});

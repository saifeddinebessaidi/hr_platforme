import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SelecteurAjout } from './selecteur-ajout';
import { render, screen } from '@/test/render';

/** Choisir d'abord, n'écrire que ce qui manque, et jamais deux fois le même. */

const OPTIONS = [
  { value: 'tech', label: 'Tech' },
  { value: 'rh', label: 'RH' },
];

function rendre(dejaPris: readonly string[] = []) {
  const onChange = vi.fn();
  const onAjouter = vi.fn();
  render(
    <SelecteurAjout
      id="liste"
      aria-label="Département"
      value=""
      options={OPTIONS}
      dejaPris={dejaPris}
      onChange={onChange}
      onAjouter={onAjouter}
    />,
  );
  return { onChange, onAjouter };
}

async function saisir(texte: string): Promise<void> {
  await userEvent.selectOptions(screen.getByLabelText('Département'), '+ Ajouter…');
  await userEvent.type(screen.getByLabelText('Département'), texte);
  await userEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
}

describe('SelecteurAjout', () => {
  it('ajoute une valeur nouvelle, espaces nettoyés', async () => {
    const { onAjouter } = rendre();
    await saisir('  Data   Science ');
    expect(onAjouter).toHaveBeenCalledWith('Data Science');
  });

  it('refuse un libellé déjà pris, accents et casse indifférents', async () => {
    const { onAjouter } = rendre(['Qualité']);
    await saisir('QUALITE');
    expect(screen.getByRole('alert')).toHaveTextContent('« Qualité » existe déjà.');
    expect(onAjouter).not.toHaveBeenCalled();
  });

  it('choisit l’option proposée quand on la réécrit', async () => {
    const { onChange, onAjouter } = rendre();
    await saisir('tech');
    expect(onChange).toHaveBeenCalledWith('tech');
    expect(onAjouter).not.toHaveBeenCalled();
  });
});

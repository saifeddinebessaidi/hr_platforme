import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';
import { Button } from '@/components/ui/button';
import { render, screen, waitFor } from '@/test/render';

function ouvrir(onConfirm = vi.fn()) {
  render(
    <ConfirmDialog
      destructive
      title="Confirmer la suppression"
      description="Cette action est définitive."
      trigger={<Button>Supprimer</Button>}
      onConfirm={onConfirm}
    />,
  );
  return onConfirm;
}

describe('ConfirmDialog', () => {
  it('n’affiche rien tant que le déclencheur n’est pas activé', () => {
    ouvrir();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('ouvre la boîte au clavier et l’annonce comme dialogue', async () => {
    ouvrir();
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');

    const dialogue = await screen.findByRole('dialog');
    expect(dialogue).toHaveTextContent('Confirmer la suppression');
    expect(dialogue).toHaveTextContent('Cette action est définitive.');
  });

  it('appelle la confirmation puis referme', async () => {
    const onConfirm = ouvrir();
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirmer' }));

    expect(onConfirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('referme sans confirmer sur Échap', async () => {
    const onConfirm = ouvrir();
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

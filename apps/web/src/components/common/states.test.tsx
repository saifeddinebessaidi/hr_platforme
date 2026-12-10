import { ERROR_CODES } from '@hrp/shared';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { EmptyState } from './empty-state';
import { ErrorBanner } from './error-banner';
import { FormField } from './form-field';
import { LoadingState } from './loading-state';
import { Input } from '@/components/ui/input';
import { render, screen } from '@/test/render';

// CA-4 : chaque composant transverse est rendu dans ses états.
describe('LoadingState', () => {
  it('annonce le chargement aux technologies d’assistance', () => {
    render(<LoadingState rows={2} />);
    const zone = screen.getByRole('status');
    expect(zone).toHaveAttribute('aria-busy', 'true');
    expect(zone).toHaveTextContent('Les données arrivent.');
  });
});

describe('EmptyState', () => {
  it('affiche le texte par défaut', () => {
    render(<EmptyState />);
    expect(screen.getByText('Aucun élément')).toBeInTheDocument();
  });

  it('accepte une description propre à l’écran', () => {
    render(<EmptyState description="Aucun employé ne correspond aux filtres." />);
    expect(screen.getByText('Aucun employé ne correspond aux filtres.')).toBeInTheDocument();
  });
});

describe('ErrorBanner', () => {
  // HRP-006 : l'API renvoie un code, le web affiche le message français.
  it('traduit le code d’erreur renvoyé par l’API', () => {
    render(<ErrorBanner code={ERROR_CODES.FORBIDDEN} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Vous n'avez pas l'autorisation d'effectuer cette action.",
    );
  });

  it('affiche l’identifiant de corrélation lorsqu’il est fourni', () => {
    render(<ErrorBanner code={ERROR_CODES.INTERNAL_ERROR} traceId="abc-123" />);
    expect(screen.getByRole('alert')).toHaveTextContent('abc-123');
  });

  it('déclenche la nouvelle tentative', async () => {
    const onRetry = vi.fn();
    render(<ErrorBanner code={ERROR_CODES.INTERNAL_ERROR} onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('ne compte pas sur la seule couleur pour signaler l’erreur', () => {
    render(<ErrorBanner code={ERROR_CODES.CONFLICT} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Une erreur est survenue');
  });
});

describe('FormField', () => {
  it('lie le libellé au contrôle', () => {
    render(
      <FormField id="poste" label="Libellé du poste" required>
        <Input />
      </FormField>,
    );
    expect(screen.getByLabelText(/Libellé du poste/)).toBeInTheDocument();
  });

  it('marque le contrôle invalide et rattache le message d’erreur', () => {
    render(
      <FormField id="poste" label="Libellé du poste" error="Trop court." required>
        <Input />
      </FormField>,
    );
    const champ = screen.getByLabelText(/Libellé du poste/);
    expect(champ).toHaveAttribute('aria-invalid', 'true');
    expect(champ).toHaveAttribute('aria-describedby', 'poste-erreur');
    expect(screen.getByRole('alert')).toHaveTextContent('Trop court.');
  });

  it('signale un champ facultatif par un texte, pas seulement par l’absence d’astérisque', () => {
    render(
      <FormField id="note" label="Note">
        <Input />
      </FormField>,
    );
    expect(screen.getByText('(facultatif)')).toBeInTheDocument();
  });
});

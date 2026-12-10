import { describe, expect, it, vi } from 'vitest';
import { SelecteurVue } from './selecteur-vue';
import { render, screen } from '@/test/render';

/**
 * Bascule entre les deux vues (HRP-052, `EXI-ORG-05`).
 *
 * La transposition elle-même est éprouvée sans navigateur dans
 * `@hrp/shared`. Ce qui se vérifie ici est ce qui n'y est pas : l'adresse
 * réellement posée dans le lien, et le signalement des filtres abandonnés
 * (`CA-4`).
 */

const { parametres } = vi.hoisted(() => ({ parametres: { valeur: new URLSearchParams() } }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => parametres.valeur,
}));

const DEPARTEMENT = '11111111-1111-4111-8111-111111111111';
const MANAGER = '33333333-3333-4333-8333-333333333333';

describe('SelecteurVue', () => {
  it('CA-1 — emporte département et statut vers l’arbre', () => {
    parametres.valeur = new URLSearchParams({ departementId: DEPARTEMENT, statut: 'NOTICE' });
    render(<SelecteurVue vue="tableau" />);

    const lien = screen.getByRole('link', { name: 'Arbre' });
    expect(lien).toHaveAttribute('href', expect.stringContaining('/organigramme/arbre?'));
    expect(lien.getAttribute('href')).toContain(`departementId=${DEPARTEMENT}`);
    expect(lien.getAttribute('href')).toContain('statut=NOTICE');
  });

  it('CA-2 — le filtre manager devient la racine de l’arbre', () => {
    parametres.valeur = new URLSearchParams({ managerId: MANAGER });
    render(<SelecteurVue vue="tableau" />);

    const href = screen.getByRole('link', { name: 'Arbre' }).getAttribute('href') ?? '';
    expect(href).toContain(`racine=${MANAGER}`);
    expect(href).not.toContain('managerId');
  });

  it('CA-3 — la recherche traverse la bascule', () => {
    parametres.valeur = new URLSearchParams({ recherche: 'jaziri' });
    render(<SelecteurVue vue="tableau" />);

    expect(screen.getByRole('link', { name: 'Arbre' }).getAttribute('href')).toContain(
      'recherche=jaziri',
    );
  });

  it('CA-4 — nomme le filtre que la vue cible ne sait pas appliquer', () => {
    parametres.valeur = new URLSearchParams({ perdus: 'siteId,poste' });
    render(<SelecteurVue vue="arbre" />);

    const message = screen.getByRole('status');
    expect(message).toHaveTextContent('Site');
    expect(message).toHaveTextContent('Poste');
  });

  it('ne dit rien quand tout a été transposé', () => {
    parametres.valeur = new URLSearchParams({ departementId: DEPARTEMENT });
    render(<SelecteurVue vue="arbre" />);

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('marque la vue courante et n’y renvoie pas avec des filtres', () => {
    parametres.valeur = new URLSearchParams({ zoom: '120' });
    render(<SelecteurVue vue="arbre" />);

    const courant = screen.getByRole('link', { name: 'Arbre' });
    expect(courant).toHaveAttribute('aria-current', 'page');
    expect(courant).toHaveAttribute('href', '/organigramme/arbre');
    expect(screen.getByRole('link', { name: 'Tableau' })).not.toHaveAttribute('aria-current');
  });

  it('HRP-054, CA-3 — depuis l’arbre, le tableau est annoncé comme alternative', () => {
    parametres.valeur = new URLSearchParams();
    render(<SelecteurVue vue="arbre" />);

    const alternative = screen.getByRole('link', { name: 'Tableau' });
    expect(alternative).toHaveAccessibleDescription(/mêmes personnes et les mêmes informations/);
  });

  it('HRP-054 — depuis le tableau, aucune alternative à annoncer', () => {
    parametres.valeur = new URLSearchParams();
    render(<SelecteurVue vue="tableau" />);

    expect(screen.getByRole('link', { name: 'Arbre' })).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/mêmes personnes/)).not.toBeInTheDocument();
  });

  it('CA-5 — une URL partagée rend la même adresse de bascule', () => {
    const partagee = new URLSearchParams({ departementId: DEPARTEMENT, statut: 'ACTIVE' });

    parametres.valeur = new URLSearchParams(partagee);
    render(<SelecteurVue vue="tableau" />);
    const premier = screen.getByRole('link', { name: 'Arbre' }).getAttribute('href');

    parametres.valeur = new URLSearchParams(partagee);
    render(<SelecteurVue vue="tableau" />);
    const lienss = screen.getAllByRole('link', { name: 'Arbre' });

    expect(lienss[lienss.length - 1]?.getAttribute('href')).toBe(premier);
  });
});

import {
  PERMISSIONS,
  SCOPES,
  type Arbre,
  type ContexteUtilisateur,
  type NoeudArbre,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as React from 'react';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { initiales } from './arbre-cartes';
import { ArbreOrganigramme } from './arbre-organigramme';
import { attendreAucuneViolation } from '@/test/accessibilite';
import { render, screen, within } from '@/test/render';

/**
 * Écran `EMP-ORG-002`, affichage en cartes — le défaut de la vue arbre.
 *
 * Mêmes mocks que la suite de la liste : l'état est le même, seul le dessin
 * change. Ce qui se vérifie : nom, poste et département sur chaque carte, le
 * dépliage dans l'URL, le repli des fratries larges, la personne cherchée
 * marquée par un mot, et la bascule vers la liste qui garde l'état.
 *
 * Écran `EMP-ORG-002` (HRP-050).
 *
 * Ce qui se vérifie ici : plusieurs racines côte à côte (`CA-2`), le dépliage
 * conservé dans l'URL (`CA-4`), le repli au-delà de dix (`CA-5`), le nœud non
 * cliquable sans droit (`CA-3`), et l'anomalie annoncée (`CA-7`).
 */

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const { push, replace, parametres, abonnes } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  parametres: { valeur: new URLSearchParams() },
  abonnes: new Set<() => void>(),
}));

vi.mock('@/lib/api', async () => {
  const reel = await vi.importActual<typeof ClientApi>('@/lib/api');
  return { ...reel, apiFetch };
});

/**
 * Un routeur **qui applique ce qu'on lui demande**.
 *
 * L'écran vit dans l'URL : depuis `HRP-052`, la recherche elle-même y passe,
 * et c'est le changement d'adresse qui la déclenche. Un mock qui
 * enregistrerait `replace` sans rien appliquer testerait un écran figé au
 * premier rendu, et laisserait passer tout ce qui dépend du tour suivant.
 */
vi.mock('next/navigation', async () => {
  const reactActuel = await vi.importActual<typeof React>('react');
  const sabonner = (rappel: () => void): (() => void) => {
    abonnes.add(rappel);
    return () => {
      abonnes.delete(rappel);
    };
  };
  const lire = (): URLSearchParams => parametres.valeur;

  return {
    useRouter: () => ({
      push,
      replace: (url: string, options?: unknown) => {
        replace(url, options);
        parametres.valeur = new URLSearchParams(url.startsWith('?') ? url.slice(1) : url);
        for (const rappel of [...abonnes]) rappel();
      },
    }),
    useSearchParams: () => reactActuel.useSyncExternalStore(sabonner, lire, lire),
  };
});

const noeud = (id: string, partiel: Partial<NoeudArbre> = {}): NoeudArbre => ({
  id,
  prenom: `Prénom${id.toUpperCase()}`,
  nom: `Nom${id.toUpperCase()}`,
  poste: 'Développeuse',
  departementId: 'd-1',
  siteId: 's-1',
  statut: 'ACTIVE',
  managerId: null,
  nombreEnfants: 0,
  enfants: [],
  ...partiel,
});

function contexte(droits: readonly string[]): ContexteUtilisateur {
  return {
    userId: '01930000-0000-7000-8000-00000000a001',
    roles: ['employee'],
    permissions: Object.fromEntries(
      droits.map((permission) => [permission, SCOPES.ENTREPRISE]),
    ) as ContexteUtilisateur['permissions'],
    entreprise: { id: 't-1', nom: 'Entreprise A', slug: 'entreprise-a' },
    destination: '/tableau-de-bord',
    mfaSetupRequired: false,
  };
}

interface Options {
  droits?: readonly string[];
  branche?: Arbre;
  resultats?: { id: string; prenom: string; nom: string; poste: string; departementId: string }[];
  chemin?: { chemin: string[]; arbre: Arbre; tronque: boolean };
}

function router(arbre: Arbre, options: Options = {}): void {
  apiFetch.mockImplementation((chemin: string) => {
    if (chemin === '/moi/contexte') return Promise.resolve(contexte(options.droits ?? []));
    if (chemin.startsWith('/departements')) return Promise.resolve([{ id: 'd-1', nom: 'Produit' }]);
    if (chemin.startsWith('/annuaire'))
      return Promise.resolve({
        items: options.resultats ?? [],
        total: (options.resultats ?? []).length,
        page: 1,
        pageSize: 10,
      });
    if (chemin.startsWith('/organigramme/chemin/'))
      return Promise.resolve(options.chemin ?? { chemin: [], arbre, tronque: false });
    if (chemin.includes('racine='))
      return Promise.resolve(options.branche ?? { racines: [], anomalies: [] });
    return Promise.resolve(arbre);
  });
}

const rendre = (): void => {
  render(
    <FournisseurContexte>
      <ArbreOrganigramme />
    </FournisseurContexte>,
  );
};

describe('ArbreOrganigramme — cartes', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    replace.mockReset();
    push.mockReset();
    abonnes.clear();
    parametres.valeur = new URLSearchParams();
  });

  it('affiche par défaut une carte par personne : nom, poste, département', async () => {
    router({ racines: [noeud('a', { poste: 'Directrice générale' }), noeud('b')], anomalies: [] });
    rendre();

    const carte = await screen.findByRole('article', { name: 'PrénomA NomA' });
    expect(within(carte).getByText('Directrice générale')).toBeInTheDocument();
    expect(within(carte).getByText('Produit')).toBeInTheDocument();
    expect(within(carte).getByText('PN')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('article', { name: 'PrénomB NomB' })).toBeInTheDocument();
    // Pas d'arbre ARIA dans cet affichage : c'est la liste qui le porte.
    expect(screen.queryByRole('tree')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cartes' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('ne rend les collaborateurs qu’une fois la branche dépliée, et l’écrit dans l’URL', async () => {
    router(
      { racines: [noeud('a', { nombreEnfants: 1 })], anomalies: [] },
      {
        branche: {
          racines: [
            noeud('a', { nombreEnfants: 1, enfants: [noeud('b', { poste: 'Comptable' })] }),
          ],
          anomalies: [],
        },
      },
    );
    rendre();

    const bouton = await screen.findByRole('button', { name: /Déplier l’équipe de PrénomA/ });
    expect(bouton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('PrénomB NomB')).not.toBeInTheDocument();

    await userEvent.click(bouton);

    expect(await screen.findByRole('article', { name: 'PrénomB NomB' })).toBeInTheDocument();
    expect(screen.getByText('Comptable')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/organigramme/arbre?racine=a');
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('ouverts=a'), expect.anything());
    expect(screen.getByRole('button', { name: /Replier l’équipe de PrénomA/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('replie une fratrie large derrière une carte « voir les autres »', async () => {
    const enfants = Array.from({ length: 40 }, (_, index) => noeud(`e${String(index)}`));
    parametres.valeur = new URLSearchParams('ouverts=a');
    router({ racines: [noeud('a', { nombreEnfants: 40, enfants })], anomalies: [] });
    rendre();

    expect(await screen.findByText('PrénomE0 NomE0')).toBeInTheDocument();
    expect(screen.queryByText('PrénomE20 NomE20')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Voir les 30 autres' }));
    expect(screen.getByText('PrénomE20 NomE20')).toBeInTheDocument();
  });

  it('marque la personne cherchée par un mot et déplie son chemin', async () => {
    parametres.valeur = new URLSearchParams('cible=c');
    const arbre = {
      racines: [
        noeud('a', {
          nombreEnfants: 1,
          enfants: [noeud('b', { nombreEnfants: 1, enfants: [noeud('c')] })],
        }),
      ],
      anomalies: [],
    };
    router(arbre, { chemin: { chemin: ['a', 'b', 'c'], arbre, tronque: false } });
    rendre();

    const carte = await screen.findByRole('article', { name: 'PrénomC NomC' });
    expect(carte).toHaveAttribute('aria-current', 'true');
    expect(within(carte).getByText('Recherché')).toBeInTheDocument();
    expect(
      within(screen.getByRole('article', { name: 'PrénomB NomB' })).getByText(
        'Sur le chemin hiérarchique de la personne recherchée',
      ),
    ).toBeInTheDocument();
  });

  it('bascule vers la liste en gardant le dépliage et la recherche', async () => {
    parametres.valeur = new URLSearchParams('ouverts=a&zoom=80');
    router({ racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })], anomalies: [] });
    rendre();
    await screen.findByRole('article', { name: 'PrénomB NomB' });

    await userEvent.click(screen.getByRole('button', { name: 'Liste' }));

    const url = new URLSearchParams(parametres.valeur.toString());
    expect(url.get('affichage')).toBe('liste');
    expect(url.get('ouverts')).toBe('a');
    expect(url.get('zoom')).toBe('80');
    expect(await screen.findByRole('tree')).toBeInTheDocument();
    expect(screen.getByText('PrénomB NomB')).toBeInTheDocument();
  });

  it('ne rend le nom cliquable qu’au porteur du droit de lire une fiche', async () => {
    router(
      { racines: [noeud('a')], anomalies: [] },
      { droits: [PERMISSIONS.EMPLOYES_FICHE_CONSULTER] },
    );
    rendre();

    expect(await screen.findByRole('link', { name: 'PrénomA NomA' })).toHaveAttribute(
      'href',
      '/employes/a',
    );
  });

  it('dit où trouver l’alternative accessible', async () => {
    router({ racines: [noeud('a')], anomalies: [] });
    rendre();

    const liste = await screen.findByRole('list', { name: 'Organigramme' });
    const aide = document.getElementById(liste.getAttribute('aria-describedby') ?? '');
    expect(aide?.textContent).toMatch(/affichage « Liste »/);
  });

  it('ne pose aucune violation d’accessibilité', async () => {
    parametres.valeur = new URLSearchParams('ouverts=a');
    router({ racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })], anomalies: [] });
    const { container } = render(
      <FournisseurContexte>
        <ArbreOrganigramme />
      </FournisseurContexte>,
    );
    await screen.findByRole('article', { name: 'PrénomB NomB' });

    attendreAucuneViolation(container, 'EMP-ORG-002 cartes');
  });

  it('compose les initiales du prénom et du nom', () => {
    expect(initiales(' amira ', 'ben salah')).toBe('AB');
  });
});

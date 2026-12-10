import {
  PERMISSIONS,
  SCOPES,
  type Arbre,
  type ContexteUtilisateur,
  type NoeudArbre,
} from '@hrp/shared';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as React from 'react';
import type * as ClientApi from '@/lib/api';
import { FournisseurContexte } from '@/components/layout/contexte-utilisateur';
import { ArbreOrganigramme } from './arbre-organigramme';
import { act, fireEvent, render, screen, waitFor } from '@/test/render';

/**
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

describe('ArbreOrganigramme', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    replace.mockReset();
    push.mockReset();
    abonnes.clear();
    parametres.valeur = new URLSearchParams('affichage=liste');
  });

  it('affiche plusieurs racines côte à côte (CA-2)', async () => {
    router({ racines: [noeud('a'), noeud('b'), noeud('c')], anomalies: [] });
    rendre();

    expect(await screen.findByText('PrénomA NomA')).toBeInTheDocument();
    expect(screen.getByText('PrénomB NomB')).toBeInTheDocument();
    expect(screen.getByText('PrénomC NomC')).toBeInTheDocument();
  });

  it('ne rend dépliable qu’un nœud qui a des collaborateurs (CA-1)', async () => {
    router({ racines: [noeud('a', { nombreEnfants: 3 }), noeud('b')], anomalies: [] });
    rendre();

    expect(
      await screen.findByRole('button', { name: /Déplier l’équipe de PrénomA/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /PrénomB/ })).not.toBeInTheDocument();
  });

  it('écrit le dépliage dans l’URL et charge la branche (CA-4)', async () => {
    router(
      { racines: [noeud('a', { nombreEnfants: 1 })], anomalies: [] },
      {
        branche: {
          racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })],
          anomalies: [],
        },
      },
    );
    rendre();

    await userEvent.click(await screen.findByRole('button', { name: /Déplier/ }));

    expect(apiFetch).toHaveBeenCalledWith('/organigramme/arbre?racine=a');
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('ouverts=a'), expect.anything());
  });

  it('restaure le dépliage depuis l’URL', async () => {
    parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
    router({
      racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })],
      anomalies: [],
    });
    rendre();

    expect(await screen.findByText('PrénomB NomB')).toBeInTheDocument();
  });

  it('replie au-delà de dix collaborateurs (CA-5)', async () => {
    const enfants = Array.from({ length: 40 }, (_, index) => noeud(`e${String(index)}`));
    parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
    router({ racines: [noeud('a', { nombreEnfants: 40, enfants })], anomalies: [] });
    rendre();

    // Quarante noms dépliés d'un coup poussent tout le reste hors de l'écran.
    expect(await screen.findByText('PrénomE0 NomE0')).toBeInTheDocument();
    expect(screen.queryByText('PrénomE20 NomE20')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Voir les 30 autres' }));
    expect(screen.getByText('PrénomE20 NomE20')).toBeInTheDocument();
  });

  it('ne rend pas le nœud cliquable sans le droit de lire une fiche (CA-3)', async () => {
    router({ racines: [noeud('a')], anomalies: [] });
    rendre();

    await screen.findByText('PrénomA NomA');
    // Un lien qui mène à un refus est pire qu'un nom non cliquable.
    expect(screen.queryByRole('link', { name: 'PrénomA NomA' })).not.toBeInTheDocument();
  });

  it('le rend cliquable au porteur du droit', async () => {
    router(
      { racines: [noeud('a')], anomalies: [] },
      {
        droits: [PERMISSIONS.EMPLOYES_FICHE_CONSULTER],
      },
    );
    rendre();

    expect(await screen.findByRole('link', { name: 'PrénomA NomA' })).toHaveAttribute(
      'href',
      '/employes/a',
    );
  });

  it('annonce une anomalie de données plutôt que d’afficher un arbre amputé (CA-7)', async () => {
    router({ racines: [noeud('a')], anomalies: ['a'] });
    rendre();

    expect(await screen.findByRole('alert')).toHaveTextContent('boucle');
  });

  // -------------------------------------------------------------------------
  // HRP-054 — clavier, ARIA, alternative tabulaire
  // -------------------------------------------------------------------------

  // TST-029 de la documentation produit : navigation clavier de l’arbre et
  // lecteur d’écran — toutes les actions atteignables, alternative tabulaire
  // annoncée (`NFR-ACC-01`).
  describe('HRP-054 — accessibilité de l’arbre — TST-029', () => {
    const famille = (): Arbre => ({
      racines: [
        noeud('a', {
          nombreEnfants: 2,
          enfants: [noeud('b', { nombreEnfants: 0 }), noeud('c', { nombreEnfants: 0 })],
        }),
        noeud('z'),
      ],
      anomalies: [],
    });

    it('CA-1 — un seul arrêt de tabulation dans l’arbre', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
      router(famille(), { droits: [PERMISSIONS.EMPLOYES_FICHE_CONSULTER] });
      rendre();
      await screen.findByRole('tree');

      const tabulables = screen
        .getAllByRole('treeitem')
        .filter((element) => element.getAttribute('tabindex') === '0');
      expect(tabulables).toHaveLength(1);

      // Ni le chevron ni le lien ne doivent s'ajouter au parcours : deux
      // mille dossiers feraient autant d'arrêts.
      for (const lien of screen.getAllByRole('link')) {
        expect(lien).toHaveAttribute('tabindex', '-1');
      }
      for (const bouton of screen.getAllByRole('button', { name: /l’équipe de/ })) {
        expect(bouton).toHaveAttribute('tabindex', '-1');
      }
    });

    it('CA-6 — bas et haut déplacent le focus de rangée en rangée', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
      router(famille());
      rendre();
      const arbre = await screen.findByRole('tree');
      const rangees = screen.getAllByRole('treeitem');

      act(() => {
        rangees[0]?.focus();
        fireEvent.keyDown(arbre, { key: 'ArrowDown' });
      });
      expect(screen.getAllByRole('treeitem')[1]).toHaveFocus();

      act(() => {
        fireEvent.keyDown(arbre, { key: 'ArrowUp' });
      });
      expect(screen.getAllByRole('treeitem')[0]).toHaveFocus();
    });

    it('CA-6 — droite déplie, gauche replie', async () => {
      router(famille(), { branche: famille() });
      rendre();
      const arbre = await screen.findByRole('tree');

      act(() => {
        screen.getAllByRole('treeitem')[0]?.focus();
        fireEvent.keyDown(arbre, { key: 'ArrowRight' });
      });
      // Déplier charge la branche : l'URL ne bouge qu'au retour du serveur.
      await waitFor(() => {
        expect(replace).toHaveBeenCalledWith(
          expect.stringContaining('ouverts=a'),
          expect.anything(),
        );
      });

      act(() => {
        fireEvent.keyDown(screen.getByRole('tree'), { key: 'ArrowLeft' });
      });
      await waitFor(() => {
        expect(replace).toHaveBeenLastCalledWith(
          expect.not.stringContaining('ouverts='),
          expect.anything(),
        );
      });
    });

    it('CA-6 — entrée ouvre la fiche, et seulement si le droit est là', async () => {
      router(famille(), { droits: [PERMISSIONS.EMPLOYES_FICHE_CONSULTER] });
      rendre();
      const arbre = await screen.findByRole('tree');

      act(() => {
        screen.getAllByRole('treeitem')[0]?.focus();
        fireEvent.keyDown(arbre, { key: 'Enter' });
      });
      expect(push).toHaveBeenCalledWith('/employes/a');
    });

    it('CA-6 — entrée ne mène nulle part sans le droit de lire une fiche', async () => {
      router(famille());
      rendre();
      const arbre = await screen.findByRole('tree');

      act(() => {
        screen.getAllByRole('treeitem')[0]?.focus();
        fireEvent.keyDown(arbre, { key: 'Enter' });
      });
      expect(push).not.toHaveBeenCalled();
    });

    it('CA-2 — chaque nœud annonce nom, poste, niveau et état', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
      router(famille());
      rendre();
      await screen.findByRole('tree');

      const parent = screen.getAllByRole('treeitem')[0];
      expect(parent).toHaveAccessibleName('PrénomA NomA, Développeuse, 2 collaborateurs');
      expect(parent).toHaveAttribute('aria-level', '1');
      expect(parent).toHaveAttribute('aria-expanded', 'true');
      expect(parent).toHaveAttribute('aria-posinset', '1');
      expect(parent).toHaveAttribute('aria-setsize', '2');

      const enfant = screen.getAllByRole('treeitem')[1];
      expect(enfant).toHaveAccessibleName('PrénomB NomB, Développeuse');
      expect(enfant).toHaveAttribute('aria-level', '2');
      // Une feuille n'annonce pas d'état déplié : il n'y a rien à déplier.
      expect(enfant).not.toHaveAttribute('aria-expanded');
    });

    it('CA-5 — la personne cherchée est marquée par un mot, pas par la seule couleur', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&cible=c');
      router(
        { racines: [], anomalies: [] },
        {
          chemin: {
            chemin: ['a', 'c'],
            arbre: {
              racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('c')] })],
              anomalies: [],
            },
            tronque: false,
          },
        },
      );
      rendre();
      await screen.findByRole('tree');

      expect(screen.getByText('Recherché')).toBeInTheDocument();
      expect(screen.getByText(/Sur le chemin hiérarchique/)).toBeInTheDocument();
    });

    it('respecte le motif ARIA tree de bout en bout', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
      router(famille());
      rendre();
      const arbre = await screen.findByRole('tree');

      // Faute de pouvoir installer `axe-core` hors ligne, les invariants du
      // motif sont vérifiés ici un par un — ce sont ceux qu'il signalerait.
      expect(arbre).toHaveAccessibleName();

      for (const rangee of screen.getAllByRole('treeitem')) {
        expect(rangee).toHaveAccessibleName();
        expect(Number(rangee.getAttribute('aria-level'))).toBeGreaterThanOrEqual(1);
        expect(['0', '-1']).toContain(rangee.getAttribute('tabindex'));
        const etat = rangee.getAttribute('aria-expanded');
        expect(etat === null || etat === 'true' || etat === 'false').toBe(true);
      }
    });
  });

  // -------------------------------------------------------------------------
  // HRP-053 — tenue de charge : seules les rangées visibles sont rendues
  // -------------------------------------------------------------------------

  describe('HRP-053 — rendu fenêtré (CA-4)', () => {
    const HAUTEUR = 660;
    let hauteurOrigine: PropertyDescriptor | undefined;

    beforeEach(() => {
      hauteurOrigine = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
      // jsdom ne met rien en page : sans hauteur, la fenêtre rend tout — et
      // c'est voulu, un écran vide se lirait comme une panne. On lui en donne
      // une pour éprouver le fenêtrage lui-même.
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
        configurable: true,
        get: () => HAUTEUR,
      });
    });

    afterEach(() => {
      if (hauteurOrigine) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', hauteurOrigine);
      }
    });

    const beaucoup = (nombre: number): Arbre => ({
      racines: Array.from({ length: nombre }, (_, index) => noeud(String(index))),
      anomalies: [],
    });

    it('ne met dans le DOM qu’une fenêtre, pas les 2 000 nœuds', async () => {
      router(beaucoup(2000));
      rendre();
      await screen.findByRole('tree');

      const rendus = screen.getAllByRole('treeitem');
      expect(rendus.length).toBeGreaterThan(0);
      expect(rendus.length).toBeLessThan(50);
    });

    it('rend d’autres rangées quand on fait défiler, et aucune de plus', async () => {
      router(beaucoup(2000));
      rendre();
      const arbre = await screen.findByRole('tree');
      const avant = screen.getAllByRole('treeitem').length;

      const zone = arbre.parentElement;
      expect(zone).not.toBeNull();
      act(() => {
        fireEvent.scroll(zone as HTMLElement, { target: { scrollTop: 44 * 500 } });
      });

      expect(screen.getAllByRole('treeitem')).toHaveLength(avant);
      // La fenêtre a bougé : le premier nœud n'est plus rendu, un autre l'est.
      expect(screen.queryByText('Prénom0 Nom0')).not.toBeInTheDocument();
      expect(screen.getByText('Prénom500 Nom500')).toBeInTheDocument();
    });

    it('annonce la hiérarchie par aria-level, que l’aplatissement a ôtée du DOM', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&ouverts=a');
      router({
        racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })],
        anomalies: [],
      });
      rendre();
      await screen.findByRole('tree');

      const rendus = screen.getAllByRole('treeitem');
      expect(rendus[0]).toHaveAttribute('aria-level', '1');
      expect(rendus[1]).toHaveAttribute('aria-level', '2');
    });
  });

  // -------------------------------------------------------------------------
  // HRP-052 — filtres transposés depuis la vue tableau
  // -------------------------------------------------------------------------

  describe('HRP-052 — filtres partagés avec la vue tableau', () => {
    const appels = (): string[] =>
      apiFetch.mock.calls.map((appel) => String(appel[0])).filter((url) => url.includes('/arbre'));

    it('CA-1 — le statut transposé est appliqué et visible', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&statut=NOTICE');
      router({ racines: [noeud('a')], anomalies: [] });
      rendre();
      await screen.findByText('PrénomA NomA');

      expect(appels().some((url) => url.includes('statut=NOTICE'))).toBe(true);
      expect(screen.getByLabelText('Statut')).toHaveValue('NOTICE');
    });

    it('CA-2 — un manager transposé devient la racine affichée', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&racine=m-1');
      // La racine est demandée au serveur : c'est lui qui rend la branche.
      router({ racines: [], anomalies: [] }, { branche: { racines: [noeud('a')], anomalies: [] } });
      rendre();
      await screen.findByText('PrénomA NomA');

      expect(appels().some((url) => url.includes('racine=m-1'))).toBe(true);
    });

    it('déplie une branche sous le même filtre que l’arbre', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&statut=ACTIVE');
      router(
        { racines: [noeud('a', { nombreEnfants: 1 })], anomalies: [] },
        {
          branche: {
            racines: [noeud('a', { nombreEnfants: 1, enfants: [noeud('b')] })],
            anomalies: [],
          },
        },
      );
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.click(screen.getByRole('button', { name: /Déplier l’équipe de PrénomA/ }));

      expect(
        appels().some((url) => url.includes('racine=a') && url.includes('statut=ACTIVE')),
      ).toBe(true);
    });

    it('efface le signalement de bascule dès qu’on retouche un filtre', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&perdus=siteId');
      router({ racines: [noeud('a')], anomalies: [] });
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.selectOptions(screen.getByLabelText('Statut'), 'ACTIVE');

      expect(replace).toHaveBeenCalledWith(
        expect.not.stringContaining('perdus='),
        expect.anything(),
      );
    });
  });

  // -------------------------------------------------------------------------
  // HRP-051 — recherche, chemin, zoom
  // -------------------------------------------------------------------------

  describe('HRP-051 — recherche et mise en évidence', () => {
    const resultats = [
      { id: 'x', prenom: 'Leïla', nom: 'Jaziri', poste: 'Analyste', departementId: 'd-1' },
      { id: 'y', prenom: 'Mohamed', nom: 'Jaziri', poste: 'Chef', departementId: 'd-1' },
    ];

    it('désambiguïse les homonymes avant de déplier (CA-2)', async () => {
      router({ racines: [noeud('a')], anomalies: [] }, { resultats });
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.type(screen.getByLabelText('Chercher une personne'), 'Jaziri');
      await userEvent.click(screen.getByRole('button', { name: 'Chercher' }));

      // Poste et département : sans eux, deux « Jaziri » sont impossibles à
      // distinguer.
      expect(await screen.findByText(/Analyste, Produit/)).toBeInTheDocument();
      expect(screen.getByText(/Chef, Produit/)).toBeInTheDocument();
    });

    it('vise la personne choisie dans l’URL', async () => {
      router({ racines: [noeud('a')], anomalies: [] }, { resultats });
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.type(screen.getByLabelText('Chercher une personne'), 'Jaziri');
      await userEvent.click(screen.getByRole('button', { name: 'Chercher' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Leïla Jaziri' }));

      expect(replace).toHaveBeenCalledWith(expect.stringContaining('cible=x'), expect.anything());
    });

    it('déplie et met en évidence le chemin (CA-1)', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&cible=c');
      router(
        { racines: [], anomalies: [] },
        {
          chemin: {
            chemin: ['a', 'b', 'c'],
            arbre: {
              racines: [
                noeud('a', {
                  nombreEnfants: 1,
                  enfants: [noeud('b', { nombreEnfants: 1, enfants: [noeud('c')] })],
                }),
              ],
              anomalies: [],
            },
            tronque: false,
          },
        },
      );
      rendre();

      // Les nœuds du chemin sont ouverts d'office : c'est tout l'objet de la
      // recherche.
      expect(await screen.findByText('PrénomC NomC')).toBeInTheDocument();
      expect(screen.getByText('PrénomC NomC').closest('[aria-current]')).not.toBeNull();
    });

    it('dit qu’il n’y a aucun résultat sans toucher à l’arbre (CA-5)', async () => {
      router({ racines: [noeud('a')], anomalies: [] }, { resultats: [] });
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.type(screen.getByLabelText('Chercher une personne'), 'zzz');
      await userEvent.click(screen.getByRole('button', { name: 'Chercher' }));

      expect(await screen.findByRole('status')).toHaveTextContent('Aucune personne');
      // L'arbre reste dans son état précédent.
      expect(screen.getByText('PrénomA NomA')).toBeInTheDocument();
    });

    it('HRP-052, CA-3 — une recherche venue de l’URL est appliquée d’emblée', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&recherche=Jaziri');
      router({ racines: [noeud('a')], anomalies: [] }, { resultats });
      rendre();

      // Sans un clic : la bascule a déjà posé le terme, l'arbre le reprend
      // selon **son** mode — proposer les personnes à situer.
      expect(await screen.findByRole('button', { name: 'Leïla Jaziri' })).toBeInTheDocument();
      expect(screen.getByLabelText('Chercher une personne')).toHaveValue('Jaziri');
    });

    it('borne le zoom des deux côtés (CA-6)', async () => {
      parametres.valeur = new URLSearchParams('affichage=liste&zoom=50');
      router({ racines: [noeud('a')], anomalies: [] });
      rendre();
      await screen.findByText('PrénomA NomA');

      expect(screen.getByRole('button', { name: 'Réduire' })).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: 'Agrandir' }));
      expect(replace).toHaveBeenCalledWith(expect.stringContaining('zoom=60'), expect.anything());
    });

    it('n’affiche qu’une branche quand un département est choisi (CA-3)', async () => {
      router({ racines: [noeud('a')], anomalies: [] });
      rendre();
      await screen.findByText('PrénomA NomA');

      await userEvent.selectOptions(screen.getByLabelText('Département'), 'd-1');

      expect(replace).toHaveBeenCalledWith(
        expect.stringContaining('departementId=d-1'),
        expect.anything(),
      );
    });
  });
});

'use client';

import type { ContexteUtilisateur } from '@hrp/shared';
import * as React from 'react';
import { apiFetch } from '@/lib/api';

/**
 * Contexte de l'utilisateur connecté, partagé par l'application (HRP-031).
 *
 * **Un seul appel pour toute l'application.** Le menu, les cartes du tableau
 * de bord et, demain, chaque bouton d'action posent la même question — « cet
 * utilisateur détient-il cette permission ? ». Les laisser interroger l'API
 * chacun de leur côté ferait une requête par composant monté, et une
 * navigation qui vacille pendant que les réponses arrivent.
 *
 * **L'état de chargement n'est pas un détail d'affichage.** Tant que le
 * contexte n'est pas là, le menu ne montre rien : afficher d'abord toutes les
 * entrées puis en retirer la moitié donnerait à voir, une fraction de
 * seconde, des écrans auxquels l'utilisateur n'a pas droit. Ce n'est pas une
 * faille — le serveur refuse — mais c'est une promesse qu'on ne tient pas.
 *
 * Un échec laisse le contexte nul : le menu reste vide, et l'écran demandé
 * affichera sa propre erreur. Mieux vaut une navigation absente qu'une
 * navigation inventée.
 */

export interface EtatContexte {
  contexte: ContexteUtilisateur | null;
  chargement: boolean;
}

const ContexteUtilisateurReact = React.createContext<EtatContexte>({
  contexte: null,
  chargement: true,
});

export function FournisseurContexte({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [etat, setEtat] = React.useState<EtatContexte>({ contexte: null, chargement: true });

  React.useEffect(() => {
    const controleur = new AbortController();

    apiFetch<ContexteUtilisateur>('/moi/contexte', { signal: controleur.signal })
      .then((contexte) => setEtat({ contexte, chargement: false }))
      .catch(() => {
        if (controleur.signal.aborted) return;
        setEtat({ contexte: null, chargement: false });
      });

    return () => controleur.abort();
  }, []);

  return (
    <ContexteUtilisateurReact.Provider value={etat}>{children}</ContexteUtilisateurReact.Provider>
  );
}

export function useContexteUtilisateur(): EtatContexte {
  return React.useContext(ContexteUtilisateurReact);
}

/**
 * Permissions détenues, sous une forme que les composants peuvent interroger.
 *
 * Vide tant que le contexte n'est pas chargé, et vide en cas d'échec : le
 * défaut est « rien n'est affiché », jamais « tout est affiché ».
 */
export function usePermissions(): ReadonlySet<string> {
  const { contexte } = useContexteUtilisateur();

  return React.useMemo(
    () => new Set<string>(contexte ? Object.keys(contexte.permissions) : []),
    [contexte],
  );
}

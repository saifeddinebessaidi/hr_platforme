'use client';

import * as React from 'react';
import { ApiError, apiFetch, type ClientErrorCode } from '@/lib/api';

/**
 * Chargement d'une ressource de l'API, pour les écrans qui en lisent
 * plusieurs (HRP-034, HRP-039).
 *
 * Écrit une fois et non par écran : la mécanique — annuler la requête en
 * cours, ne pas laisser une réponse en retard écraser un filtre déjà changé,
 * ramener l'échec à un code affichable — se recopierait à l'identique partout,
 * et c'est exactement la duplication dont une version finit par diverger.
 */

export interface Traduire {
  (cle: string, params?: Record<string, string | number>): string;
}

export interface EtatListe<T> {
  chargement: boolean;
  items: readonly T[];
  erreur?: ClientErrorCode | undefined;
}

/**
 * Charge une liste.
 *
 * `version` est le levier de rechargement : après une écriture, on **rejoue
 * la liste au serveur** plutôt que de la recomposer de tête. Une recomposition
 * locale tiendrait jusqu'au jour où le serveur normaliserait un code ou
 * refuserait un rattachement — et l'écran montrerait alors autre chose que ce
 * qui est en base.
 *
 * L'état de chargement se **déduit** de l'URL demandée : une réponse en
 * retard n'écrase donc pas un filtre déjà changé.
 *
 * `chemin` nul : rien n'est chargé — comme `useRessource`. Le cas d'une
 * liste qu'une permission ferme (`HRP-062`) : ne pas la demander vaut mieux
 * que la demander pour en jeter le 403.
 */
export function useListe<T>(chemin: string | null, version: number): EtatListe<T> {
  const requete = `${chemin ?? ''}#${String(version)}`;
  const [reponse, setReponse] = React.useState<{
    requete: string;
    items?: readonly T[];
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    if (chemin === null) return;
    const controleur = new AbortController();

    apiFetch<T[]>(chemin, { signal: controleur.signal })
      .then((items) => setReponse({ requete, items }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setReponse({ requete, erreur: cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR' });
      });

    return () => controleur.abort();
  }, [chemin, requete]);

  if (chemin === null) return { chargement: false, items: [] };
  if (reponse?.requete !== requete) return { chargement: true, items: [] };
  return { chargement: false, items: reponse.items ?? [], erreur: reponse.erreur };
}

export interface EtatRessource<T> {
  chargement: boolean;
  valeur?: T | undefined;
  erreur?: ClientErrorCode | undefined;
}

/**
 * Charge une ressource **unique** — un objet, pas une liste.
 *
 * Distincte de `useListe` plutôt qu'un cas particulier de celle-ci : la
 * configuration des champs modifiables (`HRP-035`) comme la fiche d'un
 * employé (`HRP-039`) sont des objets, et les faire passer pour des tableaux
 * obligerait chaque lecteur à un transtypage qui finirait par mentir le jour
 * où le contrat changera.
 *
 * `chemin` nul : rien n'est chargé — le cas d'un écran de création, qui n'a
 * pas encore de ressource à lire.
 */
export function useRessource<T>(chemin: string | null, version: number): EtatRessource<T> {
  const requete = `${chemin ?? ''}#${String(version)}`;
  const [reponse, setReponse] = React.useState<{
    requete: string;
    valeur?: T;
    erreur?: ClientErrorCode;
  } | null>(null);

  React.useEffect(() => {
    if (chemin === null) return;
    const controleur = new AbortController();

    apiFetch<T>(chemin, { signal: controleur.signal })
      .then((valeur) => setReponse({ requete, valeur }))
      .catch((cause: unknown) => {
        if (controleur.signal.aborted) return;
        setReponse({ requete, erreur: cause instanceof ApiError ? cause.code : 'INTERNAL_ERROR' });
      });

    return () => controleur.abort();
  }, [chemin, requete]);

  if (chemin === null) return { chargement: false };
  if (reponse?.requete !== requete) return { chargement: true };
  return { chargement: false, valeur: reponse.valeur, erreur: reponse.erreur };
}

/**
 * Écritures d'un écran de configuration : l'état « en cours », le dernier
 * refus traduit, le dernier succès (HRP-034, HRP-057).
 *
 * Écrit une fois et non par écran : la mécanique — bloquer pendant l'appel,
 * recharger la liste au serveur plutôt que de la recomposer de tête, traduire
 * un refus en phrase française — se recopierait à l'identique partout. Ce qui
 * diffère d'un écran à l'autre est le **vocabulaire des refus** ; c'est donc
 * lui, et lui seul, qui est passé en paramètre.
 */
export interface Actions {
  enCours: boolean;
  erreur: string | null;
  succes: string | null;
  /** Exécute une écriture, recharge la liste, et traduit un éventuel refus. */
  agir: (appel: () => Promise<unknown>, message: string) => Promise<boolean>;
  oublier: () => void;
}

export function useActionsAvec(
  recharger: () => void,
  traduireRefus: (cause: unknown) => string,
): Actions {
  const [enCours, setEnCours] = React.useState(false);
  const [erreur, setErreur] = React.useState<string | null>(null);
  const [succes, setSucces] = React.useState<string | null>(null);

  const agir = React.useCallback(
    async (appel: () => Promise<unknown>, message: string): Promise<boolean> => {
      setEnCours(true);
      setErreur(null);
      setSucces(null);
      try {
        await appel();
        setSucces(message);
        recharger();
        return true;
      } catch (cause) {
        setErreur(traduireRefus(cause));
        return false;
      } finally {
        setEnCours(false);
      }
    },
    [recharger, traduireRefus],
  );

  const oublier = React.useCallback(() => {
    setErreur(null);
    setSucces(null);
  }, []);

  return { enCours, erreur, succes, agir, oublier };
}

/** Chemin de liste, avec le filtre d'archives. */
export function cheminListe(ressource: string, inclureArchives: boolean): string {
  return inclureArchives ? `/${ressource}?inclureArchives=true` : `/${ressource}`;
}

/**
 * Désignation du valideur d'une demande de congé (HRP-063, `RG-CON-04`).
 *
 * La cascade tient en une phrase — « le manager direct ; en son absence et
 * si une délégation est définie, le remplaçant ; sinon les RH » — et en une
 * règle absolue : **nul ne valide sa propre demande**.
 *
 * Quatre décisions portent ce fichier.
 *
 *  • **La règle absolue n'est pas une étape de la cascade, c'est un filtre
 *    posé sur chacune.** « Si le manager est le demandeur, passer au
 *    suivant » écrit en une branche aurait laissé le délégué non filtré le
 *    jour où `HRP-127` le livrera. Ici chaque candidat traverse le même
 *    tamis, et un candidat ajouté demain le traverse aussi.
 *  • **Les RH sont une population, pas une personne.** Désigner nommément
 *    un responsable au hasard parmi quatre, c'est charger quelqu'un sans
 *    qu'il l'ait su et dédouaner les trois autres ; `HRP-055` a tranché la
 *    même question dans l'autre sens — « visible et non attribué » plutôt
 *    que « attribué au hasard ». La résolution rend donc une **source** et,
 *    seulement quand elle en a une, un compte.
 *  • **La source est ce qui se fige** (`CA-6`), pas seulement l'identifiant :
 *    une demande partie aux RH faute de manager ne doit pas retomber sur le
 *    manager nommé la semaine suivante.
 *  • **Aucune liste vide ne fait échouer la résolution.** Une entreprise
 *    sans responsable RH existe — c'est le premier jour. La demande reste
 *    alors sans valideur désigné, visible, plutôt que refusée : un congé
 *    qu'on ne peut pas déposer parce que personne ne peut le lire serait un
 *    blocage que l'employé ne peut pas lever.
 *
 * Hors de ce fichier : qui *est* RH (une question de permissions, résolue au
 * serveur), la délégation explicite (`HRP-127`), et la réaffectation d'une
 * demande dont le valideur a été désactivé (tâche de `HRP-063`).
 */

/**
 * D'où vient le valideur. Figée sur la demande à la soumission.
 *
 * `DELEGUE` est produit depuis `HRP-127` : une délégation active du manager
 * vaut absence, et son délégataire prend sa place dans la cascade. La valeur
 * existait d'avance pour que l'ajouter ne soit pas une migration
 * d'énumération — même raison que `BROUILLON` en `HRP-060`.
 *
 * `ETAPE` vient de `HRP-067` : une étape de circuit peut désigner un **rôle**
 * ou une **personne nommée**, qui n'est ni un manager ni les RH. Les faire
 * passer pour un manager aurait menti à l'écran, qui affiche « confiée à »
 * d'après cette colonne.
 */
export const SOURCES_VALIDEUR = ['MANAGER', 'DELEGUE', 'RH', 'ETAPE'] as const;

export type SourceValideur = (typeof SOURCES_VALIDEUR)[number];

/** Les candidats, dans l'ordre où `RG-CON-04` les énumère. */
export interface CandidatsValideur {
  /** Compte du demandeur. `null` si son dossier n'est rattaché à aucun. */
  demandeurUserId: string | null;
  /** Compte du manager direct, s'il en a un et s'il a un compte. */
  managerUserId: string | null;
  /**
   * Compte du remplaçant désigné (`HRP-127`), quand le manager a une
   * délégation active — auquel cas `managerUserId` vaut `null`.
   */
  delegueUserId: string | null;
  /** Comptes pouvant valider à l'échelle de l'entreprise. */
  rhUserIds: readonly string[];
}

/** Qui validera, et à quel titre. */
export interface ResolutionValideur {
  source: SourceValideur;
  /** `null` pour `RH` : c'est une population, et elle n'est pas nommée. */
  userId: string | null;
  /**
   * Comptes à prévenir de la demande.
   *
   * Un seul pour un manager ou un délégué, toute la population pour les RH.
   * Distinct de `userId` parce que prévenir et être responsable ne sont pas
   * la même chose : on prévient quatre personnes d'une demande dont aucune
   * n'est nommément chargée.
   */
  aPrevenir: readonly string[];
}

/**
 * La cascade de `RG-CON-04`, en fonction pure.
 *
 * Le demandeur est écarté de **chaque** candidat, pas seulement du premier :
 * c'est `TST-012`, et c'est aussi ce qui fait qu'un responsable RH qui est
 * aussi manager ne se retrouve pas valideur de lui-même par l'autre bout de
 * la cascade.
 */
export function resoudreValideur(candidats: CandidatsValideur): ResolutionValideur {
  const soi = candidats.demandeurUserId;
  const autre = (userId: string | null): userId is string =>
    userId !== null && userId !== '' && userId !== soi;

  if (autre(candidats.managerUserId)) {
    return {
      source: 'MANAGER',
      userId: candidats.managerUserId,
      aPrevenir: [candidats.managerUserId],
    };
  }

  if (autre(candidats.delegueUserId)) {
    return {
      source: 'DELEGUE',
      userId: candidats.delegueUserId,
      aPrevenir: [candidats.delegueUserId],
    };
  }

  // Les RH : une population, jamais un nom tiré au sort. Le demandeur en
  // sort — un responsable RH ne valide pas son propre congé, même lorsqu'il
  // est le seul responsable RH de l'entreprise (`CA-4`).
  return {
    source: 'RH',
    userId: null,
    aPrevenir: [...new Set(candidats.rhUserIds)].filter(autre),
  };
}

/**
 * La règle absolue, isolée pour être posée partout (`RG-CON-04`, `TST-012`).
 *
 * Elle est vérifiée **à la résolution et à la décision** : la première
 * empêche de désigner, la seconde empêche d'agir — et seule la seconde
 * protège du responsable RH qui ouvrirait sa propre demande, puisque rien ne
 * l'y a désigné.
 */
export function estSaPropreDemande(
  demandeurUserId: string | null,
  acteurUserId: string | null,
): boolean {
  return demandeurUserId !== null && acteurUserId !== null && demandeurUserId === acteurUserId;
}

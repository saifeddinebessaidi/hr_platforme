/**
 * Mon équipe — écran `EMP-ESP-003` (HRP-071, `EXI-ESP-03`).
 *
 * La composition de l'équipe est une **fonction pure** : « qui est mon
 * collègue » se décide à partir de trois identifiants et d'une liste, et une
 * règle éprouvée sur un tableau de cas vaut mieux que la même règle éprouvée
 * à travers une requête et deux jointures.
 *
 * Trois décisions la portent.
 *
 * **« Mon équipe » est une définition, pas une requête.** `EXI-ESP-03` dit
 * « mon manager et mes collègues directs » : ceux qui partagent mon manager,
 * **moi excepté** — `CA-1` compte six personnes pour un manager et cinq
 * collègues, et je n'en suis pas. La carte d'accueil de `HRP-069`, elle,
 * m'incluait : elle répond à « voici votre équipe », celui-ci à « voici qui
 * joindre », et c'est pourquoi la projection diffère aussi.
 *
 * **Un manager voit deux sections** (`CA-2`), et non une liste fondue : être
 * le pair de quelqu'un et être son responsable n'appellent ni le même regard
 * ni les mêmes gestes. Les confondre aurait fait une liste plus longue et
 * moins lisible.
 *
 * **Sans manager, le repli est nommé** (`CA-5`). Montrer le département sans
 * le dire laisserait croire que ces gens sont des collègues directs ; le
 * `repli` voyage donc dans la réponse, pour que l'écran l'explique au lieu
 * de l'afficher comme un fait.
 *
 * Ce qui **n'est pas** dans la projection est aussi une décision : ni
 * coordonnée personnelle, ni salaire, ni statut détaillé (`CA-3`). Le statut
 * en particulier est la réponse à « qui est en préavis ? », question que
 * l'annuaire refuse déjà (`HRP-041`, CA-2) — et un écran plus bavard que
 * l'annuaire sur la même population n'aurait pas tenu une semaine.
 */

/** Un membre de l'équipe, tel que l'écran le montre (`CA-3`). */
export interface MembreEquipe {
  employeId: string;
  nom: string;
  poste: string;
  /** Adresse professionnelle : c'est par elle qu'on joint quelqu'un. */
  emailPro: string;
  /**
   * Absent aujourd'hui, **sans type ni motif** (`CA-4`, `RG-CON-05`).
   *
   * Un booléen et non une absence décrite : la règle n'est pas paramétrable,
   * et un champ qui porterait le type attendrait seulement qu'on oublie de
   * le retirer.
   */
  absent: boolean;
}

/**
 * Pourquoi la liste n'est pas celle qu'on attendait.
 *
 * `DEPARTEMENT` : le dossier n'a pas de manager, la liste est donc celle du
 * département (`CA-5`). `null` : l'équipe est bien l'équipe.
 */
export type RepliEquipe = 'DEPARTEMENT';

export interface MonEquipe {
  manager: MembreEquipe | null;
  /** Mes pairs — même manager que moi, moi excepté. */
  collegues: readonly MembreEquipe[];
  /** Ceux dont je suis le manager direct. Vide pour la plupart (`CA-2`). */
  collaborateurs: readonly MembreEquipe[];
  repli: RepliEquipe | null;
  /** Nom du département, pour que le repli s'explique. */
  departement: string | null;
}

/** Une ligne de dossier, telle que la composition la lit. */
export interface DossierEquipe {
  id: string;
  nom: string;
  poste: string;
  emailPro: string;
  managerId: string | null;
}

export interface ContexteEquipe {
  /** Mon dossier. */
  id: string;
  managerId: string | null;
  departement: string | null;
}

/**
 * Compose l'équipe (`CA-1`, `CA-2`, `CA-5`).
 *
 * `lignes` porte les dossiers **en poste** du périmètre utile — les partis
 * en sont déjà sortis (`CA-6`), et c'est la requête qui le fait : filtrer
 * deux fois à deux endroits, c'est filtrer différemment un jour (`HRP-061`).
 *
 * `absents` est l'ensemble des dossiers absents aujourd'hui. Un ensemble
 * d'identifiants et rien d'autre : il n'y a ainsi **aucun chemin** par lequel
 * un type de congé entrerait dans cette réponse.
 */
export function composerEquipe(
  moi: ContexteEquipe,
  lignes: readonly DossierEquipe[],
  absents: ReadonlySet<string>,
): MonEquipe {
  const membre = (ligne: DossierEquipe): MembreEquipe => ({
    employeId: ligne.id,
    nom: ligne.nom,
    poste: ligne.poste,
    emailPro: ligne.emailPro,
    absent: absents.has(ligne.id),
  });

  const collaborateurs = lignes
    .filter((ligne) => ligne.managerId === moi.id && ligne.id !== moi.id)
    .map(membre);

  if (moi.managerId === null) {
    return {
      manager: null,
      // `CA-5` — le département, et le repli est **dit** plutôt que deviné.
      collegues: lignes
        .filter((ligne) => ligne.id !== moi.id && ligne.managerId !== moi.id)
        .map(membre),
      collaborateurs,
      repli: 'DEPARTEMENT',
      departement: moi.departement,
    };
  }

  const manager = lignes.find((ligne) => ligne.id === moi.managerId);

  return {
    manager: manager ? membre(manager) : null,
    collegues: lignes
      .filter(
        (ligne) =>
          ligne.managerId === moi.managerId && ligne.id !== moi.id && ligne.id !== moi.managerId,
      )
      .map(membre),
    collaborateurs,
    repli: null,
    departement: moi.departement,
  };
}

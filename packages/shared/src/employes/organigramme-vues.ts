/**
 * Organigramme — bascule entre les deux vues (HRP-052, `EXI-ORG-05`).
 *
 * `RG-ORG-02` veut que les deux vues lisent la même source et appliquent le
 * même contrôle d'accès. `EXI-ORG-05` ajoute qu'on passe de l'une à l'autre
 * **sans perdre sa sélection**. Cela suppose un **état de filtrage unique** —
 * un seul objet, posé dans l'URL, lu par les deux vues —, et non deux états
 * parallèles qu'il faudrait tenir synchronisés : le jour où ils divergent,
 * c'est l'écran qui ment.
 *
 * Tous les filtres ne se transposent pas à l'identique, et c'est la raison
 * d'être de ce fichier :
 *
 *  • le **département** et le **statut** s'appliquent de la même façon des
 *    deux côtés ;
 *  • le **manager** n'est pas un filtre dans un arbre, c'est un **point de
 *    départ** : il devient la racine affichée (`CA-2`) ;
 *  • la **recherche** se conserve, mais s'applique selon le mode de la vue
 *    cible (`CA-3`) — un filtre de liste d'un côté, la désignation d'une
 *    personne à situer de l'autre ;
 *  • le **site** et le **poste** n'ont pas d'équivalent dans l'arbre, qui ne
 *    sait découper que par département. Ils sont **marqués non
 *    transposables** et **signalés** (`CA-4`) : les laisser tomber en silence
 *    ferait croire à une sélection qu'on ne regarde pas.
 *
 * Ce qui n'est **pas** un filtre ne voyage pas et n'est pas signalé : le tri,
 * la page, le zoom et le dépliage décrivent une façon de regarder, pas une
 * population. Les faire traverser demanderait de leur inventer un sens dans
 * une vue qui n'en a pas.
 *
 * Fonctions **pures**, éprouvées sans navigateur : la transposition est la
 * seule chose que la bascule fait, et elle doit se tester dans les deux sens.
 */

// ---------------------------------------------------------------------------
// Vues
// ---------------------------------------------------------------------------

export const VUES_ORGANIGRAMME = ['tableau', 'arbre'] as const;

export type VueOrganigramme = (typeof VUES_ORGANIGRAMME)[number];

/** Écran `EMP-ORG-001` et écran `EMP-ORG-002`. */
export const CHEMIN_VUE: Record<VueOrganigramme, string> = {
  tableau: '/organigramme',
  arbre: '/organigramme/arbre',
};

/** L'autre vue — il n'y en a que deux, et la bascule est une alternance. */
export function vueOpposee(vue: VueOrganigramme): VueOrganigramme {
  return vue === 'tableau' ? 'arbre' : 'tableau';
}

// ---------------------------------------------------------------------------
// État de filtrage partagé
// ---------------------------------------------------------------------------

export const CLES_FILTRES_ORGANIGRAMME = [
  'recherche',
  'departementId',
  'siteId',
  'managerId',
  'poste',
  'statut',
] as const;

export type CleFiltreOrganigramme = (typeof CLES_FILTRES_ORGANIGRAMME)[number];

/**
 * L'état de filtrage, **un seul pour les deux vues**.
 *
 * Des chaînes et non des `undefined` : la valeur vient d'un paramètre d'URL,
 * où « absent » et « vide » sont la même chose, et distinguer les deux dans
 * le modèle n'aurait servi qu'à multiplier les cas.
 */
export type FiltresOrganigramme = Record<CleFiltreOrganigramme, string>;

export const FILTRES_ORGANIGRAMME_VIDES: FiltresOrganigramme = {
  recherche: '',
  departementId: '',
  siteId: '',
  managerId: '',
  poste: '',
  statut: '',
};

// ---------------------------------------------------------------------------
// Table de correspondance — explicite, y compris pour ce qui ne passe pas
// ---------------------------------------------------------------------------

export interface CorrespondanceFiltre {
  cle: CleFiltreOrganigramme;
  /** Nom du paramètre d'URL dans la vue tableau. */
  tableau: string | null;
  /** Nom du paramètre d'URL dans la vue arbre, `null` : non transposable. */
  arbre: string | null;
}

/**
 * La table, **écrite une fois**.
 *
 * Elle est la seule définition de « ce filtre devient quoi dans l'autre
 * vue ». Un second endroit qui le redirait — une condition dans le sélecteur,
 * un cas particulier dans l'arbre — finirait par ne plus dire la même chose,
 * et la bascule perdrait des filtres sans que personne ne le voie.
 */
export const CORRESPONDANCES_FILTRES: readonly CorrespondanceFiltre[] = [
  { cle: 'recherche', tableau: 'recherche', arbre: 'recherche' },
  { cle: 'departementId', tableau: 'departementId', arbre: 'departementId' },
  { cle: 'statut', tableau: 'statut', arbre: 'statut' },
  // `CA-2` — dans un arbre, filtrer par manager n'a pas de sens : on se place
  // sous lui. Le filtre devient la racine affichée.
  { cle: 'managerId', tableau: 'managerId', arbre: 'racine' },
  // L'arbre ne découpe que par département : un filtre de site ou de poste y
  // couperait des branches au milieu et rendrait des orphelins.
  { cle: 'siteId', tableau: 'siteId', arbre: null },
  { cle: 'poste', tableau: 'poste', arbre: null },
];

/** Paramètre portant les filtres abandonnés, pour que la cible les nomme. */
export const PARAM_FILTRES_PERDUS = 'perdus';

const SEPARATEUR_PERDUS = ',';

function parametrePour(correspondance: CorrespondanceFiltre, vue: VueOrganigramme): string | null {
  return vue === 'tableau' ? correspondance.tableau : correspondance.arbre;
}

// ---------------------------------------------------------------------------
// Lecture et écriture
// ---------------------------------------------------------------------------

/**
 * L'état de filtrage tel qu'une URL de cette vue le porte.
 *
 * C'est l'inverse exact de {@link parametresPourVue} : ce qu'une vue écrit,
 * l'autre le relit sous son propre nom de paramètre.
 */
export function lireFiltres(
  parametres: URLSearchParams,
  vue: VueOrganigramme,
): FiltresOrganigramme {
  const filtres: FiltresOrganigramme = { ...FILTRES_ORGANIGRAMME_VIDES };

  for (const correspondance of CORRESPONDANCES_FILTRES) {
    const nom = parametrePour(correspondance, vue);
    if (nom === null) continue;
    filtres[correspondance.cle] = parametres.get(nom) ?? '';
  }

  return filtres;
}

export interface TranspositionFiltres {
  /** Les paramètres de la vue cible, sous ses propres noms. */
  parametres: URLSearchParams;
  /** Les filtres posés que la vue cible ne sait pas appliquer (`CA-4`). */
  perdus: readonly CleFiltreOrganigramme[];
}

/**
 * Traduit l'état partagé dans les paramètres d'une vue.
 *
 * Un filtre non transposable est **abandonné et rendu** : le laisser dans
 * l'URL sans l'appliquer serait pire que de l'oublier — un collègue ouvrant
 * le lien verrait un filtre inscrit et une liste qui n'en tient pas compte.
 */
export function parametresPourVue(
  filtres: FiltresOrganigramme,
  vue: VueOrganigramme,
): TranspositionFiltres {
  const parametres = new URLSearchParams();
  const perdus: CleFiltreOrganigramme[] = [];

  for (const correspondance of CORRESPONDANCES_FILTRES) {
    const valeur = filtres[correspondance.cle];
    if (valeur === '') continue;

    const nom = parametrePour(correspondance, vue);
    if (nom === null) perdus.push(correspondance.cle);
    else parametres.set(nom, valeur);
  }

  if (perdus.length > 0) parametres.set(PARAM_FILTRES_PERDUS, perdus.join(SEPARATEUR_PERDUS));

  return { parametres, perdus };
}

/**
 * L'adresse de l'autre vue, filtres conservés.
 *
 * Tout le geste de bascule tient là : lire sous les noms de la vue d'origine,
 * réécrire sous ceux de la cible. Le reste de l'URL — tri, page, zoom,
 * dépliage — ne traverse pas : il décrit un regard, pas une sélection.
 */
export function cheminVersVue(
  parametres: URLSearchParams,
  depuis: VueOrganigramme,
  vers: VueOrganigramme,
): { href: string; perdus: readonly CleFiltreOrganigramme[] } {
  const { parametres: cibles, perdus } = parametresPourVue(lireFiltres(parametres, depuis), vers);
  const requete = cibles.toString();

  return { href: requete === '' ? CHEMIN_VUE[vers] : `${CHEMIN_VUE[vers]}?${requete}`, perdus };
}

/** Les filtres abandonnés que l'URL courante signale (`CA-4`). */
export function lireFiltresPerdus(parametres: URLSearchParams): readonly CleFiltreOrganigramme[] {
  const brut = parametres.get(PARAM_FILTRES_PERDUS) ?? '';

  return brut
    .split(SEPARATEUR_PERDUS)
    .filter((cle): cle is CleFiltreOrganigramme =>
      (CLES_FILTRES_ORGANIGRAMME as readonly string[]).includes(cle),
    );
}

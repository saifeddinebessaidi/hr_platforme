/**
 * Référentiel de compétences — socle partagé (`HRP-105`, `EXI-POS-03`).
 *
 * **Pourquoi un référentiel et pas un champ de texte libre.** `EXI-POS-04`
 * demande une correspondance interne explicable ; sans vocabulaire commun,
 * « JavaScript », « JS » et « Javascript » sont trois compétences distinctes
 * et la correspondance ne trouve rien. Le référentiel n'est donc pas un
 * confort de saisie, c'est **la condition pour que `HRP-110` existe**.
 */

/**
 * Les catégories, **déclarées** et non libres.
 *
 * Une liste (`HRP-080`, `HRP-088`, même arbitrage) : une catégorie libre
 * aurait reproduit au niveau du rangement le problème que le référentiel
 * existe pour résoudre — « Technique », « technique » et « Tech » côte à
 * côte. Quatre familles suffisent à la documentation produit, et en ajouter
 * une demande une décision.
 */
export const CATEGORIES_COMPETENCE = ['TECHNIQUE', 'METIER', 'TRANSVERSE', 'LANGUE'] as const;
export type CategorieCompetence = (typeof CATEGORIES_COMPETENCE)[number];

/**
 * Qui renseigne une compétence.
 *
 * **La source est une donnée, pas une trace d'audit.** Le ticket le dit :
 * « une auto-déclaration et une validation par le manager n'ont pas le même
 * poids dans une décision de mobilité ». Elle voyage donc avec le niveau —
 * ce qui nuance un chiffre voyage avec lui (`HRP-071`, `HRP-084`,
 * `HRP-094`) — au lieu d'être à retrouver dans le journal.
 */
export const SOURCES_COMPETENCE = ['EMPLOYE', 'MANAGER', 'RH'] as const;
export type SourceCompetence = (typeof SOURCES_COMPETENCE)[number];

/**
 * Le poids d'une source, pour départager deux déclarations de la même
 * compétence (fusion, `CA-6`).
 *
 * Un **ordre déclaré** et non une comparaison de chaînes : « RH » et
 * « MANAGER » ne se classent pas par l'alphabet, et le lecteur ne doit pas
 * avoir à le deviner. Le manager l'emporte sur les RH **sur le niveau
 * technique** parce que c'est lui qui a observé le travail ; les RH entrent
 * ce qu'on leur communique.
 */
export const POIDS_SOURCE: Record<SourceCompetence, number> = {
  EMPLOYE: 0,
  RH: 1,
  MANAGER: 2,
};

/**
 * L'échelle de niveau, **par défaut 1 à 4**.
 *
 * Portée par l'entreprise (`CA-2` : « sur l'échelle configurée ») et non par
 * une table de paliers à part : une table aurait créé l'endroit où modifier
 * l'échelle sous des niveaux déjà saisis (`HRP-075`, même arbitrage sur
 * l'échelle d'évaluation).
 */
export const NIVEAU_COMPETENCE_MIN = 1;
export const NIVEAU_COMPETENCE_MAX_DEFAUT = 4;

/** Les paliers par défaut, nommés : partir d'une page vide (`HRP-077`). */
export const PALIERS_COMPETENCE_DEFAUT = ['Notion', 'Pratique', 'Maîtrise', 'Expertise'] as const;

/**
 * Exigence d'une compétence sur un poste (`CA-4`).
 *
 * **Livré ici, écrit par `HRP-106`** : la demande de poste n'existe pas
 * encore, et `HRP-106` revendique déjà l'association (« Exigences : via
 * `CompetencePoste` de `HRP-105` »). Poser l'énumération maintenant évite
 * qu'elle naisse deux fois, comme `HRP-036` avait posé la colonne `userId`
 * que `HRP-038` est venu remplir.
 */
export const EXIGENCES_COMPETENCE = ['REQUISE', 'SOUHAITEE'] as const;
export type ExigenceCompetence = (typeof EXIGENCES_COMPETENCE)[number];

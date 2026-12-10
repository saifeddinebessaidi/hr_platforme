/**
 * Navigation dérivée des permissions (HRP-031).
 *
 * **Une permission, pas un rôle.** La correspondance est posée entrée par
 * entrée, et c'est ce qui permet à un rôle personnalisé (`HRP-098`) d'obtenir
 * le bon menu sans que personne y touche : il détient des permissions, le
 * filtre les lit, et l'entrée paraît. Une table « rôle → entrées » aurait
 * demandé une ligne de plus à chaque rôle créé par un client — c'est-à-dire
 * un oubli garanti.
 *
 * **Masquer n'est jamais protéger.** Ce fichier décide de ce qui s'affiche,
 * jamais de ce qui est permis : le serveur refuse de toute façon (`HRP-017`,
 * `CA-4`). Quelqu'un qui tape l'URL d'une entrée masquée reçoit un 403, et
 * c'est la seule chose qui compte.
 *
 * Partagé entre le web — qui construit le menu — et l'API, dont la suite
 * d'intégration s'en sert pour vérifier que chaque entrée est bien adossée à
 * une permission du catalogue.
 */

import { PERMISSIONS, isPermission, type Permission } from '../auth/permissions';

export interface EntreeNavigation {
  /** Clé stable. Sert d'identifiant d'icône côté web, et de clé React. */
  id: string;
  href: string;
  /** Clé de traduction, sous `navigation.`. */
  labelKey: string;
  /**
   * Permission qui ouvre l'entrée. `null` = visible de tous.
   *
   * `null` est réservé à ce qui n'a pas de ressource derrière : le tableau de
   * bord, dont le contenu est lui-même filtré carte par carte, et les
   * notifications, qui ne sont jamais que les siennes (`HRP-030`).
   */
  permissionRequise: Permission | null;
}

const P = PERMISSIONS;

/**
 * Navigation de l'application RH, dans l'ordre d'affichage.
 *
 * La console opérateur n'y figure pas, et n'y figurera pas : elle a son propre
 * gabarit, hors de l'application cliente (`HRP-019`).
 */
export const NAVIGATION: readonly EntreeNavigation[] = [
  {
    id: 'tableauDeBord',
    href: '/tableau-de-bord',
    labelKey: 'tableauDeBord',
    permissionRequise: null,
  },
  {
    id: 'monEspace',
    href: '/moi',
    labelKey: 'monEspace',
    permissionRequise: P.MOI_DOSSIER_CONSULTER,
  },
  {
    id: 'notifications',
    href: '/notifications',
    labelKey: 'notifications',
    permissionRequise: null,
  },
  {
    id: 'employes',
    href: '/employes',
    labelKey: 'employes',
    permissionRequise: P.EMPLOYES_FICHE_CONSULTER,
  },
  {
    // « À traiter aujourd'hui » : en tête du pilotage, parce que c'est ce
    // qu'un responsable RH ouvre en arrivant. Adossée à sa propre permission
    // — chaque section y reste gardée par celle de sa donnée.
    id: 'pilotageActions',
    href: '/pilotage',
    labelKey: 'pilotageActions',
    permissionRequise: P.EMPLOYES_ACTIONS_CONSULTER,
  },
  {
    // Changements structurants à quatre yeux : l'entrée désigne ceux qui
    // **approuvent**, pas ceux qui demandent — le demandeur suit sa demande
    // sur la fiche, où elle s'affiche en attente.
    id: 'employesChangements',
    href: '/employes/changements',
    labelKey: 'employesChangements',
    permissionRequise: P.EMPLOYES_CHANGEMENT_APPROUVER,
  },
  {
    id: 'conges',
    href: '/conges',
    labelKey: 'conges',
    permissionRequise: P.CONGES_DEMANDE_CONSULTER,
  },
  {
    id: 'congesEquipe',
    href: '/conges/equipe',
    labelKey: 'congesEquipe',
    /*
     * `conges.demande.valider` et non `conges.calendrier.consulter`
     * (`HRP-065`).
     *
     * L'écran `LEA-DSH-001` est celui du manager et des RH : il porte le
     * **type** de chaque absence, que `EXI-CON-05` leur réserve. Comme
     * l'endpoint du calendrier déclare la même permission, l'entrée masquée
     * répond bien **403** à qui en tape l'URL — « masquer n'est jamais
     * protéger » (`HRP-031`) tient, ce qui n'aurait pas été le cas en
     * l'adossant à une permission que tout le monde détient.
     */
    permissionRequise: P.CONGES_DEMANDE_VALIDER,
  },
  {
    id: 'performance',
    href: '/moi/evaluations',
    labelKey: 'performance',
    // `HRP-090` — l'entrée **mène désormais à l'écran de l'évalué**
    // (`PERF-ME-001`) et non plus à l'historique RH (`PERF-HIS-001`,
    // `HRP-094`). Sa permission n'a pas changé : elle est détenue par tout
    // le monde par le rôle Employé implicite, et elle désignait donc déjà
    // cette population. Elle menait pourtant un salarié vers un écran
    // écrit pour les RH et les managers — « masquer n'est jamais
    // protéger » (`HRP-031`) vaut aussi dans ce sens : une entrée visible
    // doit mener là où son porteur a quelque chose à lire. `HRP-094`
    // posera la sienne, avec la permission de sa propre population.
    permissionRequise: P.PERFORMANCE_EVALUATION_CONSULTER,
  },
  {
    id: 'mesPrimes',
    href: '/moi/primes',
    labelKey: 'mesPrimes',
    // `HRP-125`, `CA-4` — détenue par tout le monde, et c'est la **politique
    // de l'entreprise** qui décide de ce que l'écran montre. Gap assumé : une
    // entreprise qui ne publie pas les primes montre l'entrée, et l'écran dit
    // pourquoi il est vide — le menu se dérive des permissions (`HRP-031`) et
    // n'a pas à lire un réglage d'entreprise.
    permissionRequise: P.MOI_PRIMES_CONSULTER,
  },
  {
    id: 'mesObjectifs',
    href: '/moi/objectifs',
    labelKey: 'mesObjectifs',
    // `HRP-126`, `CA-7` — détenue par tout le monde en portée `propre` : chacun
    // a des objectifs à lire, et la page ne parle que des siens (`HRP-068`).
    permissionRequise: P.PERFORMANCE_OBJECTIF_CONSULTER,
  },
  {
    id: 'performanceEquipe',
    href: '/performance/mon-equipe',
    labelKey: 'performanceEquipe',
    // `performance.evaluation.saisir` et non `consulter`, que tout le monde
    // détient par le rôle Employé implicite : l'entrée doit désigner les
    // **évaluateurs**, et « masquer n'est jamais protéger » (`HRP-031`) exige
    // que l'URL réponde 403 à qui ne la voit pas (`HRP-065`, même arbitrage).
    permissionRequise: P.PERFORMANCE_EVALUATION_SAISIR,
  },
  {
    id: 'performanceCampagnes',
    href: '/performance/campagnes',
    labelKey: 'performanceCampagnes',
    // Comme les grilles : l'entrée s'adosse à la **lecture**, et l'écran
    // s'ouvre en lecture seule à qui ne peut pas configurer (`HRP-079`).
    // Un manager relit le périmètre de la campagne qui lui donne du travail.
    permissionRequise: P.PERFORMANCE_CAMPAGNE_CONSULTER,
  },
  {
    id: 'performanceValidations',
    href: '/performance/validations',
    labelKey: 'performanceValidations',
    // `HRP-135` — la population des N+2 et des RH qui valident ; l'entrée
    // reste visible quand le circuit est désactivé, la page le disant
    // plutôt que de disparaître (`HRP-069`).
    permissionRequise: P.PERFORMANCE_EVALUATION_VALIDER,
  },
  {
    id: 'performanceCalibration',
    href: '/performance/calibration',
    labelKey: 'performanceCalibration',
    // **Deux entrées pour deux populations** (`HRP-124`, même partage) : les
    // RH animent toutes les sessions, un manager ne lit que celles où il est
    // convié (`CA-9`) — une route déclare une permission (`HRP-017`).
    permissionRequise: P.PERFORMANCE_CALIBRATION_GERER,
  },
  {
    id: 'performanceMesCalibrations',
    href: '/performance/calibration/mes-sessions',
    labelKey: 'performanceMesCalibrations',
    permissionRequise: P.PERFORMANCE_CALIBRATION_PARTICIPER,
  },
  {
    id: 'postes',
    href: '/postes',
    labelKey: 'postes',
    // **Une entrée et non deux** (`HRP-108`) : `POS-LST-001` est la liste que
    // tout le monde lit, et ce qu'on y voit est décidé par la **portée** de
    // cette permission — l'entreprise pour les RH, son équipe pour un
    // manager, ses propres demandes pour un salarié (`CA-4`). Deux entrées,
    // l'une sur `creer` et l'autre sur `gerer`, auraient désigné deux
    // populations pour un seul écran, et un rôle personnalisé détenant les
    // deux (`HRP-098`) aurait vu la même ligne deux fois. Le dépôt n'a pas
    // d'entrée propre : il s'atteint par le bouton de cette liste, qui
    // s'adosse à `postes.demande.creer`.
    permissionRequise: P.POSTES_DEMANDE_CONSULTER,
  },
  {
    id: 'postesOuverts',
    href: '/moi/postes',
    labelKey: 'postesOuverts',
    // `HRP-112` — **le gap que `HRP-108` avait laissé ouvert, et qu'il
    // renvoyait ici**. L'entrée « Postes » s'adosse à
    // `postes.demande.consulter`, que le rôle Employé implicite détenait :
    // un salarié la voyait et n'y lisait, sous sa portée `propre`, que les
    // demandes dont il est manager recruteur — c'est-à-dire presque jamais
    // rien. Ce qu'il vient chercher est **ce** marché interne, et c'est
    // `postes.candidature.soumettre` qui en désigne la population : ceux qui
    // peuvent postuler (`HRP-065`, `HRP-081`, `HRP-107`, même arbitrage).
    //
    // La permission a donc été **retirée du rôle Employé implicite** du même
    // geste : deux entrées pour un salarié, dont l'une vide, n'auraient pas
    // été deux portes mais une porte et une impasse.
    permissionRequise: P.POSTES_CANDIDATURE_SOUMETTRE,
  },
  {
    id: 'primesEquipe',
    href: '/primes/planification',
    labelKey: 'primesEquipe',
    // `creer` et non `consulter` : l'entrée désigne ceux qui **recommandent**
    // — les managers (`HRP-121`) —, et `consulter` aurait conduit les RH, la
    // Finance et l'auditeur vers un écran de saisie dont la portée d'équipe
    // ne leur montre rien (`HRP-065`, `HRP-081`, `HRP-107`, même arbitrage).
    permissionRequise: P.PRIMES_RECOMMANDATION_CREER,
  },
  // `HRP-124` — **deux entrées et non une**, à l'inverse de `HRP-108` : ici
  // les deux permissions désignent **deux populations** (les RH qui valident,
  // la Finance qui approuve) et deux files distinctes. Une entrée unique
  // aurait dû choisir sa permission, et la Finance n'aurait vu que l'écran des
  // RH. Un rôle personnalisé qui détient les deux (`HRP-098`) voit deux
  // lignes parce qu'il tient deux portes.
  {
    id: 'primesValidation',
    href: '/primes/circuit/validation',
    labelKey: 'primesValidation',
    permissionRequise: P.PRIMES_PRIME_VALIDER,
  },
  {
    id: 'primesApprobation',
    href: '/primes/circuit/approbation',
    labelKey: 'primesApprobation',
    permissionRequise: P.PRIMES_PRIME_APPROUVER,
  },
  {
    id: 'rapports',
    href: '/rapports',
    labelKey: 'rapports',
    permissionRequise: P.RAPPORTS_RH_CONSULTER,
  },
  {
    id: 'parametres',
    href: '/parametres',
    labelKey: 'parametres',
    // `consulter` et non `configurer` : l'écran `CFG-SET-001` s'ouvre en
    // lecture seule à qui n'a pas le droit de le modifier (`HRP-034`, CA-4).
    // Une entrée réservée à qui peut écrire laisserait un Responsable RH sans
    // chemin vers une information dont il se sert tous les jours.
    permissionRequise: P.ORGANISATION_STRUCTURE_CONSULTER,
  },
  {
    id: 'parametresConges',
    href: '/parametres/conges',
    labelKey: 'parametresConges',
    // Comme la structure : l'entrée s'adosse à la **lecture**, et l'écran
    // s'ouvre en lecture seule à qui ne peut pas configurer (`HRP-057`, CA-5).
    // Une entrée réservée à qui peut écrire laisserait sans chemin ceux qui
    // ont besoin de lire la politique tous les jours.
    permissionRequise: P.CONGES_POLITIQUE_CONSULTER,
  },
  {
    id: 'parametresEvaluations',
    href: '/parametres/evaluations',
    labelKey: 'parametresEvaluations',
    // Comme la structure et les congés : l'entrée s'adosse à la **lecture**,
    // et l'écran s'ouvre en lecture seule à qui ne peut pas configurer
    // (`HRP-077`, CA-6). Un manager relit la grille sur laquelle il évalue.
    permissionRequise: P.PERFORMANCE_MODELE_CONSULTER,
  },
  {
    id: 'parametresFichesPoste',
    href: '/parametres/fiches-poste',
    labelKey: 'parametresFichesPoste',
    // `consulter` et non `configurer`, comme la structure, les congés et les
    // grilles d'évaluation : l'écran s'ouvre en lecture seule à qui ne peut
    // pas le redessiner (`HRP-109`, `CA-7`). Un manager y relit la fiche dont
    // il va partir pour rédiger sa demande (`HRP-107`).
    permissionRequise: P.POSTES_MODELE_CONSULTER,
  },
  {
    id: 'parametresMobilite',
    href: '/parametres/mobilite-interne',
    labelKey: 'parametresMobilite',
    // `consulter` et non `configurer`, comme les autres écrans de
    // paramétrage : la lecture seule s'ouvre à qui ne peut pas redessiner la
    // politique (`HRP-113`, `CA-6`).
    permissionRequise: P.POSTES_POLITIQUE_CONSULTER,
  },
  {
    id: 'parametresPrimes',
    href: '/parametres/primes',
    labelKey: 'parametresPrimes',
    // `consulter` et non `configurer`, comme les autres écrans de
    // paramétrage : l'écran s'ouvre en lecture seule à qui ne peut pas le
    // redessiner (`HRP-118`, `CA-3`, `CA-5`). C'est l'auditeur qui en est le
    // cas d'usage — « quel barème s'appliquait en mars ? » (`HRP-117`).
    permissionRequise: P.PRIMES_POLITIQUE_CONSULTER,
  },
  {
    id: 'parametresUtilisateurs',
    href: '/parametres/utilisateurs',
    labelKey: 'parametresUtilisateurs',
    permissionRequise: P.ADMINISTRATION_UTILISATEUR_CONSULTER,
  },
  {
    id: 'parametresWorkflows',
    href: '/parametres/workflows',
    labelKey: 'parametresWorkflows',
    // `consulter` et non `configurer`, comme la structure et la politique de
    // congés : l'écran s'ouvre en lecture seule à qui ne peut pas le
    // redessiner (`HRP-067`). Une entrée réservée à qui écrit laisserait un
    // responsable RH sans chemin vers une information qu'il relit souvent.
    permissionRequise: P.ADMINISTRATION_WORKFLOW_CONSULTER,
  },
  {
    id: 'parametresRoles',
    href: '/parametres/roles',
    labelKey: 'parametresRoles',
    permissionRequise: P.ADMINISTRATION_ROLE_CONSULTER,
  },
  {
    id: 'parametresConfidentialite',
    href: '/parametres/confidentialite',
    labelKey: 'parametresConfidentialite',
    // `consulter` et non `configurer`, comme les rôles et les circuits : un
    // auditeur relit les durées et le registre sans y toucher (`HRP-099`).
    permissionRequise: P.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
  },
  {
    id: 'parametresSso',
    href: '/parametres/authentification',
    labelKey: 'parametresSso',
    // `consulter` : un administrateur relit la configuration de son
    // fournisseur sans pouvoir la changer (`HRP-133`, `HRP-099`).
    permissionRequise: P.ADMINISTRATION_SSO_CONSULTER,
  },
  {
    id: 'parametresIntegrations',
    href: '/parametres/integrations',
    labelKey: 'parametresIntegrations',
    // `HRP-134` — les jetons de service : une seule permission, émettre et
    // révoquer étant le même réglage de sécurité.
    permissionRequise: P.ADMINISTRATION_INTEGRATION_GERER,
  },
  {
    id: 'exportPaie',
    href: '/paie',
    labelKey: 'exportPaie',
    // `HRP-134` — l'export de paie : une autre population que les jetons,
    // donc une autre entrée (`HRP-124`, même partage).
    permissionRequise: P.ADMINISTRATION_PAIE_EXPORTER,
  },
  {
    id: 'journalAudit',
    href: '/parametres/journal-audit',
    labelKey: 'journalAudit',
    permissionRequise: P.SECURITE_JOURNAL_CONSULTER,
  },
];

/**
 * Entrées visibles pour un jeu de permissions (`CA-1`, `CA-2`, `CA-3`).
 *
 * Le cumul de rôles se résout de lui-même : les permissions sont déjà
 * l'**union** calculée par `computeEffectiveRights` (`HRP-016`), et la
 * navigation est une liste plate parcourue une fois. Un utilisateur Manager et
 * Responsable RH obtient donc l'union des deux menus, sans doublon possible —
 * il n'existe qu'une entrée par identifiant (`CA-3`).
 */
export function navigationPour(permissions: Iterable<string>): readonly EntreeNavigation[] {
  const detenues = new Set<string>(permissions);

  return NAVIGATION.filter(
    (entree) => entree.permissionRequise === null || detenues.has(entree.permissionRequise),
  );
}

/**
 * Permission qui ouvre un chemin, si une entrée le porte.
 *
 * Sert à la suite d'intégration : elle énumère la navigation et vérifie que
 * l'appel direct d'une entrée masquée est bien refusé par le serveur (`CA-4`).
 */
export function permissionDuChemin(href: string): Permission | null | undefined {
  return NAVIGATION.find((entree) => entree.href === href)?.permissionRequise;
}

/** Les permissions déclarées par la navigation appartiennent-elles au catalogue ? */
export function navigationCoherente(): boolean {
  return NAVIGATION.every(
    (entree) => entree.permissionRequise === null || isPermission(entree.permissionRequise),
  );
}

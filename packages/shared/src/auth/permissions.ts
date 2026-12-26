/**
 * Catalogue d'autorisation : permissions, portées et rôles (HRP-016).
 *
 * **Source unique**, partagée par l'API et par le web. La table `permission`
 * de la base n'est qu'un miroir de ce fichier, réappliqué à chaque amorçage ;
 * personne n'ajoute une permission directement en base.
 *
 * Principe : **refus par défaut**. Un endpoint sans décorateur de permission
 * est inaccessible (`HRP-017`). Déclarer une permission ici ne l'accorde à
 * personne : seule une attribution `utilisateur × rôle × portée` l'accorde.
 */

// ---------------------------------------------------------------------------
// Portées — perimetre-donnees
// ---------------------------------------------------------------------------

/**
 * Portée d'une attribution : sur **quelles lignes** la permission s'exerce.
 *
 * Les valeurs sont celles de la documentation produit, en majuscules parce
 * qu'elles sont aussi les valeurs de l'énumération PostgreSQL : aucune
 * traduction entre la base et le code.
 */
export const SCOPES = {
  /** Le dossier de l'utilisateur connecté, déduit de sa session. */
  PROPRE: 'PROPRE',
  /** Les collaborateurs dont l'utilisateur est le manager direct. */
  EQUIPE_DIRECTE: 'EQUIPE_DIRECTE',
  /** Toute la sous-hiérarchie, par parcours récursif de `manager_id`. */
  SOUS_ARBRE: 'SOUS_ARBRE',
  /** Un département désigné par `scopeRef` (HRP-033). */
  DEPARTEMENT: 'DEPARTEMENT',
  /** Un site désigné par `scopeRef` (HRP-033). */
  SITE: 'SITE',
  /** Toute l'entreprise : le filtre de tenant suffit. */
  ENTREPRISE: 'ENTREPRISE',
  /** Hors entreprise : exploitation du SaaS (HRP-022). */
  PLATEFORME: 'PLATEFORME',
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];

/**
 * Portées de la plus étroite à la plus large.
 *
 * C'est cet ordre qui tranche le cumul d'attributions (`CA-1`) : à permission
 * égale, la portée la plus large l'emporte. Il n'est donc pas décoratif — le
 * modifier change les droits effectifs de tout le monde.
 */
export const SCOPE_ORDER: readonly Scope[] = [
  SCOPES.PROPRE,
  SCOPES.EQUIPE_DIRECTE,
  SCOPES.SOUS_ARBRE,
  SCOPES.DEPARTEMENT,
  SCOPES.SITE,
  SCOPES.ENTREPRISE,
  SCOPES.PLATEFORME,
];

/**
 * Portées qui désignent une entité précise et exigent donc une référence.
 *
 * « Département » sans dire lequel n'est pas une portée : ce serait, à
 * l'exécution, soit un filtre vide, soit toute l'entreprise.
 */
export const SCOPES_REQUIRING_REFERENCE: readonly Scope[] = [SCOPES.DEPARTEMENT, SCOPES.SITE];

export function scopeRank(scope: Scope): number {
  return SCOPE_ORDER.indexOf(scope);
}

export function scopeRequiresReference(scope: Scope): boolean {
  return SCOPES_REQUIRING_REFERENCE.includes(scope);
}

/** La plus large de deux portées. */
export function widestScope(a: Scope, b: Scope): Scope {
  return scopeRank(a) >= scopeRank(b) ? a : b;
}

// ---------------------------------------------------------------------------
// Permissions — matrice-permissions
// ---------------------------------------------------------------------------

/**
 * Domaines fonctionnels. Premier segment de toute permission, et groupement
 * des lignes de la matrice éditable (`HRP-098`, CA-1).
 */
export const DOMAINS = {
  MOI: 'moi',
  ORGANISATION: 'organisation',
  EMPLOYES: 'employes',
  CONGES: 'conges',
  PERFORMANCE: 'performance',
  POSTES: 'postes',
  PRIMES: 'primes',
  RAPPORTS: 'rapports',
  ADMINISTRATION: 'administration',
  SECURITE: 'securite',
  /**
   * Exploitation du SaaS, hors entreprise cliente (HRP-019, HRP-022).
   *
   * Le seul domaine dont les permissions s'exercent en portée `PLATEFORME`,
   * et le seul qui ne porte sur **aucune** donnée RH : des entreprises, leur
   * état d'exploitation, leurs compteurs. Un opérateur qui lirait un dossier
   * employé ne serait pas un opérateur.
   */
  PLATEFORME: 'plateforme',
} as const;

export type Domain = (typeof DOMAINS)[keyof typeof DOMAINS];

/**
 * Catalogue des permissions, au format `<domaine>.<ressource>.<action>`
 * (`CA-2`). Jamais « accès aux congés » : une action nommée sur une ressource
 * nommée, dont la portée est portée par l'attribution.
 */
export const PERMISSIONS = {
  // Mon espace — toujours exercé en portée `PROPRE` (HRP-068).
  MOI_DOSSIER_CONSULTER: 'moi.dossier.consulter',
  MOI_EQUIPE_CONSULTER: 'moi.equipe.consulter',
  /**
   * Lire **ses propres** documents (`HRP-045`, CA-1).
   *
   * Accordée à tous par le rôle Employé implicite : récupérer son contrat ou
   * une attestation sans passer par les RH est le récit même du ticket. Elle
   * n'ouvre que ce que le déposant a marqué visible par l'employé.
   */
  MOI_DOCUMENT_CONSULTER: 'moi.document.consulter',
  /**
   * Ses propres notifications (`HRP-030`). Portée `PROPRE` par construction :
   * le destinataire est déduit de la session, jamais d'un paramètre.
   */
  MOI_NOTIFICATIONS_CONSULTER: 'moi.notifications.consulter',
  /**
   * Mes tâches de checklist (`HRP-055`).
   *
   * Sous `moi.` et non `employes.` : la route ne prend aucun identifiant
   * d'employé (`HRP-068`), et une tâche peut être confiée à quelqu'un qui
   * n'a aucun droit sur le dossier concerné — « préparer le poste de
   * travail » n'ouvre pas le dossier du personnel.
   */
  MOI_TACHES_CONSULTER: 'moi.taches.consulter',
  /**
   * Mes primes (`HRP-125`, `CA-4`).
   *
   * Accordée à tous par le rôle Employé implicite, **et ce n'est pas elle
   * qui décide de ce qu'on voit** : la politique de visibilité de
   * l'entreprise le fait, fermée par défaut. Sous `moi.` et non `primes.` :
   * aucune permission `primes.*` n'est détenue en portée `propre`
   * (`HRP-120`), et c'est ce qui fait que nul ne voit sa prime **passer**
   * dans le circuit — cette lecture-ci ne rend que ce qui est décidé.
   */
  MOI_PRIMES_CONSULTER: 'moi.primes.consulter',

  // Organisation et organigramme (HRP-033, HRP-046).
  ORGANISATION_ORGANIGRAMME_CONSULTER: 'organisation.organigramme.consulter',
  ORGANISATION_ORGANIGRAMME_EXPORTER: 'organisation.organigramme.exporter',
  /**
   * Lire sites, départements et grades (`HRP-034`).
   *
   * Distincte de `configurer`, et c'est tout l'objet de `CA-4` : un
   * Responsable RH a besoin de la structure — elle nomme les colonnes de
   * l'annuaire, les filtres de l'organigramme et les listes de rattachement
   * d'un dossier — sans avoir à la redessiner. Deux permissions, deux
   * pouvoirs : l'écran s'ouvre en lecture seule à qui n'a que la première.
   */
  ORGANISATION_STRUCTURE_CONSULTER: 'organisation.structure.consulter',
  ORGANISATION_STRUCTURE_CONFIGURER: 'organisation.structure.configurer',

  // Dossiers employés (EP-02).
  /**
   * Consulter l'**annuaire** (`HRP-041`).
   *
   * Distincte de `employes.fiche.consulter`, et accordée à **tout le monde**
   * par le rôle Employé implicite : chercher le poste et l'adresse
   * professionnelle d'un collègue n'est pas lire son dossier. Les deux
   * lectures n'ont ni la même projection, ni le même périmètre — l'annuaire
   * couvre l'entreprise, la fiche s'arrête à la portée accordée.
   */
  EMPLOYES_ANNUAIRE_CONSULTER: 'employes.annuaire.consulter',
  /**
   * **Exporter** l'annuaire (`HRP-042`).
   *
   * Séparée de la consultation, et c'est l'objet du ticket : lire une fiche à
   * l'écran et emporter mille lignes dans un fichier ne sont pas le même
   * geste. Le second sort les données personnelles de la plateforme, où plus
   * aucune permission ne les protège.
   *
   * Inscrite aux permissions sensibles : son refus part au journal d'audit
   * (`TST-027`), et son attribution se confirme.
   */
  EMPLOYES_ANNUAIRE_EXPORTER: 'employes.annuaire.exporter',
  EMPLOYES_FICHE_CONSULTER: 'employes.fiche.consulter',
  EMPLOYES_FICHE_CREER: 'employes.fiche.creer',
  EMPLOYES_FICHE_MODIFIER: 'employes.fiche.modifier',
  EMPLOYES_FICHE_ARCHIVER: 'employes.fiche.archiver',
  /**
   * Approuver ou rejeter un **changement structurant** demandé par un autre
   * (poste, département, site, grade, manager) — le principe des quatre yeux.
   *
   * Distincte de `employes.fiche.modifier`, et c'est tout l'objet : demander
   * et appliquer sont deux gestes, et nul ne tranche sa propre demande
   * (service en 403, `CHECK` en base). Accordée à l'administrateur et au
   * responsable RH ; un manager demande, il n'approuve pas.
   */
  EMPLOYES_CHANGEMENT_APPROUVER: 'employes.changement.approuver',
  /**
   * Lire l'**historique professionnel** d'un dossier (`HRP-043`).
   *
   * Séparée de la fiche : le parcours d'une personne — ses postes, ses
   * mobilités, ses managers successifs — se lit pour instruire une promotion,
   * pas pour la joindre. Les entrées de salaire y sont filtrées à part, par
   * `employes.salaire.consulter` (`CA-4`).
   */
  EMPLOYES_HISTORIQUE_CONSULTER: 'employes.historique.consulter',
  EMPLOYES_SALAIRE_CONSULTER: 'employes.salaire.consulter',
  EMPLOYES_SALAIRE_MODIFIER: 'employes.salaire.modifier',
  /**
   * Lire un champ personnalisé marqué **sensible** (`HRP-035`, CA-5).
   *
   * Une entreprise déclare ses propres champs, et certains porteront ce que
   * la documentation classe confidentiel — numéro de sécurité sociale,
   * restriction médicale, coordonnées bancaires. L'éditeur ne peut pas les
   * nommer d'avance ; il peut en revanche exiger un droit pour les lire.
   *
   * Un champ marqué sensible dont personne ne détient ce droit est **absent**
   * de la réponse, pas masqué : un libellé rendu avec `•••` dirait déjà qu'il
   * existe et qu'il est rempli.
   */
  EMPLOYES_CHAMP_SENSIBLE_CONSULTER: 'employes.champ_sensible.consulter',
  /**
   * Lire les **coordonnées personnelles** d'un dossier (`HRP-040`, CA-3).
   *
   * Séparée de `employes.fiche.consulter` parce que les deux lectures n'ont
   * pas le même objet. Savoir qui occupe quel poste, dans quel département et
   * sous quel manager est une information d'organisation : un manager en a
   * besoin tous les jours. L'adresse du domicile, le téléphone personnel et
   * le contact d'urgence sont des données privées que l'employé confie à son
   * employeur — pas à sa ligne hiérarchique.
   *
   * Sans ce droit, les champs sont **absents** de la réponse et non vides :
   * un formulaire qui les rendrait vides les effacerait au premier
   * enregistrement, par quelqu'un qui ne les a jamais vus.
   */
  EMPLOYES_COORDONNEES_CONSULTER: 'employes.coordonnees.consulter',
  /**
   * Lire **tous** les documents d'un dossier (`HRP-045`).
   *
   * Le droit des RH : catégories et sensibilités comprises, y compris
   * `CONFIDENTIEL_RH`. Les deux autres niveaux de lecture sont
   * `employes.document.equipe_consulter` et `moi.document.consulter`.
   */
  EMPLOYES_DOCUMENT_CONSULTER: 'employes.document.consulter',
  /**
   * Lire les documents **partagés** des collaborateurs directs (`CA-2`).
   *
   * Ce qu'elle n'ouvre jamais : un document marqué `CONFIDENTIEL_RH`. La
   * permission donne accès à une population, la sensibilité ferme un
   * document — et la seconde l'emporte.
   */
  EMPLOYES_DOCUMENT_EQUIPE_CONSULTER: 'employes.document.equipe_consulter',
  EMPLOYES_DOCUMENT_DEPOSER: 'employes.document.deposer',
  EMPLOYES_DOCUMENT_SUPPRIMER: 'employes.document.supprimer',

  /**
   * Lire les checklists d'intégration et de départ (`HRP-055`).
   *
   * Elle ouvre l'écran et **montre toutes les tâches**, y compris celles des
   * autres : une checklist dont on ne verrait que sa part ne dirait pas où en
   * est l'intégration, qui est la question qu'elle sert à poser.
   */
  EMPLOYES_CHECKLIST_CONSULTER: 'employes.checklist.consulter',
  /**
   * Cocher une tâche.
   *
   * Accordée largement, parce que **c'est la relation qui autorise, pas la
   * portée** (`HRP-045`) : chacun coche les siennes, et le service vérifie
   * qu'il en est le responsable. Sans cette permission, un manager ne
   * pourrait rien cocher du tout.
   */
  EMPLOYES_CHECKLIST_COCHER: 'employes.checklist.cocher',
  /**
   * Modifier les modèles, et réassigner une tâche instanciée.
   *
   * Distincte de la précédente, comme `organisation.structure.configurer`
   * l'est de `consulter` : écrire le modèle, c'est décider ce que toute
   * l'entreprise devra faire à chaque arrivée.
   */
  EMPLOYES_CHECKLIST_CONFIGURER: 'employes.checklist.configurer',
  /**
   * « À traiter aujourd'hui » — le centre d'actions des RH.
   *
   * Rangée sous `employes`, le socle, et non sous un domaine à elle : un
   * domaine est un module activable (`HRP-021`), et le pilotage quotidien ne
   * se souscrit pas. Sous `administration` elle aurait porté une portée
   * d'administration, c'est-à-dire aucune ligne (`HRP-099`). Elle n'ouvre
   * que l'écran : chaque section reste gardée par la permission de sa donnée.
   */
  EMPLOYES_ACTIONS_CONSULTER: 'employes.actions.consulter',

  /**
   * Lire les compétences d'un dossier (`HRP-105`, `EXI-POS-03`).
   *
   * Accordée **à tout le monde** : la portée fait le partage — soi-même pour
   * un salarié, son équipe pour un manager, l'entreprise pour les RH
   * (`HRP-058`, même arbitrage). Une permission réservée aurait fermé à
   * l'employé la lecture de ses propres compétences, que `CA-7` lui ouvre.
   */
  EMPLOYES_COMPETENCE_CONSULTER: 'employes.competence.consulter',
  /**
   * Renseigner la compétence d'un dossier, et **confirmer** une déclaration.
   *
   * Au manager pour son équipe et aux RH ; l'employé consulte sans écrire
   * (retour de test, décembre 2026). **La relation tranche par-dessus la
   * portée** (`HRP-045`) : elle dit à quel titre on ouvre un dossier, et un
   * manager n'écrit pas sur le sien.
   */
  EMPLOYES_COMPETENCE_RENSEIGNER: 'employes.competence.renseigner',
  /**
   * Tenir le **référentiel** : créer, modifier, archiver, fusionner.
   *
   * Distincte de la précédente comme `organisation.structure.configurer` l'est
   * de `consulter` (`HRP-034`) : associer une compétence à quelqu'un est un
   * geste courant, décider du vocabulaire de l'entreprise ne l'est pas — et
   * une fusion réécrit les associations de tout le monde.
   */
  EMPLOYES_COMPETENCE_CONFIGURER: 'employes.competence.configurer',
  /**
   * Lancer une **extraction assistée** sur le document d'un dossier et en
   * trancher les propositions (`HRP-130`).
   *
   * Distincte de `renseigner` : ce geste **lit le contenu** d'un document pour le soumettre à un
   * fournisseur, et c'est l'attribution de ce droit qui décide qui peut le
   * faire. Sensible pour la raison de `HRP-042` : son refus part au journal,
   * son attribution se confirme (`HRP-098`).
   */
  EMPLOYES_COMPETENCE_EXTRAIRE: 'employes.competence.extraire',

  /**
   * Produire l'export des données personnelles d'une personne (`HRP-099`,
   * `CA-2`).
   *
   * Sur le domaine `employes` et non sur `administration` : ce qui sort est
   * le **dossier d'une personne**, et la portée doit donc découper comme elle
   * découpe les dossiers (`HRP-036`) — un responsable de site répond aux
   * demandes de son site, pas à celles de l'entreprise. Rangée sous
   * `administration`, elle aurait porté une portée d'administration, c'est-à-dire
   * aucune.
   *
   * Distincte de `employes.annuaire.exporter` (`HRP-042`), qui sort des
   * centaines de lignes **minimales** : celle-ci sort tout d'**une** personne,
   * coordonnées personnelles comprises. Les confondre aurait donné l'une en
   * accordant l'autre.
   */
  EMPLOYES_DONNEES_EXPORTER: 'employes.donnees.exporter',
  /**
   * Anonymiser un dossier parti (`HRP-099`, `CA-4`).
   *
   * **Un droit à part, et le plus rare du catalogue** : c'est le seul geste
   * du produit qui détruit de la donnée sans retour possible. Le ranger avec
   * la modification de fiche l'aurait accordé à tout gestionnaire RH, alors
   * que `CA-4` en fait une décision annoncée comme irréversible.
   */
  EMPLOYES_DONNEES_ANONYMISER: 'employes.donnees.anonymiser',

  // Congés (EP-03).
  CONGES_POLITIQUE_CONSULTER: 'conges.politique.consulter',
  CONGES_POLITIQUE_CONFIGURER: 'conges.politique.configurer',
  CONGES_DEMANDE_CONSULTER: 'conges.demande.consulter',
  CONGES_DEMANDE_SOUMETTRE: 'conges.demande.soumettre',
  CONGES_DEMANDE_ANNULER: 'conges.demande.annuler',
  CONGES_DEMANDE_VALIDER: 'conges.demande.valider',
  /**
   * `HRP-127` — désigner un remplaçant pour **ses propres** validations. La
   * délégation n'est pas un droit de plus : elle étend le **périmètre** d'un
   * droit que le délégataire détient déjà (`conges.demande.valider`).
   */
  CONGES_DELEGATION_GERER: 'conges.delegation.gerer',
  /** `HRP-127` — tenir les délégations de toute l'entreprise (RH). */
  CONGES_DELEGATION_ADMINISTRER: 'conges.delegation.administrer',
  CONGES_SOLDE_CONSULTER: 'conges.solde.consulter',
  CONGES_SOLDE_AJUSTER: 'conges.solde.ajuster',
  CONGES_CALENDRIER_CONSULTER: 'conges.calendrier.consulter',
  /**
   * Le calendrier des absences d'un périmètre, **en lecture seule et sans
   * la demande** : qui est absent, quand — ni type, ni statut, ni accès à la
   * pièce. C'est la porte de l'administration, qui ne valide rien
   * (`conges.demande.valider` reste aux managers et aux RH) mais doit savoir
   * qui est là. Le type de congé reste réservé à qui valide (`EXI-CON-05`,
   * `RG-CON-05`).
   */
  CONGES_CALENDRIER_SUPERVISER: 'conges.calendrier.superviser',

  // Performance (EP-05). Seul le manager direct saisit une évaluation.
  /**
   * Grilles d'évaluation (`HRP-077`).
   *
   * **Deux permissions et non une**, comme la structure (`HRP-034`) :
   * `consulter` ouvre l'écran, `configurer` autorise à écrire. C'est ce qui
   * rend la lecture seule possible sans la bricoler à l'affichage — un
   * manager doit pouvoir relire la grille sur laquelle il évalue, sans
   * pouvoir la réécrire.
   *
   * Nommées `consulter` / `configurer` et non `lire` / `configurer` comme
   * le ticket les écrit : tout le catalogue dit `consulter`, et un verbe
   * isolé se cherche.
   */
  PERFORMANCE_MODELE_CONSULTER: 'performance.modele.consulter',
  PERFORMANCE_MODELE_CONFIGURER: 'performance.modele.configurer',
  PERFORMANCE_CAMPAGNE_CONSULTER: 'performance.campagne.consulter',
  PERFORMANCE_CAMPAGNE_CONFIGURER: 'performance.campagne.configurer',
  PERFORMANCE_EVALUATION_SAISIR: 'performance.evaluation.saisir',
  PERFORMANCE_EVALUATION_CONSULTER: 'performance.evaluation.consulter',
  /**
   * Finaliser une évaluation (`HRP-086`, `RG-EVA-06`, `EXI-PER-06`).
   *
   * **Distincte de `saisir`, et c'est tout l'objet du ticket** : la
   * soumission est l'acte du manager, la finalisation celui des RH — elle
   * fait d'un document de travail un acte de gestion, sur lequel se fondent
   * une recommandation de prime (`HRP-120`) et les rapports. Les confondre
   * aurait laissé l'évaluateur arrêter lui-même la pièce qui le juge.
   *
   * Distincte de `rouvrir` aussi : finaliser est le geste ordinaire d'une
   * clôture, rouvrir celui qui défait une décision prise (`HRP-087`).
   */
  PERFORMANCE_EVALUATION_FINALISER: 'performance.evaluation.finaliser',
  PERFORMANCE_EVALUATION_ROUVRIR: 'performance.evaluation.rouvrir',
  /**
   * Lire **n'importe quelle** évaluation de l'entreprise (`HRP-089`,
   * `PERF-REV-002`, `RG-EVA-09`).
   *
   * **Une quatrième permission, et le filet de `HRP-085` a obligé à la
   * déclarer nommément** — c'était son but. Distincte de `consulter`, que
   * tout le monde détient par le rôle Employé implicite et qui ouvre la vue
   * de l'évalué sur sa propre évaluation (`RG-EVA-08`) ; distincte de
   * `saisir`, qui désigne la population des évaluateurs (`HRP-081`). Ici
   * c'est **une autre population** : celle qui contrôle, et qui n'a de
   * relation avec aucune évaluation.
   *
   * Nommée `superviser` et non `lire.tous` comme l'écrit le ticket : tout le
   * catalogue tient en trois segments et dit `consulter`, et `consulter.tous`
   * aurait annoncé « la même chose, en plus large » alors que c'est un autre
   * geste — relire le travail d'un manager avant d'en faire un acte de
   * gestion.
   *
   * Distincte de `finaliser` et de `rouvrir` aussi : un auditeur ou un rôle
   * personnalisé (`HRP-098`) peut avoir à relire sans jamais décider.
   */
  PERFORMANCE_EVALUATION_SUPERVISER: 'performance.evaluation.superviser',
  /**
   * Valider une évaluation soumise en qualité de N+2 (`HRP-135`, `CA-1`).
   *
   * **Une autre population** que `saisir` (l'évaluateur) et que `finaliser`
   * (l'acte des RH) : le N+2 relit la copie d'un manager de son périmètre
   * avant qu'elle soit arrêtée. Le filet de `HRP-085` a obligé à la déclarer
   * nommément — c'était son but. La **relation** décide de quelle copie on
   * parle (`reviewerId` figé à la soumission) ; une copie confiée aux RH se
   * valide sous `superviser` en portée entreprise.
   */
  PERFORMANCE_EVALUATION_VALIDER: 'performance.evaluation.valider',
  /**
   * Ouvrir, composer et clore une session de calibration, et y ajuster un
   * score (`HRP-135`, `CA-3`, `CA-4`). Les RH animent ; les managers
   * participent.
   */
  PERFORMANCE_CALIBRATION_GERER: 'performance.calibration.gerer',
  /**
   * Lire une session de calibration **à laquelle on est convié** (`CA-9`) —
   * la relation dans le `where`, une session d'autrui répondant 404.
   */
  PERFORMANCE_CALIBRATION_PARTICIPER: 'performance.calibration.participer',
  /**
   * Conduire l'entretien et consigner le plan de développement
   * (`HRP-091`, `PERF-MTG-001`, `EXI-PER-07`).
   *
   * **Distincte de `saisir`**, qui désigne les évaluateurs d'une campagne
   * (`HRP-081`) : l'entretien se tient avec le manager **du jour**, parfois
   * après une mutation, et une évaluation finalisée n'est plus saisissable
   * de toute façon (`HRP-086`). Les confondre aurait rouvert la copie en
   * rouvrant la conversation.
   *
   * Nommée `entretien` et non `meeting` : le catalogue est en français
   * côté métier comme le reste des codes de permission.
   */
  PERFORMANCE_ENTRETIEN_SAISIR: 'performance.entretien.saisir',
  /**
   * Lire l'entretien et son plan (`HRP-091`, `CA-2`, `CA-5`).
   *
   * Détenue par **tout le monde** par le rôle Employé implicite, comme
   * `performance.evaluation.consulter` : c'est la **relation** qui décide
   * de quel entretien on parle (`verdictEntretien`), et un tiers reçoit
   * **404** — l'entretien d'autrui n'est pas lu (`HRP-081`, `HRP-090`).
   *
   * Nommée `consulter` et non `lire` comme l'écrit le ticket : tout le
   * catalogue dit `consulter`, et un verbe isolé se cherche.
   */
  PERFORMANCE_ENTRETIEN_CONSULTER: 'performance.entretien.consulter',
  /**
   * `HRP-126` — lire des objectifs. Détenue par tous en portée `propre` —
   * `CA-7`, on voit les siens —, par le manager sur son équipe **du jour**,
   * si bien qu'un changement de manager ouvre les objectifs au successeur
   * sans une ligne de code (`CA-9`), et par les RH sur leur périmètre.
   */
  PERFORMANCE_OBJECTIF_CONSULTER: 'performance.objectif.consulter',
  /**
   * `HRP-126` — fixer un objectif, le modifier avant sa clôture, poser ses
   * jalons, le clore. Manager et RH : l'employé ne réécrit pas sa propre
   * cible, et c'est ce droit manquant qui lui répond 403 (`CA-8`).
   */
  PERFORMANCE_OBJECTIF_CREER: 'performance.objectif.creer',
  /**
   * `HRP-126`, `CA-3` — renseigner l'avancement, commenter, cocher un jalon.
   * **Partagée** : l'employé renseigne, le manager commente.
   */
  PERFORMANCE_OBJECTIF_METTRE_A_JOUR: 'performance.objectif.mettre_a_jour',

  // Postes et mobilité interne (EP-07). Aucun candidat externe.
  POSTES_DEMANDE_CREER: 'postes.demande.creer',
  POSTES_DEMANDE_CONSULTER: 'postes.demande.consulter',
  POSTES_DEMANDE_GERER: 'postes.demande.gerer',
  /**
   * Trancher une étape du circuit d'une demande de poste (`HRP-106`, `CA-2`).
   *
   * **Distincte de `gerer`**, et il le faut : `gerer` est le geste des RH qui
   * ouvre, publie et clôture un poste déjà validé ; valider est la décision
   * qui autorise cette ouverture (`RG-POS-01`). Les confondre aurait fait du
   * service qui exécute celui qui décide — c'est l'arbitrage de `HRP-086`
   * entre soumettre et finaliser, reposé ici.
   *
   * Elle désigne aussi la **population de recours** du domaine `postes` :
   * quand une étape ne nomme personne, le circuit reporte vers ses détenteurs
   * en portée entreprise (`PERMISSION_POPULATION_PAR_DOMAINE`).
   */
  POSTES_DEMANDE_VALIDER: 'postes.demande.valider',
  /**
   * Lire la fourchette budgétaire d'une demande de poste (`HRP-106`, `CA-7`).
   *
   * **Sensible** : son refus part au journal d'audit (`HRP-042`) et son
   * attribution se confirme code par code (`HRP-098`). Sans elle, les clés
   * sont **absentes** de la réponse et non vides (`HRP-040`) — un `null`
   * renvoyé par un formulaire effacerait une fourchette que son auteur n'a
   * jamais vue.
   *
   * Nommée `postes.budget.consulter` et non `poste.budget.lire` comme l'écrit
   * le ticket : tout le catalogue dit `consulter`, et le domaine est `postes`
   * — un domaine au singulier aurait été le seul.
   */
  POSTES_BUDGET_CONSULTER: 'postes.budget.consulter',
  /**
   * Lire le catalogue des modèles de fiches de poste (`HRP-109`, `CA-7`).
   *
   * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-092`, même
   * arbitrage) : `consulter` ouvre l'écran, `configurer` autorise à écrire —
   * et c'est ce qui rend la lecture seule possible sans la bricoler à
   * l'affichage. Le **manager n'a que la lecture** : il part d'une fiche pour
   * rédiger sa demande (`HRP-107`), il ne dessine pas le catalogue, comme il
   * évalue avec la grille sans la dessiner (`HRP-077`).
   */
  POSTES_MODELE_CONSULTER: 'postes.modele.consulter',
  /**
   * Écrire, versionner, dupliquer et archiver un modèle (`HRP-109`).
   *
   * Nommée `postes.modele.*` et non `poste.modele.lire` / `configurer` comme
   * l'écrit le ticket : tout le catalogue dit `consulter` et `configurer`, et
   * le domaine est `postes` — un domaine au singulier aurait été le seul
   * (`HRP-106`, même correction).
   */
  POSTES_MODELE_CONFIGURER: 'postes.modele.configurer',
  /**
   * Ouvrir la correspondance interne d'un poste (`HRP-111`, `POS-MAT-001`).
   *
   * **Sensible** : « consulter cet écran revient à consulter le profil de
   * compétences de chaque employé » — c'est l'inventaire de ce que toute
   * l'entreprise sait faire, rangé par personne. Son refus part au journal
   * d'audit (`HRP-042`) et son attribution se confirme code par code
   * (`HRP-098`) ; sa **consultation** est consignée (`CA-6`), ce qu'aucune
   * autre lecture du produit ne fait hors des documents sensibles
   * (`HRP-045`) et des exports (`HRP-042`).
   *
   * **Une permission propre et non `postes.demande.consulter`**, que le rôle
   * Employé implicite accorde à tout le monde : la liste classée n'est pas
   * une vue de la demande, c'est une lecture des dossiers. Nommée
   * `postes.correspondance.consulter` et non `poste.correspondance.lire`
   * comme l'écrit le ticket (`HRP-106`, `HRP-109`, même correction).
   */
  POSTES_CORRESPONDANCE_CONSULTER: 'postes.correspondance.consulter',
  /**
   * La politique « interne d'abord » (`HRP-113`, `EXI-POS-08`).
   *
   * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-092`, même
   * partage) : la lecture seule est ce qui permet à un auditeur de relire la
   * règle qui s'est appliquée à un recrutement, sans pouvoir la changer — et
   * `CA-5` fait précisément de cette règle une pièce qu'on relit.
   *
   * Nommées `postes.politique.*` et non `poste.politique.configurer` comme
   * l'écrit le ticket (`HRP-106`, `HRP-109`, `HRP-111`, même correction).
   */
  POSTES_POLITIQUE_CONSULTER: 'postes.politique.consulter',
  POSTES_POLITIQUE_CONFIGURER: 'postes.politique.configurer',
  /**
   * Suivi de publication externe (`HRP-114`, `POS-EXT-001`, `RG-POS-03`).
   *
   * **Deux permissions et non une**, et la matrice de la documentation les
   * décrit : « Manager : voir statut, Auditeur : lecture » d'un côté,
   * « Responsable RH : gérer » de l'autre. `consulter` ouvre le suivi — où
   * ce poste est-il publié, depuis quand —, `configurer` autorise à publier,
   * prolonger et clôturer.
   *
   * `configurer` est **attribuée aux mêmes rôles que `postes.demande.gerer`**
   * (`HRP-114`) : publier en externe **est** le geste `ouvrir_externe`, et un
   * rôle qui peut ouvrir un poste sans pouvoir déclarer où il est publié
   * n'aurait plus aucun moyen de le faire (`RG-POS-03`).
   */
  POSTES_PUBLICATION_CONSULTER: 'postes.publication.consulter',
  POSTES_PUBLICATION_CONFIGURER: 'postes.publication.configurer',
  POSTES_CANDIDATURE_SOUMETTRE: 'postes.candidature.soumettre',
  POSTES_CANDIDATURE_CONSULTER: 'postes.candidature.consulter',

  // Primes (EP-08). Recommandation, validation RH, approbation Finance.
  /**
   * `HRP-117` — **deux permissions et non une** (`HRP-034`, `HRP-077`,
   * `HRP-109`, `HRP-113`, même arbitrage) : `consulter` ouvre le catalogue
   * et ses versions, `configurer` autorise à écrire. C'est ce qui rend la
   * lecture seule possible sans la bricoler à l'affichage — et c'est aussi
   * ce que lit un auditeur qui vient vérifier quel barème s'appliquait.
   */
  PRIMES_POLITIQUE_CONSULTER: 'primes.politique.consulter',
  PRIMES_POLITIQUE_CONFIGURER: 'primes.politique.configurer',
  /**
   * `HRP-119`, `CA-3` — lire le suivi d'une enveloppe.
   *
   * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-109`,
   * `HRP-113`, `HRP-117`) : l'écart entre le besoin remonté et l'enveloppe
   * est ce que **les RH et la Finance** viennent arbitrer, et réserver la
   * lecture à qui alloue aurait fermé l'arbitrage à l'une des deux parties.
   */
  PRIMES_BUDGET_CONSULTER: 'primes.budget.consulter',
  PRIMES_BUDGET_GERER: 'primes.budget.gerer',
  /**
   * `HRP-119`, `CA-4` — accorder une exception à l'enveloppe.
   *
   * **Un niveau au-dessus de l'approbateur Finance**, et c'est tout le sens
   * de `RG-PRI-02` : détenue par celui qui approuve les primes, l'exception
   * se serait accordée elle-même et la règle n'aurait rien coûté. Aucun rôle
   * qui porte `primes.prime.approuver` ne la détient ; un rôle personnalisé
   * peut l'accorder nommément (`HRP-098`).
   */
  PRIMES_BUDGET_DEROGER: 'primes.budget.deroger',
  PRIMES_RECOMMANDATION_CREER: 'primes.recommandation.creer',
  PRIMES_RECOMMANDATION_CONSULTER: 'primes.recommandation.consulter',
  PRIMES_PRIME_VALIDER: 'primes.prime.valider',
  PRIMES_PRIME_APPROUVER: 'primes.prime.approuver',
  /**
   * `HRP-125`, `CA-1` — exporter les primes autorisées vers la paie.
   *
   * **Distincte de `consulter`** (`HRP-042`, même partage) : un export sort
   * des montants **nominatifs** de la plateforme, et c'est une décision de
   * responsable — l'auditeur lit, il n'emporte pas. Sensible : son refus
   * part au journal.
   */
  PRIMES_PRIME_EXPORTER: 'primes.prime.exporter',
  /**
   * `HRP-125`, `CA-3`, `CA-8` — confirmer qu'une prime a été versée, ou
   * annuler une confirmation saisie par erreur.
   *
   * Le versement a lieu **hors plateforme** : ce droit n'autorise aucun
   * paiement, il permet de **déclarer** un fait survenu ailleurs. Distinct
   * de l'approbation — qui autorise n'est pas forcément qui constate.
   */
  PRIMES_PRIME_VERSER: 'primes.prime.verser',

  // Rapports (EP-06).
  RAPPORTS_RH_CONSULTER: 'rapports.rh.consulter',
  RAPPORTS_RH_EXPORTER: 'rapports.rh.exporter',
  RAPPORTS_EQUIPE_CONSULTER: 'rapports.equipe.consulter',
  RAPPORTS_PRIMES_CONSULTER: 'rapports.primes.consulter',
  /**
   * `HRP-129` — planifier l'envoi récurrent d'un rapport par courriel.
   *
   * Distincte de `rapports.rh.consulter` : lire un rapport ne dit pas qu'on
   * peut le faire **envoyer** à d'autres, chaque mois, sans y penser. Ce
   * droit ne donne rien à lire — chaque destinataire reçoit le rapport
   * calculé sur **son** périmètre, jamais sur celui du créateur.
   */
  RAPPORTS_PLANIFICATION_GERER: 'rapports.planification.gerer',
  /**
   * `HRP-132` — enregistrer, modifier, partager et archiver un rapport
   * composé.
   *
   * Distincte de `rapports.rh.consulter`, pour la même raison que la
   * planification : **composer et calculer** ne demandent que la porte —
   * c'est poser au tableau de bord plusieurs questions à la fois —, mais
   * **enregistrer et partager** mettent une question entre les mains d'autres
   * comptes. Ce droit ne donne rien à lire : chacun ouvre le rapport par sa
   * propre porte, sur son propre périmètre (`CA-3`).
   */
  RAPPORTS_COMPOSE_GERER: 'rapports.compose.gerer',

  // Administration de l'entreprise (EP-01).
  ADMINISTRATION_UTILISATEUR_CONSULTER: 'administration.utilisateur.consulter',
  ADMINISTRATION_UTILISATEUR_CREER: 'administration.utilisateur.creer',
  ADMINISTRATION_UTILISATEUR_MODIFIER: 'administration.utilisateur.modifier',
  ADMINISTRATION_UTILISATEUR_DESACTIVER: 'administration.utilisateur.desactiver',
  ADMINISTRATION_ROLE_CONSULTER: 'administration.role.consulter',
  ADMINISTRATION_ROLE_CONFIGURER: 'administration.role.configurer',
  ADMINISTRATION_ENTREPRISE_CONFIGURER: 'administration.entreprise.configurer',
  /*
   * Circuits de validation (`HRP-067`, écran `CFG-WFL-001`).
   *
   * **Deux permissions et non une**, comme la structure (`HRP-034`) :
   * `consulter` ouvre l'écran, `configurer` autorise à enregistrer une
   * version. C'est ce qui rend la lecture seule possible sans la bricoler à
   * l'affichage — un responsable RH a besoin de savoir qui valide quoi sans
   * pouvoir refaire le circuit.
   */
  ADMINISTRATION_WORKFLOW_CONSULTER: 'administration.workflow.consulter',
  ADMINISTRATION_WORKFLOW_CONFIGURER: 'administration.workflow.configurer',
  ADMINISTRATION_ABONNEMENT_GERER: 'administration.abonnement.gerer',
  /*
   * Données et confidentialité (`HRP-099`, écran `CFG-PRV-001`).
   *
   * **Deux permissions et non une**, comme la structure (`HRP-034`), les
   * grilles (`HRP-077`) et les circuits (`HRP-067`) : `consulter` ouvre
   * l'écran — un auditeur doit pouvoir relire les durées de rétention et le
   * registre des demandes sans y toucher —, `configurer` autorise à régler
   * une durée et à tenir le registre. C'est ce qui rend la lecture seule
   * possible sans la bricoler à l'affichage.
   *
   * Ni l'une ni l'autre n'ouvre l'export personnel ou l'anonymisation : ces
   * deux-là portent sur **un dossier** et vivent donc dans `employes`, où la
   * portée les découpe.
   */
  ADMINISTRATION_CONFIDENTIALITE_CONSULTER: 'administration.confidentialite.consulter',
  ADMINISTRATION_CONFIDENTIALITE_CONFIGURER: 'administration.confidentialite.configurer',
  /**
   * Authentification unique (`HRP-133`). Deux permissions et non une
   * (`HRP-034`, `HRP-077`) : lire la configuration d'un fournisseur n'est pas
   * la changer — et la changer décide de **qui entre** dans l'entreprise,
   * d'où la seconde classée sensible. Aux seuls Propriétaire et
   * Administrateur : c'est un réglage de sécurité, pas un réglage RH.
   */
  ADMINISTRATION_SSO_CONSULTER: 'administration.sso.consulter',
  ADMINISTRATION_SSO_CONFIGURER: 'administration.sso.configurer',
  /**
   * Intégration paie (`HRP-134`). **Deux permissions et deux populations** :
   * émettre un jeton de service ouvre une porte **à une machine**, pour le
   * compte de toute l'entreprise — c'est un réglage de sécurité, au
   * Propriétaire et à l'administrateur ; exporter les éléments de paie est
   * le geste du responsable RH. Toutes deux **sensibles** : l'une crée un
   * accès, l'autre sort des quantités d'absence et des montants de primes.
   * Sous `administration`, le socle : une entreprise sans module de primes
   * exporte ses congés, et le fichier le dit.
   */
  ADMINISTRATION_INTEGRATION_GERER: 'administration.integration.gerer',
  ADMINISTRATION_PAIE_EXPORTER: 'administration.paie.exporter',

  // Sécurité et traçabilité (HRP-026).
  SECURITE_JOURNAL_CONSULTER: 'securite.journal.consulter',

  // Exploitation de la plateforme (HRP-019). Jamais de donnée RH derrière.
  PLATEFORME_ENTREPRISE_LIRE: 'plateforme.entreprise.lire',
  /**
   * Créer une entreprise cliente et inviter son premier Propriétaire
   * (`HRP-020`). Création seulement : l'opérateur n'accède jamais au compte
   * qu'il vient d'ouvrir, ni aux données que le client y mettra.
   */
  PLATEFORME_ENTREPRISE_CREER: 'plateforme.entreprise.creer',
  /**
   * Suspendre et réactiver une entreprise cliente (`HRP-021`).
   *
   * Séparée de la création : couper l'accès de tous les utilisateurs d'un
   * client est l'acte le plus lourd de la console, et le seul dont l'effet se
   * voit immédiatement chez lui. Qui ouvre des comptes de démonstration n'a
   * pas besoin de pouvoir éteindre un client en production.
   */
  PLATEFORME_ENTREPRISE_SUSPENDRE: 'plateforme.entreprise.suspendre',
  /**
   * Modifier l'offre souscrite — plafond d'effectif et modules (`HRP-021`).
   *
   * Distincte de la suspension : elle relève du contrat commercial, pas de
   * l'incident d'exploitation, et les deux ne sont pas toujours confiées aux
   * mêmes mains.
   */
  PLATEFORME_ENTREPRISE_ABONNEMENT_GERER: 'plateforme.entreprise.abonnement',
  /**
   * Lire et désigner les administrateurs d'une entreprise cliente.
   *
   * À part de la lecture : c'est le seul écran de la console qui montre des
   * adresses. Il ne montre que celles des comptes d'administration.
   */
  PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER: 'plateforme.entreprise.administrateurs',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

const PERMISSION_SET: ReadonlySet<string> = new Set<string>(ALL_PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

/** Domaine d'une permission : son premier segment, par construction. */
export function permissionDomain(permission: Permission): Domain {
  return permission.split('.')[0] as Domain;
}

/**
 * Permission d'exploitation du SaaS, par opposition à une permission RH.
 *
 * Cette distinction est **structurante** et pas seulement descriptive : c'est
 * elle qui décide, dans `conditionPourPortee` (HRP-017), si une portée
 * `PLATEFORME` ouvre quelque chose ou ne donne accès à rien. Une permission RH
 * en portée plateforme n'ouvre aucune ligne — c'est le cloisonnement de
 * `HRP-022` ; une permission plateforme hors portée plateforme non plus, car
 * elle n'a alors aucun sens.
 *
 * La règle tient au domaine plutôt qu'à une liste : une liste à tenir à jour
 * se périme au premier ajout, et le défaut serait alors « RH » — le mauvais
 * côté pour une permission qu'on vient de nommer `plateforme.*`.
 */
export function isPlatformPermission(permission: Permission): boolean {
  return permissionDomain(permission) === DOMAINS.PLATEFORME;
}

/**
 * Permissions dont l'attribution exige une confirmation explicite et un
 * avertissement dans la matrice éditable (`HRP-098`, CA-3).
 *
 * Elles ouvrent sur ce que la documentation classe « confidentiel » : salaire,
 * approbation de prime, journal d'audit, et la capacité de s'accorder le reste.
 */
export const SENSITIVE_PERMISSIONS: readonly Permission[] = [
  PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
  // Le contenu d'un champ sensible est choisi par l'entreprise et peut tout
  // porter (`HRP-035`) : l'accorder se confirme comme on accorde un salaire.
  PERMISSIONS.EMPLOYES_CHAMP_SENSIBLE_CONSULTER,
  // Adresse, téléphone personnel, contact d'urgence : des données privées
  // confiées à l'employeur, pas à la ligne hiérarchique (`HRP-040`).
  PERMISSIONS.EMPLOYES_COORDONNEES_CONSULTER,
  PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER,
  // Un export sort les données de la plateforme : c'est l'opération la plus
  // sensible de l'annuaire (`HRP-042`).
  PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER,
  // `HRP-128`, `CA-4` — un organigramme exporté est une liste nominative qui
  // sort de la plateforme : son refus se consigne comme celui de l'annuaire
  // (`HRP-042`), et son attribution se confirme (`HRP-098`).
  PERMISSIONS.ORGANISATION_ORGANIGRAMME_EXPORTER,
  // Même raison, et le fichier est pire : un export de rapport sort la
  // **composition** d'un chiffre, c'est-à-dire des lignes nominatives, là où
  // l'écran n'en montrait qu'un agrégat (`HRP-097`, `CA-4`).
  PERMISSIONS.RAPPORTS_RH_EXPORTER,
  // La fourchette budgétaire d'une demande de poste (`HRP-106`, `CA-7`).
  //
  // C'est une **fourchette salariale**, et `HRP-034` a déjà tranché qu'une
  // fourchette est confidentielle en la fermant sur le grade : la rouvrir ici
  // sous prétexte qu'elle décrit un poste à pourvoir plutôt qu'un poste tenu
  // aurait fait du recrutement le chemin par lequel on lit ce que le
  // référentiel des grades protège.
  PERMISSIONS.POSTES_BUDGET_CONSULTER,
  // Le profil de compétences de toute l'entreprise, rangé par personne
  // (`HRP-111`). `HRP-105` a posé que « qui voit les compétences de qui » se
  // lit comme la portée ; cet écran la lève pour classer, et c'est donc
  // l'attribution de ce droit qui tient la ligne.
  PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER,
  PERMISSIONS.PRIMES_PRIME_APPROUVER,
  // Des montants nominatifs, sortis de la plateforme (`HRP-042`, `HRP-125`).
  PERMISSIONS.PRIMES_PRIME_EXPORTER,
  // Déroger à une enveloppe, c'est **lever `RG-PRI-02` elle-même**
  // (`HRP-119`, `CA-4`) : la règle ne coûte que ce que coûte l'attribution
  // de ce droit, et l'accorder à qui approuve les primes la viderait de son
  // sens. Sensible aussi pour la raison de `HRP-042` : son refus part au
  // journal, et « qui a essayé de dépasser le budget ? » est exactement ce
  // qu'une direction vient chercher.
  PERMISSIONS.PRIMES_BUDGET_DEROGER,
  PERMISSIONS.SECURITE_JOURNAL_CONSULTER,
  PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER,
  // Tout le dossier d'une personne dans un fichier, coordonnées personnelles
  // comprises : c'est l'export le plus complet du produit (`HRP-099`).
  PERMISSIONS.EMPLOYES_DONNEES_EXPORTER,
  // Le seul geste irréversible du catalogue (`HRP-099`, `CA-4`). L'accorder
  // sans le lire est exactement ce que la confirmation nommée cherche à
  // empêcher un cran plus loin.
  PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER,
  // Le contenu d'un document, lu pour être soumis à un fournisseur
  // d'analyse (`HRP-130`).
  PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE,
  // Configurer l'authentification unique décide de qui entre dans
  // l'entreprise, et de qui n'y entre plus par mot de passe (`HRP-133`).
  PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER,
  PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER,
  PERMISSIONS.ADMINISTRATION_PAIE_EXPORTER,
];

const SENSIBLES = new Set<string>(SENSITIVE_PERMISSIONS);

/**
 * La permission ouvre-t-elle sur du confidentiel ?
 *
 * Deux usages, et c'est la même question : son attribution se confirme
 * (`HRP-098`), et **son refus part au journal d'audit** (`HRP-042`, TST-027).
 * Un refus sur une permission ordinaire est un incident d'exploitation ; un
 * refus sur celles-ci est une tentative d'accès à du confidentiel, et c'est
 * un fait opposable.
 */
export function isSensitivePermission(permission: Permission | string): boolean {
  return SENSIBLES.has(permission);
}

// ---------------------------------------------------------------------------
// Rôles — catalogue-roles
// ---------------------------------------------------------------------------

/**
 * Rôles système. Un rôle applicatif n'est pas un intitulé de poste.
 *
 * L'évaluation de performance n'est faite que par le manager direct : il
 * n'existe volontairement ni rôle « pair » ni rôle « évaluateur » distinct.
 */
export const ROLES = {
  /** Exploitant de la plateforme, hors tenant. */
  OPERATOR: 'operator',
  /** Propriétaire de l'entreprise cliente : abonnement et administrateurs. */
  OWNER: 'owner',
  /** Administrateur de l'entreprise cliente. */
  TENANT_ADMIN: 'tenant_admin',
  HR_MANAGER: 'hr_manager',
  /** Chargé RH / recruteur, sur un périmètre assigné. */
  HR_OFFICER: 'hr_officer',
  MANAGER: 'manager',
  /** Approbateur Finance des primes, sur un périmètre budgétaire. */
  FINANCE_APPROVER: 'finance_approver',
  EMPLOYEE: 'employee',
  /** Auditeur / lecteur : aucune modification. */
  AUDITOR: 'auditor',
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export interface SystemRoleDefinition {
  code: Role;
  /** Libellé affiché, en français. */
  label: string;
  /** Rôle d'exploitation du SaaS : jamais provisionné dans une entreprise. */
  platform?: boolean;
  /** Portées compatibles. Une attribution hors de cette liste est refusée (`CA-3`). */
  allowedScopes: readonly Scope[];
  /** Portée proposée par défaut à l'attribution. Toujours dans `allowedScopes`. */
  defaultScope: Scope;
  permissions: readonly Permission[];
}

const P = PERMISSIONS;

/** Permissions de Mon espace, communes à tous les rôles via le rôle Employé. */
const PERMISSIONS_EMPLOYE: readonly Permission[] = [
  P.MOI_DOCUMENT_CONSULTER,
  // L'annuaire est le seul accès d'un salarié aux autres dossiers, et il ne
  // rend que des informations de contact professionnel (`HRP-041`, CA-2).
  P.EMPLOYES_ANNUAIRE_CONSULTER,
  P.MOI_DOSSIER_CONSULTER,
  P.MOI_EQUIPE_CONSULTER,
  P.MOI_NOTIFICATIONS_CONSULTER,
  P.MOI_TACHES_CONSULTER,
  P.MOI_PRIMES_CONSULTER,
  // Chacun coche les siennes : la relation à la tâche décide, pas la portée
  // (`HRP-055`, CA-5). Sans ce droit, un manager ne cocherait rien.
  P.EMPLOYES_CHECKLIST_COCHER,
  P.ORGANISATION_ORGANIGRAMME_CONSULTER,
  P.CONGES_DEMANDE_SOUMETTRE,
  P.CONGES_DEMANDE_ANNULER,
  P.CONGES_DEMANDE_CONSULTER,
  P.CONGES_SOLDE_CONSULTER,
  P.CONGES_CALENDRIER_CONSULTER,
  P.PERFORMANCE_EVALUATION_CONSULTER,
  // `HRP-091` — la relation décide de **quel** entretien, pas le droit.
  P.PERFORMANCE_ENTRETIEN_CONSULTER,
  // `HRP-126` — ses objectifs, lus et renseignés (`CA-3`, `CA-7`).
  P.PERFORMANCE_OBJECTIF_CONSULTER,
  P.PERFORMANCE_OBJECTIF_METTRE_A_JOUR,
  /*
   * **`postes.demande.consulter` n'est plus ici** (`HRP-112`).
   *
   * `HRP-106` l'avait accordée à tout le monde, et `HRP-108` avait constaté
   * ce qu'elle produisait : l'entrée « Postes » s'affichait pour un salarié
   * qui n'y lisait, sous sa portée `propre`, que les demandes dont il est
   * manager recruteur — presque jamais rien. Ce qu'un salarié vient chercher
   * est le marché interne (`POS-INT-001`), ouvert par la permission
   * ci-dessous ; la demande de poste est un geste de manager, et sa lecture
   * décrit la population qui en dépose ou en valide.
   *
   * Rien ne se ferme au passage : les notifications de décision partent vers
   * le **déposant**, qui est manager ou RH et détient toujours ce droit.
   */
  P.POSTES_CANDIDATURE_SOUMETTRE,
  // Chacun lit ses compétences ; les écrire revient au manager et aux RH
  // (retour de test, décembre 2026).
  P.EMPLOYES_COMPETENCE_CONSULTER,
];

/**
 * Définition des rôles système, dérivée de la matrice des permissions.
 *
 * C'est le **point de départ** d'une entreprise, pas une vérité figée : la
 * matrice est éditable (`HRP-098`), et un rôle personnalisé se crée en
 * dupliquant un rôle système.
 */
export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    code: ROLES.OPERATOR,
    label: 'Opérateur plateforme',
    platform: true,
    allowedScopes: [SCOPES.PLATEFORME],
    defaultScope: SCOPES.PLATEFORME,
    // Aucun accès courant aux données RH clientes : l'exploitation du SaaS
    // n'est pas un droit de lecture sur les dossiers des entreprises. Les
    // seules permissions admises ici sont celles du domaine `plateforme`,
    // qui ne portent que sur l'état d'exploitation des entreprises —
    // compteurs et dates, jamais un employé (HRP-019, CA-4).
    permissions: [
      P.PLATEFORME_ENTREPRISE_LIRE,
      P.PLATEFORME_ENTREPRISE_CREER,
      P.PLATEFORME_ENTREPRISE_SUSPENDRE,
      P.PLATEFORME_ENTREPRISE_ABONNEMENT_GERER,
      P.PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER,
    ],
  },
  {
    code: ROLES.OWNER,
    label: 'Propriétaire entreprise',
    allowedScopes: [SCOPES.ENTREPRISE],
    defaultScope: SCOPES.ENTREPRISE,
    permissions: [
      P.ADMINISTRATION_ABONNEMENT_GERER,
      P.ADMINISTRATION_ENTREPRISE_CONFIGURER,
      P.ORGANISATION_STRUCTURE_CONSULTER,
      P.ADMINISTRATION_UTILISATEUR_CONSULTER,
      P.ADMINISTRATION_UTILISATEUR_CREER,
      P.ADMINISTRATION_UTILISATEUR_MODIFIER,
      P.ADMINISTRATION_UTILISATEUR_DESACTIVER,
      P.ADMINISTRATION_ROLE_CONSULTER,
      P.ADMINISTRATION_ROLE_CONFIGURER,
      P.ADMINISTRATION_WORKFLOW_CONSULTER,
      P.ADMINISTRATION_WORKFLOW_CONFIGURER,
      // Les durées de rétention engagent l'entreprise devant la loi
      // (`HRP-099`) : le Propriétaire les règle comme il règle l'abonnement.
      P.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
      P.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER,
      // `HRP-133` — l'authentification unique et son compte de secours.
      P.ADMINISTRATION_SSO_CONSULTER,
      P.ADMINISTRATION_SSO_CONFIGURER,
      // `HRP-134` — le jeton de service, et l'export de paie qu'il remplace.
      P.ADMINISTRATION_INTEGRATION_GERER,
      P.ADMINISTRATION_PAIE_EXPORTER,
      // `HRP-119`, `CA-4` — déroger à une enveloppe de primes relève du
      // **niveau au-dessus de la Finance**, et c'est le Propriétaire : laissée
      // à l'approbateur, l'exception se serait accordée elle-même et
      // `RG-PRI-02` n'aurait rien coûté. Il lit le suivi pour la même raison.
      P.PRIMES_BUDGET_CONSULTER,
      P.PRIMES_BUDGET_DEROGER,
      P.RAPPORTS_RH_CONSULTER,
      P.CONGES_CALENDRIER_SUPERVISER,
    ],
  },
  {
    code: ROLES.TENANT_ADMIN,
    label: 'Administrateur entreprise',
    allowedScopes: [SCOPES.ENTREPRISE],
    defaultScope: SCOPES.ENTREPRISE,
    permissions: [
      P.ADMINISTRATION_ENTREPRISE_CONFIGURER,
      P.ADMINISTRATION_UTILISATEUR_CONSULTER,
      P.ADMINISTRATION_UTILISATEUR_CREER,
      P.ADMINISTRATION_UTILISATEUR_MODIFIER,
      P.ADMINISTRATION_UTILISATEUR_DESACTIVER,
      P.ADMINISTRATION_ROLE_CONSULTER,
      P.ADMINISTRATION_ROLE_CONFIGURER,
      P.ADMINISTRATION_WORKFLOW_CONSULTER,
      P.ADMINISTRATION_WORKFLOW_CONFIGURER,
      P.ORGANISATION_STRUCTURE_CONSULTER,
      P.ORGANISATION_STRUCTURE_CONFIGURER,
      P.ORGANISATION_ORGANIGRAMME_CONSULTER,
      P.ORGANISATION_ORGANIGRAMME_EXPORTER,
      P.EMPLOYES_FICHE_CONSULTER,
      P.EMPLOYES_FICHE_CREER,
      P.EMPLOYES_FICHE_MODIFIER,
      P.EMPLOYES_FICHE_ARCHIVER,
      P.EMPLOYES_CHANGEMENT_APPROUVER,
      // Une tâche d'intégration lui revient souvent — « préparer le poste de
      // travail » —, et il doit donc voir la checklist où elle figure.
      P.EMPLOYES_CHECKLIST_CONSULTER,
      P.CONGES_POLITIQUE_CONSULTER,
      P.CONGES_POLITIQUE_CONFIGURER,
      P.CONGES_CALENDRIER_CONSULTER,
      P.CONGES_CALENDRIER_SUPERVISER,
      P.PERFORMANCE_MODELE_CONSULTER,
      P.PERFORMANCE_MODELE_CONFIGURER,
      P.PERFORMANCE_CAMPAGNE_CONSULTER,
      P.PERFORMANCE_CAMPAGNE_CONFIGURER,
      P.POSTES_PUBLICATION_CONFIGURER,
      P.POSTES_MODELE_CONSULTER,
      P.POSTES_MODELE_CONFIGURER,
      P.POSTES_POLITIQUE_CONSULTER,
      P.POSTES_POLITIQUE_CONFIGURER,
      P.PRIMES_POLITIQUE_CONSULTER,
      P.PRIMES_POLITIQUE_CONFIGURER,
      // `HRP-119`, `CA-3` — l'administrateur lit le suivi des enveloppes.
      // Il ne les alloue pas (c'est la Finance) et ne déroge pas (`CA-4`).
      P.PRIMES_BUDGET_CONSULTER,
      P.RAPPORTS_RH_CONSULTER,
      P.RAPPORTS_RH_EXPORTER,
      P.RAPPORTS_PLANIFICATION_GERER,
      P.RAPPORTS_COMPOSE_GERER,
      P.SECURITE_JOURNAL_CONSULTER,
      P.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
      P.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER,
      // `HRP-133` — l'authentification unique et son compte de secours.
      P.ADMINISTRATION_SSO_CONSULTER,
      P.ADMINISTRATION_SSO_CONFIGURER,
      // `HRP-134` — émettre un jeton de service est un réglage de sécurité.
      P.ADMINISTRATION_INTEGRATION_GERER,
      // Écarts assumés avec la matrice (HRP-018), au nom du moindre privilège.
      // La matrice dit « Selon politique », « Politique », « Audit » : autant
      // de cases qui décrivent une porte ouvrable, pas un droit initial.
      //  • salaire — « Autorisation explicite » : jamais par défaut.
      //  • documents employés — contenu sensible, accordé à la demande.
      //  • demande et solde de congés — l'administrateur configure la
      //    politique ; lire les demandes nominatives est un acte RH, et ce
      //    qu'il doit pouvoir retrouver pour un contrôle est dans le journal
      //    d'audit, qu'il détient (`securite.journal.consulter`).
      //  • évaluation finalisée — « Confidentiel » au sens de la
      //    documentation : l'administrer n'est pas la lire.
    ],
  },
  {
    code: ROLES.HR_MANAGER,
    label: 'Responsable RH',
    allowedScopes: [SCOPES.ENTREPRISE, SCOPES.SITE, SCOPES.DEPARTEMENT],
    defaultScope: SCOPES.ENTREPRISE,
    permissions: [
      P.ORGANISATION_STRUCTURE_CONSULTER,
      P.ORGANISATION_ORGANIGRAMME_CONSULTER,
      P.ORGANISATION_ORGANIGRAMME_EXPORTER,
      // `HRP-134` — l'export des éléments de paie est le récit même du ticket.
      P.ADMINISTRATION_PAIE_EXPORTER,
      P.EMPLOYES_FICHE_CONSULTER,
      P.EMPLOYES_FICHE_CREER,
      P.EMPLOYES_FICHE_MODIFIER,
      P.EMPLOYES_FICHE_ARCHIVER,
      P.EMPLOYES_CHANGEMENT_APPROUVER,
      P.EMPLOYES_DOCUMENT_CONSULTER,
      P.EMPLOYES_DOCUMENT_DEPOSER,
      P.EMPLOYES_DOCUMENT_SUPPRIMER,
      P.EMPLOYES_CHECKLIST_CONSULTER,
      P.EMPLOYES_ACTIONS_CONSULTER,
      P.EMPLOYES_CHECKLIST_CONFIGURER,
      // `HRP-105` — tenir le vocabulaire de l'entreprise, et le fusionner.
      // Au seul responsable RH : une fusion réécrit les associations de tout
      // le monde, et un référentiel qui se laisse réorganiser par chaque
      // manager cesse d'être un référentiel (moindre privilège, `HRP-018`).
      P.EMPLOYES_COMPETENCE_CONFIGURER,
      // `HRP-130` — l'extraction assistée, au seul responsable RH : elle lit
      // le contenu d'un document, que seuls les rôles RH ouvrent (`HRP-045`).
      P.EMPLOYES_COMPETENCE_EXTRAIRE,
      // `HRP-105` — lire et renseigner les compétences du périmètre que la
      // portée du rôle ouvre. Le rôle Employé implicite les accorde déjà, mais
      // en portée `propre` : sans cette ligne, un responsable RH ne lirait que
      // les siennes, et `grantedScope` ne saurait pas élargir.
      P.EMPLOYES_COMPETENCE_CONSULTER,
      P.EMPLOYES_COMPETENCE_RENSEIGNER,
      // Même classe que les documents employés : du contenu confidentiel
      // déposé sur un dossier, confié aux seuls rôles RH (`HRP-035`).
      P.EMPLOYES_CHAMP_SENSIBLE_CONSULTER,
      // Les coordonnées personnelles sont du même ordre (`HRP-040`) : le
      // dossier du personnel est tenu par les RH, pas par la hiérarchie.
      P.EMPLOYES_COORDONNEES_CONSULTER,
      // Le responsable RH tient le dossier du personnel : préparer un travail
      // hors ligne fait partie de son métier (`HRP-042`). Le chargé RH, lui,
      // travaille sur un périmètre — l'export reste une décision du
      // responsable.
      P.EMPLOYES_ANNUAIRE_EXPORTER,
      /*
       * Données personnelles : répondre à une demande d'accès, et anonymiser
       * un dossier parti (`HRP-099`).
       *
       * **Écart assumé avec le récit du ticket**, qui parle d'un
       * administrateur : l'Administrateur entreprise n'a délibérément ni
       * `employes.document.consulter` ni `employes.coordonnees.consulter`
       * (voir ses écarts, plus haut), et lui donner l'export personnel —
       * qui porte adresse, téléphone et contact d'urgence — aurait rendu par
       * un fichier ce que la matrice lui refuse à l'écran. C'est le
       * Responsable RH qui tient le dossier du personnel ; l'administrateur
       * règle les durées et relit le registre.
       */
      P.EMPLOYES_DONNEES_EXPORTER,
      P.EMPLOYES_DONNEES_ANONYMISER,
      P.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
      // Le registre des demandes se tient au fil de l'eau par qui les reçoit.
      P.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER,
      P.EMPLOYES_HISTORIQUE_CONSULTER,
      P.CONGES_POLITIQUE_CONSULTER,
      P.CONGES_POLITIQUE_CONFIGURER,
      // Lecture seule : le responsable RH déroule le circuit tous les jours
      // et doit savoir qui valide quoi ; le dessiner est un geste
      // d'administration (`HRP-067`).
      P.ADMINISTRATION_WORKFLOW_CONSULTER,
      P.CONGES_DEMANDE_CONSULTER,
      P.CONGES_DEMANDE_VALIDER,
      P.CONGES_DELEGATION_GERER,
      P.CONGES_DELEGATION_ADMINISTRER,
      // `HRP-062`, CA-7 : annuler une absence déjà accordée est un geste RH.
      // Tout le monde détient ce droit en portée `propre` (rôle Employé
      // implicite) ; le responsable RH est le seul à le détenir sur le
      // dossier d'autrui — le manager valide, il ne défait pas.
      P.CONGES_DEMANDE_ANNULER,
      P.CONGES_SOLDE_CONSULTER,
      P.CONGES_SOLDE_AJUSTER,
      P.CONGES_CALENDRIER_CONSULTER,
      P.PERFORMANCE_MODELE_CONSULTER,
      P.PERFORMANCE_MODELE_CONFIGURER,
      P.PERFORMANCE_CAMPAGNE_CONSULTER,
      P.PERFORMANCE_CAMPAGNE_CONFIGURER,
      P.PERFORMANCE_EVALUATION_CONSULTER,
      // Finalisation et réouverture seulement : la saisie reste au manager
      // direct (`RG-EVA-01`). Finaliser est l'acte qui arrête l'évaluation
      // (`HRP-086`) ; la laisser à l'évaluateur aurait fait du rédacteur le
      // greffier de sa propre pièce.
      P.PERFORMANCE_EVALUATION_FINALISER,
      P.PERFORMANCE_EVALUATION_ROUVRIR,
      // `HRP-089` — relire avant d'arrêter. Accordée au seul responsable RH :
      // le manager évalue, il ne relit pas la notation des autres, et la
      // distribution de `CA-2` est l'instrument qui le mesure.
      P.PERFORMANCE_EVALUATION_SUPERVISER,
      // `HRP-135` — les RH valident les copies sans N+2 et animent la
      // calibration ; ils n'y participent pas comme évaluateurs.
      P.PERFORMANCE_EVALUATION_VALIDER,
      P.PERFORMANCE_CALIBRATION_GERER,
      // `HRP-126` — les RH fixent et suivent les objectifs de leur périmètre.
      P.PERFORMANCE_OBJECTIF_CONSULTER,
      P.PERFORMANCE_OBJECTIF_CREER,
      P.POSTES_DEMANDE_CONSULTER,
      // `HRP-106` — les RH tranchent les étapes qu'un circuit leur confie, et
      // sont la **population de recours** du domaine : c'est la détention de
      // ce droit en portée entreprise qui la définit, jamais un code de rôle
      // (`PERMISSION_POPULATION_PAR_DOMAINE`, `HRP-063`).
      P.POSTES_DEMANDE_VALIDER,
      P.POSTES_DEMANDE_GERER,
      // `CA-7` — qui tranche voit ce qu'il approuve. C'est une fourchette
      // salariale, et `HRP-034` l'a déjà classée confidentielle sur le grade.
      P.POSTES_BUDGET_CONSULTER,
      // `HRP-109` — le catalogue des fiches de poste est tenu par les RH :
      // « deux recrutements du même métier décrivent les mêmes attentes » est
      // une décision d'entreprise, pas de manager.
      P.POSTES_MODELE_CONSULTER,
      P.POSTES_MODELE_CONFIGURER,
      P.POSTES_CORRESPONDANCE_CONSULTER,
      // `HRP-114` — « Responsable RH : gérer » dans la matrice produit. Il
      // ouvre les postes (`postes.demande.gerer`), et publier en externe
      // **est** cette ouverture : sans ce droit il ne pourrait plus ouvrir.
      P.POSTES_PUBLICATION_CONSULTER,
      P.POSTES_PUBLICATION_CONFIGURER,
      P.POSTES_POLITIQUE_CONSULTER,
      P.POSTES_POLITIQUE_CONFIGURER,
      P.POSTES_CANDIDATURE_CONSULTER,
      P.PRIMES_RECOMMANDATION_CONSULTER,
      P.PRIMES_PRIME_VALIDER,
      // `HRP-125` — « les RH exportent » et constatent le versement.
      P.PRIMES_PRIME_EXPORTER,
      P.PRIMES_PRIME_VERSER,
      // `HRP-119`, `CA-3` — « l'écart entre recommandé et budget est
      // l'information que les RH et la Finance attendent en arbitrage » :
      // réserver la lecture à qui alloue aurait fermé l'arbitrage aux RH.
      P.PRIMES_BUDGET_CONSULTER,
      P.RAPPORTS_RH_CONSULTER,
      P.RAPPORTS_RH_EXPORTER,
      P.RAPPORTS_PLANIFICATION_GERER,
      P.RAPPORTS_COMPOSE_GERER,
      // « Journal d'audit — RH : événements entreprise » (matrice-permissions).
      // Le responsable RH instruit les contestations de congés et
      // d'évaluations : c'est exactement ce que le journal sert à trancher.
      P.SECURITE_JOURNAL_CONSULTER,
      // Non accordés malgré une case ouverte dans la matrice : le salaire
      // (« Si autorisé ») et la politique de primes (« Si autorisé »), qui
      // relèvent d'une autorisation nominative, pas du rôle.
    ],
  },
  {
    code: ROLES.HR_OFFICER,
    label: 'Chargé RH / Recruteur',
    allowedScopes: [SCOPES.DEPARTEMENT, SCOPES.SITE],
    defaultScope: SCOPES.DEPARTEMENT,
    permissions: [
      P.ORGANISATION_STRUCTURE_CONSULTER,
      P.ORGANISATION_ORGANIGRAMME_CONSULTER,
      P.EMPLOYES_FICHE_CONSULTER,
      P.EMPLOYES_FICHE_MODIFIER,
      P.EMPLOYES_DOCUMENT_CONSULTER,
      P.EMPLOYES_DOCUMENT_DEPOSER,
      P.EMPLOYES_CHECKLIST_CONSULTER,
      P.EMPLOYES_ACTIONS_CONSULTER,
      // `HRP-105` — même raison que pour le responsable RH : le rôle Employé
      // implicite n'accorde ces droits qu'en portée `propre`.
      P.EMPLOYES_COMPETENCE_CONSULTER,
      P.EMPLOYES_COMPETENCE_RENSEIGNER,
      P.EMPLOYES_CHAMP_SENSIBLE_CONSULTER,
      P.EMPLOYES_COORDONNEES_CONSULTER,
      P.EMPLOYES_HISTORIQUE_CONSULTER,
      P.CONGES_DEMANDE_CONSULTER,
      P.CONGES_CALENDRIER_CONSULTER,
      P.POSTES_DEMANDE_CONSULTER,
      P.POSTES_DEMANDE_GERER,
      // `HRP-109`, `CA-7` — lecture seule : le recruteur part d'une fiche, il
      // ne décide pas de ce que l'entreprise attend d'un métier.
      P.POSTES_MODELE_CONSULTER,
      P.POSTES_CORRESPONDANCE_CONSULTER,
      // `HRP-114` — il détient déjà `postes.demande.gerer` : il ouvre les
      // postes, donc il les publie, puisque c'est le même geste.
      P.POSTES_PUBLICATION_CONSULTER,
      P.POSTES_PUBLICATION_CONFIGURER,
      P.POSTES_POLITIQUE_CONSULTER,
      P.POSTES_CANDIDATURE_CONSULTER,
      P.RAPPORTS_RH_CONSULTER,
    ],
  },
  {
    code: ROLES.MANAGER,
    label: 'Manager',
    allowedScopes: [SCOPES.EQUIPE_DIRECTE, SCOPES.SOUS_ARBRE],
    defaultScope: SCOPES.EQUIPE_DIRECTE,
    permissions: [
      P.ORGANISATION_ORGANIGRAMME_CONSULTER,
      P.EMPLOYES_FICHE_CONSULTER,
      P.EMPLOYES_FICHE_MODIFIER,
      // `CA-4` de `HRP-043` : le manager voit le parcours de son
      // collaborateur — mobilités et postes — mais pas ses salaires, filtrés
      // par leur propre permission.
      P.EMPLOYES_HISTORIQUE_CONSULTER,
      // Les documents **partagés** de son équipe, jamais les confidentiels RH
      // (`HRP-045`, CA-2).
      P.EMPLOYES_DOCUMENT_EQUIPE_CONSULTER,
      // `HRP-105` — même raison que pour le responsable RH : le rôle Employé
      // implicite n'accorde ces droits qu'en portée `propre`.
      P.EMPLOYES_COMPETENCE_CONSULTER,
      P.EMPLOYES_COMPETENCE_RENSEIGNER,
      // L'intégration d'un arrivant est son affaire autant que celle des RH
      // (`PRO-01`) : il en voit l'état, sans pouvoir réécrire le modèle.
      P.EMPLOYES_CHECKLIST_CONSULTER,
      P.CONGES_DEMANDE_CONSULTER,
      P.CONGES_DEMANDE_VALIDER,
      P.CONGES_DELEGATION_GERER,
      P.CONGES_SOLDE_CONSULTER,
      P.CONGES_CALENDRIER_CONSULTER,
      // Lecture seule : il évalue **avec** la grille, il ne la dessine pas
      // (`CA-6` de `HRP-077`).
      P.PERFORMANCE_MODELE_CONSULTER,
      P.PERFORMANCE_EVALUATION_SAISIR,
      // `HRP-135` — N+2 des managers de son équipe, et convié aux sessions de
      // calibration ; la relation dit lesquelles (`CA-9`).
      P.PERFORMANCE_EVALUATION_VALIDER,
      P.PERFORMANCE_CALIBRATION_PARTICIPER,
      // `HRP-091` — il conduit l'entretien ; la **relation** dit lequel.
      P.PERFORMANCE_ENTRETIEN_SAISIR,
      // `HRP-126` — le manager fixe les objectifs de son équipe, les commente
      // et les clôt ; sa portée est l'équipe **du jour** (`CA-9`).
      P.PERFORMANCE_OBJECTIF_CONSULTER,
      P.PERFORMANCE_OBJECTIF_CREER,
      P.PERFORMANCE_OBJECTIF_METTRE_A_JOUR,
      P.PERFORMANCE_EVALUATION_CONSULTER,
      P.POSTES_DEMANDE_CREER,
      // `HRP-109`, `CA-1` — il **part** d'une fiche pour rédiger sa demande
      // (`HRP-107`) ; il ne tient pas le catalogue. Lecture seule, comme la
      // grille d'évaluation (`HRP-077`, même partage).
      P.POSTES_MODELE_CONSULTER,
      P.POSTES_DEMANDE_CONSULTER,
      // `HRP-106` — un manager valide la demande de son subordonné, jamais la
      // sienne : la règle absolue est posée sur chaque résolution d'étape
      // (`HRP-067`), pas sur le droit.
      P.POSTES_DEMANDE_VALIDER,
      // `CA-7` — il écrit la fourchette qu'il demande, et il juge celle qu'on
      // lui soumet. Un valideur qui ne voit pas ce qu'il approuve ne valide
      // rien. La **portée** fait le partage : `propre` ne lui ouvre que ses
      // demandes, la file de validation relevant d'une relation (`HRP-081`).
      P.POSTES_BUDGET_CONSULTER,
      // `CA-5` — il ouvre la correspondance d'un poste de son département.
      // La **portée** ne fait pas le partage ici : le moteur la lève pour
      // classer toute l'entreprise (`HRP-110`), et c'est `HRP-113` qui
      // donnera à une entreprise le moyen de la resserrer.
      P.POSTES_CORRESPONDANCE_CONSULTER,
      P.POSTES_PUBLICATION_CONSULTER,
      P.PRIMES_RECOMMANDATION_CREER,
      P.PRIMES_RECOMMANDATION_CONSULTER,
      P.RAPPORTS_EQUIPE_CONSULTER,
    ],
  },
  {
    code: ROLES.FINANCE_APPROVER,
    label: 'Approbateur Finance / Primes',
    allowedScopes: [SCOPES.ENTREPRISE, SCOPES.SITE, SCOPES.DEPARTEMENT],
    defaultScope: SCOPES.ENTREPRISE,
    permissions: [
      P.PRIMES_BUDGET_CONSULTER,
      P.PRIMES_BUDGET_GERER,
      P.PRIMES_RECOMMANDATION_CONSULTER,
      P.PRIMES_PRIME_APPROUVER,
      // `HRP-125` — l'export **est** l'interface avec la paie, que la
      // Finance tient le plus souvent ; le versement se constate chez elle.
      P.PRIMES_PRIME_EXPORTER,
      P.PRIMES_PRIME_VERSER,
      // `HRP-119`, `CA-4` — **pas `PRIMES_BUDGET_DEROGER`** : l'exception
      // est au-dessus de l'approbateur Finance, sans quoi il se
      // l'accorderait lui-même et `RG-PRI-02` ne coûterait rien.
      P.RAPPORTS_PRIMES_CONSULTER,
    ],
  },
  {
    code: ROLES.EMPLOYEE,
    label: 'Employé',
    allowedScopes: [SCOPES.PROPRE],
    defaultScope: SCOPES.PROPRE,
    permissions: PERMISSIONS_EMPLOYE,
  },
  {
    code: ROLES.AUDITOR,
    label: 'Auditeur / Lecteur',
    allowedScopes: [SCOPES.ENTREPRISE, SCOPES.SITE, SCOPES.DEPARTEMENT],
    defaultScope: SCOPES.ENTREPRISE,
    permissions: [
      P.ORGANISATION_STRUCTURE_CONSULTER,
      P.ORGANISATION_ORGANIGRAMME_CONSULTER,
      P.EMPLOYES_FICHE_CONSULTER,
      P.CONGES_POLITIQUE_CONSULTER,
      P.CONGES_DEMANDE_CONSULTER,
      P.CONGES_SOLDE_CONSULTER,
      P.PERFORMANCE_OBJECTIF_CONSULTER,
      P.PERFORMANCE_CAMPAGNE_CONSULTER,
      P.POSTES_DEMANDE_CONSULTER,
      // « Publication externe (suivi) — Auditeur : lecture ».
      P.POSTES_PUBLICATION_CONSULTER,
      P.POSTES_POLITIQUE_CONSULTER,
      P.PRIMES_RECOMMANDATION_CONSULTER,
      // `HRP-117` — « quel barème s'appliquait en mars ? » est exactement ce
      // qu'un auditeur vient vérifier devant une recommandation contestée.
      // Lecture seule : `configurer` reste à l'administrateur.
      P.PRIMES_POLITIQUE_CONSULTER,
      // `HRP-119` — « de combien a-t-on dépassé, et qui l'a autorisé ? » est
      // ce qu'un auditeur vient relire devant une prime contestée.
      P.PRIMES_BUDGET_CONSULTER,
      P.RAPPORTS_RH_CONSULTER,
      P.SECURITE_JOURNAL_CONSULTER,
      // « Rôles et permissions — Auditeur : lecture ». Vérifier qui peut quoi
      // fait partie du travail d'audit ; la configuration, non (CA-4).
      P.ADMINISTRATION_ROLE_CONSULTER,
      // Même raison (`HRP-099`) : « les durées sont-elles réglées, les
      // demandes d'accès ont-elles été traitées, et dans quel délai ? » est
      // exactement une question d'audit (`NFR-CMP-01`). Lire le registre,
      // jamais l'écrire — et surtout pas exporter ni anonymiser.
      P.ADMINISTRATION_CONFIDENTIALITE_CONSULTER,
      // Non accordés, la matrice les disant « si autorisé » : export de
      // l'organigramme, documents employés, évaluation finalisée, salaire.
    ],
  },
];

const SYSTEM_ROLES_BY_CODE: ReadonlyMap<string, SystemRoleDefinition> = new Map(
  SYSTEM_ROLES.map((role) => [role.code, role]),
);

export function systemRole(code: Role): SystemRoleDefinition {
  const definition = SYSTEM_ROLES_BY_CODE.get(code);
  if (!definition) {
    throw new Error(`Rôle système inconnu : ${code}`);
  }
  return definition;
}

export function findSystemRole(code: string): SystemRoleDefinition | undefined {
  return SYSTEM_ROLES_BY_CODE.get(code);
}

/** Rôles provisionnés dans chaque entreprise : tous sauf celui de la plateforme. */
export const TENANT_SYSTEM_ROLES: readonly SystemRoleDefinition[] = SYSTEM_ROLES.filter(
  (role) => role.platform !== true,
);

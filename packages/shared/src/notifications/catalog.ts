import { PERMISSIONS, type Permission } from '../auth/permissions';

/**
 * Catalogue des notifications applicatives (HRP-028).
 *
 * **Source unique**, partagée par l'API et par le web, comme le catalogue de
 * permissions. Trois raisons de tout déclarer ici plutôt qu'au point d'appel :
 *
 *  • une notification ne porte **jamais de phrase** (`CA-3`), seulement une
 *    clé et des variables — la clé doit donc exister quelque part de stable ;
 *  • chaque type dit **quelle permission** son destinataire doit détenir
 *    (`CA-2`) : la vérification cesse d'être à la charge de l'appelant, donc
 *    cesse d'être oubliée ;
 *  • la liste des variables attendues est un contrat, vérifiable par un test
 *    contre les messages français.
 */

export const NOTIFICATION_TYPES = {
  /** WF-01 : une demande de congé attend la décision du manager. */
  CONGES_DEMANDE_A_VALIDER: 'conges.demande.a_valider',
  /** WF-01 : le manager a tranché, l'employé est averti. */
  CONGES_DEMANDE_VALIDEE: 'conges.demande.validee',
  CONGES_DEMANDE_REFUSEE: 'conges.demande.refusee',
  CONGES_DEMANDE_ANNULEE: 'conges.demande.annulee',
  /**
   * `HRP-064`, `CA-1` et `CA-2` : le demandeur a retiré sa demande lui-même.
   *
   * Elle part vers le **valideur**, à rebours des trois précédentes : c'est
   * lui qui avait quelque chose à faire, ou qui avait déjà accordé l'absence
   * et comptait sans la personne. Se notifier à soi-même le geste qu'on vient
   * de faire n'apprend rien ; ne rien notifier du tout laisserait un manager
   * valider une demande retirée la veille.
   */
  CONGES_DEMANDE_RETIREE: 'conges.demande.retiree',
  CONGES_DEMANDE_REAFFECTEE: 'conges.demande.reaffectee',
  /**
   * `HRP-066`, `CA-3` : le valideur tarde — relance, **une seule fois**.
   *
   * Un type distinct de `A_VALIDER` et non le même renvoyé : « vous avez une
   * demande à traiter » et « vous en avez une depuis deux jours » ne disent
   * pas la même chose, et la déduplication des notifications aurait d'ailleurs
   * écarté le second envoi du premier type.
   */
  CONGES_DEMANDE_RAPPEL: 'conges.demande.rappel',
  /**
   * `HRP-066`, `CA-5` : le congé commence dans moins de 48 h et rien n'est
   * tranché.
   *
   * Un **type** et non une variable `urgent` : la table des notifications n'a
   * aucune colonne de texte (`HRP-028`), l'urgence change la phrase, et une
   * relance ordinaire déjà lue n'aurait pas laissé passer la pressante.
   */
  CONGES_DEMANDE_RAPPEL_URGENT: 'conges.demande.rappel_urgent',
  /** `HRP-066`, `CA-4` : cinq jours sans décision — les RH sont prévenus. */
  CONGES_DEMANDE_ESCALADE: 'conges.demande.escalade',
  /** WF-02 : une campagne est lancée, les managers ont des évaluations à rendre. */
  PERFORMANCE_CAMPAGNE_LANCEE: 'performance.campagne.lancee',
  /** WF-02 : l'évaluation finalisée est consultable par l'employé. */
  PERFORMANCE_EVALUATION_DISPONIBLE: 'performance.evaluation.disponible',
  /**
   * `HRP-088`, `CA-1` : une évaluation vous revient après un changement de
   * manager.
   *
   * **Un type et non une variante de `campagne.lancee`** : la campagne n'a
   * pas été lancée aujourd'hui, elle court depuis des semaines, et son
   * destinataire ne découvre pas une campagne — il hérite d'une évaluation,
   * parfois d'un brouillon déjà écrit. La déduplication (`HRP-028`) aurait
   * d'ailleurs écarté le second envoi du premier type.
   */
  PERFORMANCE_EVALUATION_REAFFECTEE: 'performance.evaluation.reaffectee',
  /**
   * `HRP-089`, `CA-3` : les RH renvoient l'évaluation à son auteur.
   *
   * **Un type et non une variante de la réaffectation** : rien n'a changé
   * dans l'organisation, et le manager n'hérite de rien — on lui rend sa
   * copie en lui demandant de la reprendre. Le **motif ne voyage pas** : le
   * gabarit unique de `HRP-066` n'a aucun champ où le mettre, et c'est à
   * l'écran qu'on le lit, avec la copie sous les yeux.
   */
  PERFORMANCE_EVALUATION_RENVOYEE: 'performance.evaluation.renvoyee',
  /**
   * `HRP-090`, `CA-5` : l'évalué a pris connaissance de son évaluation.
   *
   * **Deux types pour deux publics, et c'est la permission qui l'impose**
   * (`HRP-046`, même partage). Un type déclare **une** permission, qui filtre
   * ses destinataires (`HRP-028`) ; or l'évaluateur la lit par
   * `performance.evaluation.saisir` et les RH par
   * `performance.evaluation.superviser` — aucune des deux ne couvre l'autre,
   * et prendre celle que tout le monde détient (`consulter`) aurait désarmé
   * le filtre pour ce type et pour tous ceux qu'on écrira en le recopiant.
   *
   * Les deux phrases diffèrent d'ailleurs : au manager on rend compte de
   * **sa** copie, aux RH d'un fait de campagne.
   */
  PERFORMANCE_PRISE_DE_CONNAISSANCE: 'performance.prise_de_connaissance',
  /** `HRP-090`, `CA-5` : le même fait, vers la population RH. */
  PERFORMANCE_PRISE_DE_CONNAISSANCE_RH: 'performance.prise_de_connaissance.rh',
  /**
   * `HRP-092`, `CA-3` : les RH relancent un évaluateur en retard.
   *
   * **Un type et non une variante de `campagne.lancee`** : la campagne court
   * depuis des semaines, et son destinataire ne la découvre pas — on lui dit
   * qu'on l'attend. La déduplication de `HRP-028` aurait d'ailleurs écarté
   * le second envoi du premier type, et la relance serait restée invisible.
   *
   * Elle porte un **courriel**, à la différence des autres types de
   * performance : une relance qui attend que son destinataire ouvre la
   * plateforme relance précisément ceux qui ne l'ouvrent pas.
   *
   * `nombre` est le compte de copies encore à rendre — pas un nom, pas un
   * évalué : ce serait une donnée RH dans un courriel (`EXI-SOC-05`), et le
   * gabarit unique de `HRP-066` n'a de toute façon aucun champ où la
   * mettre.
   */
  PERFORMANCE_EVALUATION_RELANCE: 'performance.evaluation.relance',
  /**
   * `HRP-093`, `CA-1` : la saisie d'une campagne vient de s'ouvrir.
   *
   * **Un type et non une variante de `campagne.lancee`** (`HRP-092`, même
   * arbitrage) : le lancement crée les évaluations, l'ouverture est le jour
   * où l'on peut les remplir, et les deux peuvent être séparés de plusieurs
   * semaines. La déduplication de `HRP-028` aurait d'ailleurs écarté le
   * second envoi du premier type.
   *
   * `nombre` est un **compte**, `echeance` une **date** : aucun nom, aucun
   * évalué, aucune note (`CA-7`).
   */
  PERFORMANCE_RAPPEL_OUVERTURE: 'performance.rappel.ouverture',
  /** `HRP-093`, `CA-2` : un seuil avant la clôture des saisies est franchi. */
  PERFORMANCE_RAPPEL_ECHEANCE: 'performance.rappel.echeance',
  /** `HRP-093`, `CA-3` : l'échéance est dépassée — vue de l'évaluateur. */
  PERFORMANCE_RAPPEL_RETARD: 'performance.rappel.retard',
  /**
   * `HRP-093`, `CA-3` : le même retard, **en copie aux RH**.
   *
   * **Deux types et non un à deux publics** (`HRP-046`, `HRP-090`, même
   * règle) : un type déclare **une** permission qui filtre ses
   * destinataires, or l'évaluateur lit par `saisir` et les RH par
   * `superviser` ; prendre `consulter`, que tout le monde détient, aurait
   * désarmé le filtre. Et le message n'est pas le même — on ne demande pas
   * aux RH de rendre une copie, on leur dit qui ne l'a pas rendue.
   */
  PERFORMANCE_RAPPEL_RETARD_RH: 'performance.rappel.retard.rh',
  /** `HRP-126`, `CA-3` : l'employé a mis à jour un objectif — vue du manager. */
  PERFORMANCE_OBJECTIF_AVANCEMENT: 'performance.objectif.avancement',
  /** `HRP-126`, `CA-3` : le manager a commenté — vue de l'employé. */
  PERFORMANCE_OBJECTIF_COMMENTAIRE: 'performance.objectif.commentaire',
  /**
   * `HRP-126`, `CA-4` : un jalon est échu — **deux types et non un à deux
   * publics** (`HRP-046`, `HRP-090`) : l'employé lit par `mettre_a_jour`, le
   * manager par `creer`, et le lien ne mène pas au même écran.
   */
  PERFORMANCE_JALON_ECHU: 'performance.jalon.echu',
  PERFORMANCE_JALON_ECHU_EQUIPE: 'performance.jalon.echu.equipe',
  /** `HRP-126`, `CA-5` : une compétence est proposée, à confirmer. */
  PERFORMANCE_OBJECTIF_COMPETENCE_PROPOSEE: 'performance.objectif.competence_proposee',
  /**
   * `HRP-135`, `CA-1`, `CA-2` — une copie soumise attend sa validation N+2.
   * **Un type et non deux** : le N+2 et les RH lisent tous deux par
   * `performance.evaluation.valider`, et c'est le destinataire qui change,
   * pas ce qu'on lui demande.
   */
  PERFORMANCE_EVALUATION_A_VALIDER: 'performance.evaluation.a_valider',
  /** `HRP-135`, `CA-9` — un manager est convié à une session de calibration. */
  PERFORMANCE_CALIBRATION_CONVOCATION: 'performance.calibration.convocation',
  /** `HRP-127`, `CA-5` — une délégation prend effet : le délégataire est prévenu. */
  CONGES_DELEGATION_RECUE: 'conges.delegation.recue',
  /** `HRP-127`, `CA-5` — l'équipe du délégant apprend qui valide en son absence. */
  CONGES_DELEGATION_EQUIPE: 'conges.delegation.equipe',
  /** `HRP-127`, `CA-8` — le délégant apprend qu'une demande a été tranchée en son nom. */
  CONGES_DECISION_PAR_DELEGATION: 'conges.demande.decidee_par_delegation',
  /**
   * `HRP-106`, `CA-2` : une étape du circuit attend une décision.
   *
   * **Un seul type pour toutes les étapes**, à l'inverse des rappels de
   * congés : ce qui change d'une étape à l'autre est le destinataire, pas ce
   * qu'on lui demande. Un type par étape aurait obligé à en déclarer un
   * nouveau chaque fois qu'une entreprise ajoute un échelon à son circuit,
   * c'est-à-dire à faire d'une configuration une migration.
   */
  POSTES_DEMANDE_A_VALIDER: 'postes.demande.a_valider',
  /** `HRP-106`, `CA-3` : une étape a refusé, la demande revient à son auteur. */
  POSTES_DEMANDE_REFUSEE: 'postes.demande.refusee',
  /** `HRP-106`, `CA-2` : le circuit est allé à son terme, le poste peut s'ouvrir. */
  POSTES_DEMANDE_VALIDEE: 'postes.demande.validee',
  /** WF-03 : une candidature interne est arrivée sur un poste ouvert. */
  /** `HRP-111`, `CA-4` — on propose, on n'inscrit pas. */
  POSTES_POSTE_PROPOSE: 'postes.poste.propose',
  POSTES_CANDIDATURE_RECUE: 'postes.candidature.recue',
  POSTES_CANDIDATURE_EQUIPE: 'postes.candidature.equipe',
  /** WF-04 : une recommandation de prime attend l'étape RH. */
  PRIMES_RECOMMANDATION_A_VALIDER: 'primes.recommandation.a_valider',
  /** WF-04 : une prime validée attend l'approbation Finance. */
  PRIMES_PRIME_A_APPROUVER: 'primes.prime.a_approuver',
  /** `HRP-122`, `CA-4`, `CA-6` : une prime revient au manager pour révision. */
  PRIMES_RECOMMANDATION_RENVOYEE: 'primes.recommandation.renvoyee',
  /** `HRP-122`, `CA-4` : un lot revient d'un cran, vers celui qui l'avait validé. */
  PRIMES_LOT_RENVOYE: 'primes.lot.renvoye',
  /** `HRP-122`, `CA-3` : les primes recommandées sont autorisées. */
  PRIMES_PRIMES_AUTORISEES: 'primes.primes.autorisees',
  /** `HRP-123`, `CA-4` : plus personne d'éligible n'attend ce lot. */
  PRIMES_LOT_ESCALADE: 'primes.lot.escalade',
  /** `HRP-046` : un document du dossier arrive à échéance — vue RH. */
  EMPLOYES_DOCUMENT_EXPIRE: 'employes.document.expire',
  /**
   * `HRP-046`, `CA-4` : le même rappel, vers l'employé concerné.
   *
   * Un **type distinct** et non le même avec d'autres destinataires : son
   * message ne porte ni le titre ni la catégorie du document. « Votre titre de
   * séjour expire » en dit déjà trop dans une liste de notifications lue
   * par-dessus l'épaule.
   */
  MOI_DOCUMENT_EXPIRE: 'moi.document.expire',
  /**
   * `HRP-055`, `CA-3` : une tâche de checklist est échue et non faite.
   *
   * Adressée au **responsable**, qui n'est pas forcément RH : c'est la raison
   * pour laquelle elle s'adosse au droit de cocher et non à celui de lire les
   * checklists — avertir quelqu'un d'une tâche qu'il ne peut pas solder
   * n'avance à rien.
   */
  EMPLOYES_CHECKLIST_TACHE_EN_RETARD: 'employes.checklist.tache_en_retard',
  /** `HRP-055`, `CA-6` : la dernière tâche vient d'être cochée. */
  EMPLOYES_CHECKLIST_TERMINEE: 'employes.checklist.terminee',
  /**
   * Changements structurants à quatre yeux : une demande attend une
   * approbation (vers les approbateurs, le demandeur écarté), puis sa
   * décision revient au demandeur. Deux types pour la décision et non un à
   * variable : seul le rejet porte un motif (`HRP-062`, même partage).
   */
  EMPLOYES_CHANGEMENT_A_APPROUVER: 'employes.changement.a_approuver',
  EMPLOYES_CHANGEMENT_APPROUVE: 'employes.changement.approuve',
  EMPLOYES_CHANGEMENT_REJETE: 'employes.changement.rejete',
  /**
   * `HRP-129`, `CA-1` — un rapport planifié est prêt, **par porte** : un type
   * déclare **une** permission qui filtre ses destinataires (`HRP-028`), et
   * les RH lisent par `rapports.rh.consulter`, les managers par
   * `rapports.equipe.consulter` (`HRP-046`, `HRP-090`, même partage).
   */
  RAPPORTS_PLANIFICATION_ENVOI: 'rapports.planification.envoi',
  RAPPORTS_PLANIFICATION_ENVOI_EQUIPE: 'rapports.planification.envoi_equipe',
  /** `CA-3` — des destinataires n'ont rien reçu : le créateur l'apprend. */
  RAPPORTS_PLANIFICATION_DESTINATAIRES_ECARTES: 'rapports.planification.destinataires_ecartes',
  /** `CA-7` — une génération a échoué. */
  RAPPORTS_PLANIFICATION_ECHEC: 'rapports.planification.echec',
  /** `CA-6` — le créateur est parti, la planification est suspendue. */
  RAPPORTS_PLANIFICATION_SUSPENDUE: 'rapports.planification.suspendue',
  /**
   * `HRP-130`, `CA-4` — une analyse assistée a été faite sur un document de
   * la personne. Elle l'apprend **à chaque fois**, avant toute décision : être
   * informé après coup de ce qu'on a validé ne l'informerait que du résultat.
   */
  COMPETENCES_EXTRACTION_EMPLOYE: 'competences.extraction.employe',
  /**
   * `HRP-134`, `CA-9` — un jeton de service a dépassé son quota. Aux
   * administrateurs qui émettent les jetons : c'est eux qui savent si le
   * logiciel de paie s'est emballé ou si la clé a fuité.
   */
  INTEGRATIONS_JETON_LIMITE: 'integrations.jeton.limite',
} as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

/**
 * Ce qu'un type de notification envoie **par courriel** (`HRP-066`,
 * `EXI-SOC-05`).
 *
 * Trois phrases fixes et **aucune variable**, et c'est tout l'intérêt : un
 * courriel traverse des serveurs que nous ne maîtrisons pas et reste des
 * années dans une boîte de réception. Le motif d'un refus et le type d'un
 * congé ne peuvent pas s'y glisser, puisqu'il n'existe aucun chemin pour les
 * y mettre — la règle de `HRP-029` cesse d'être une consigne de relecture
 * pour devenir une impossibilité de structure.
 *
 * Le message ne porte donc qu'un **lien** vers la plateforme, où la
 * notification, elle, dit tout.
 */
export interface CourrielNotification {
  /** Objet du message. Aucune donnée d'entreprise, aucune donnée RH. */
  sujet: string;
  /** La phrase du corps. Même règle. */
  phrase: string;
  /** Libellé du bouton. */
  action: string;
}

/**
 * Où mène le lien d'un courriel, par type de ressource (`HRP-066`).
 *
 * Une **table** et non un champ par type de notification : dix types de
 * congés mènent tous à la même demande, et répéter le chemin dix fois
 * aurait garanti qu'un jour l'un d'eux pointe ailleurs. `:id` est remplacé
 * par l'identifiant de la ressource ; sans identifiant, le lien mène à la
 * liste.
 */
export const CHEMIN_PAR_RESSOURCE: Readonly<Record<string, { avecId: string; sansId: string }>> = {
  demande_conge: { avecId: '/conges/:id', sansId: '/conges/equipe' },
  // `HRP-092` — corrigé : `/performance/:id` n'était pas une route de
  // l'application, et le lien d'un courriel menait donc à une page absente.
  // Signalé à la livraison de `HRP-090`, tranché ici parce que la relance
  // est le premier courriel de performance à l'emprunter pour de bon.
  evaluation: { avecId: '/performance/evaluations/:id', sansId: '/performance/mon-equipe' },
  // Une campagne mène à **la file du destinataire** et non au suivi RH : ses
  // notifications s'adressent aux évaluateurs (`campagne.lancee`, `relance`),
  // et `PERF-OVR-001` leur est fermé (`performance.campagne.consulter`).
  // « Masquer n'est jamais protéger », mais conduire quelqu'un vers un 403
  // n'est pas conduire (`HRP-031`, `HRP-090`).
  campagne: { avecId: '/performance/mon-equipe', sansId: '/performance/mon-equipe' },
  // `HRP-093` — la **même** campagne, vue des RH : le suivi `PERF-OVR-001`,
  // qui est l'écran où l'on fait quelque chose d'un retard. Un second type
  // de ressource et non un second chemin sur le premier : c'est le
  // destinataire qui change de porte, pas la campagne.
  suivi_campagne: {
    avecId: '/performance/campagnes/:id/suivi',
    sansId: '/performance/campagnes',
  },
  document_employe: { avecId: '/employes', sansId: '/employes' },
  checklist: { avecId: '/employes', sansId: '/employes' },
  tache_checklist: { avecId: '/moi/taches', sansId: '/moi/taches' },
  // Changements à quatre yeux : l'approbateur va à la file, le demandeur à
  // la fiche — l'identifiant est alors celui du **dossier**.
  changement_dossier: { avecId: '/employes/changements', sansId: '/employes/changements' },
  changement_dossier_fiche: { avecId: '/employes/:id', sansId: '/employes' },
  demande_poste: { avecId: '/postes/demandes/:id', sansId: '/postes/demandes' },
  candidature: { avecId: '/postes', sansId: '/postes' },
  // `HRP-111` — le **même** poste, vu de l'employé invité : son écran est
  // `POS-INT-001` sous Mon espace, pas la demande que les RH pilotent. Un
  // second type de ressource et non un second chemin sur `demande_poste` :
  // c'est le destinataire qui change de porte (`HRP-093`, même arbitrage) —
  // et l'invité n'ouvrirait pas `/postes/demandes/:id`, sa portée `propre`
  // lui répondant 404 (`HRP-031`, conduire quelqu'un vers un refus n'est pas
  // conduire). L'écran arrive avec `HRP-112`.
  poste_ouvert: { avecId: '/moi/postes/:id', sansId: '/moi/postes' },
  // `HRP-112` — le manager est informé, il n'a rien à instruire : la
  // candidature est une pièce du recrutement, pas de l'équipe. Le lien mène
  // donc à son équipe et non à un écran qui lui répondrait 404 (`HRP-031`).
  // L'identifiant de la candidature voyage quand même : c'est lui qui
  // déduplique (`HRP-028`), sans quoi deux candidatures de deux personnes
  // n'auraient produit qu'une seule notification.
  candidature_equipe: { avecId: '/moi/equipe', sansId: '/moi/equipe' },
  // `HRP-126` — le manager suit sur la fiche de son collaborateur (l'identifiant
  // est celui du **dossier**) ; l'employé sur Mon espace, l'identifiant de
  // l'objectif ne servant qu'à dédupliquer (`HRP-028`, `HRP-112`).
  objectifs_employe: { avecId: '/employes/:id', sansId: '/employes' },
  mes_objectifs: { avecId: '/moi/objectifs', sansId: '/moi/objectifs' },
  // `HRP-130` — l'identifiant est celui de l'analyse, qui ne sert qu'à
  // dédupliquer : la personne lit ses analyses sur sa page de compétences.
  mes_competences: { avecId: '/moi/competences', sansId: '/moi/competences' },
  // `HRP-127` — le délégataire est conduit à **sa file**, l'équipe à son
  // propre écran de congés : aucun des deux n'a à ouvrir la délégation.
  delegation_conges: { avecId: '/conges/equipe', sansId: '/conges/equipe' },
  delegation_equipe: { avecId: '/conges', sansId: '/conges' },
  prime: { avecId: '/primes', sansId: '/primes' },
  recommandation_prime: { avecId: '/primes', sansId: '/primes' },
  // `HRP-122` — l'écran du circuit est `HRP-124` ; le lien mène à sa route,
  // qui existe en écran à venir d'ici là (`HRP-096`, `HRP-111`).
  lot_prime: { avecId: '/primes/circuit', sansId: '/primes/circuit' },
  // Le manager corrige là où il a saisi : la planification de la campagne
  // (`HRP-121`), dont l'identifiant voyage dans l'URL.
  planification_prime: {
    avecId: '/primes/planification?campagne=:id',
    sansId: '/primes/planification',
  },
  // `HRP-129` — l'envoi d'un rapport planifié : la page résout la période et
  // conduit au détail de l'indicateur, **recalculé à l'ouverture** sous les
  // droits du lecteur (`CA-8`). Le lien ne porte aucune donnée.
  envoi_rapport: { avecId: '/rapports/envois/:id', sansId: '/rapports' },
  planification_rapport: { avecId: '/rapports/planifications', sansId: '/rapports/planifications' },
  // `HRP-134` — l'écran des jetons de service, où l'on révoque.
  jeton_service: { avecId: '/parametres/integrations', sansId: '/parametres/integrations' },
  // `HRP-135` — la file de validation N+2 et la session de calibration.
  validation_evaluation: {
    avecId: '/performance/validations',
    sansId: '/performance/validations',
  },
  // La convocation s'adresse aux **participants** : leur porte est celle
  // des sessions où ils sont conviés, pas celle des RH (`HRP-031`).
  session_calibration: {
    avecId: '/performance/calibration/mes-sessions/:id',
    sansId: '/performance/calibration/mes-sessions',
  },
};

/** Le chemin d'une notification, prêt à être collé derrière `APP_URL`. */
export function cheminDeLaNotification(resourceType: string, resourceId: string | null): string {
  const chemins = CHEMIN_PAR_RESSOURCE[resourceType];
  if (!chemins) return '/';
  return resourceId === null ? chemins.sansId : chemins.avecId.replace(':id', resourceId);
}

export interface NotificationTypeDefinition {
  /**
   * Permission que le destinataire doit détenir pour recevoir la notification
   * (`CA-2`). Averti quelqu'un d'une action qu'il ne peut plus ouvrir, c'est
   * lui révéler qu'elle existe et le laisser devant une porte fermée.
   */
  permission: Permission;
  /** Clé de traduction, résolue côté web (HRP-006). Jamais de phrase ici. */
  messageKey: string;
  /** Variables attendues par le message. Sert de contrat et de test. */
  variables: readonly string[];
  /** Type de ressource visée : entre dans la clé de déduplication (`CA-4`). */
  resourceType: string;
  /**
   * Le courriel qui double la notification, ou `null` (`HRP-066`).
   *
   * **Déclaré ici et non au point d'appel** : un envoi de courriel écrit à
   * côté de chaque `envoyer` serait oublié au cinquième, et les deux canaux
   * finiraient par ne plus couvrir les mêmes événements. Le type décide, le
   * service exécute — comme la permission du destinataire (`CA-2` de
   * `HRP-028`), pour la même raison.
   *
   * `null` n'est pas un oubli : toutes les notifications ne méritent pas un
   * courriel, et `EXI-SOC-05` nomme « actions en attente et rappels ».
   */
  courriel: CourrielNotification | null;
}

const P = PERMISSIONS;

export const NOTIFICATION_CATALOG: Readonly<Record<NotificationType, NotificationTypeDefinition>> =
  {
    [NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeAValider',
      variables: ['demandeur', 'debut', 'fin'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé attend votre décision',
        phrase:
          'Une demande de congé vous est adressée. Son détail n’est pas dans ce message : connectez-vous pour la traiter.',
        action: 'Traiter la demande',
      },
    },
    /*
     * Trois types et non un à variable `decision` (HRP-062).
     *
     * Une variable qui vaudrait « validée » ou « refusée » obligerait le
     * serveur à écrire un mot de français dans la table, alors qu'elle n'a
     * **aucune colonne de texte** (`HRP-028`) : la langue se choisit à la
     * lecture, pas à l'écriture. Et les contrats diffèrent — seul le refus
     * porte un motif (`EXI-CON-04`, `TST-011`), et les variables d'un type
     * sont son contrat (`HRP-046`).
     */
    [NOTIFICATION_TYPES.CONGES_DEMANDE_VALIDEE]: {
      permission: P.CONGES_DEMANDE_CONSULTER,
      messageKey: 'notifications.types.congesDemandeValidee',
      variables: ['debut', 'fin'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Votre demande de congé a été traitée',
        phrase: 'Votre demande de congé a été traitée. La réponse est sur la plateforme.',
        action: 'Voir ma demande',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DEMANDE_REFUSEE]: {
      permission: P.CONGES_DEMANDE_CONSULTER,
      messageKey: 'notifications.types.congesDemandeRefusee',
      variables: ['debut', 'fin', 'motif'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Votre demande de congé a été traitée',
        phrase:
          'Votre demande de congé a été traitée. La réponse et son explication sont sur la plateforme.',
        action: 'Voir ma demande',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DEMANDE_ANNULEE]: {
      permission: P.CONGES_DEMANDE_CONSULTER,
      messageKey: 'notifications.types.congesDemandeAnnulee',
      variables: ['debut', 'fin', 'motif'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Votre demande de congé a été traitée',
        phrase: 'Une absence vous concernant a été annulée. L’explication est sur la plateforme.',
        action: 'Voir ma demande',
      },
    },
    /*
     * `HRP-063`, `CA-5` — le valideur désigné a été coupé, la demande revient
     * aux RH. Adressée à la **population** : personne n'en est nommément
     * chargé, et c'est précisément ce qu'elle vient dire.
     */
    [NOTIFICATION_TYPES.CONGES_DEMANDE_RETIREE]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeRetiree',
      variables: ['demandeur', 'debut', 'fin'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé a été retirée',
        phrase: 'Une demande de congé qui vous était adressée a été retirée par son auteur.',
        action: 'Voir les demandes',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DEMANDE_REAFFECTEE]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeReaffectee',
      variables: [],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé revient aux RH',
        phrase:
          'Une demande de congé revient aux RH : son valideur n’a plus accès à la plateforme.',
        action: 'Voir les demandes',
      },
    },
    /*
     * `HRP-066` — les trois rappels du circuit.
     *
     * Tous adressés à qui **peut valider** : avertir d'une demande qu'on ne
     * peut pas ouvrir ne fait que montrer une porte fermée (`CA-2` de
     * `HRP-028`). L'escalade suit la même permission mais vise la
     * **population RH**, que le valideur résout — « RH » est un droit à
     * l'échelle de l'entreprise, pas un rôle (`HRP-063`).
     */
    [NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeRappel',
      variables: ['demandeur', 'debut', 'fin', 'jours'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé attend toujours votre décision',
        phrase:
          'Une demande de congé vous est adressée depuis plus de deux jours et n’a pas été traitée.',
        action: 'Traiter la demande',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL_URGENT]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeRappelUrgent',
      // Pas de `fin` : ce qui presse est la **date de début**, et une
      // variable déclarée mais absente du message est un contrat qui ment.
      variables: ['demandeur', 'debut'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé commence bientôt',
        phrase:
          'Une demande de congé qui vous est adressée commence dans moins de deux jours et n’a pas été traitée.',
        action: 'Traiter la demande',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DEMANDE_ESCALADE]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDemandeEscalade',
      variables: ['demandeur', 'jours'],
      resourceType: 'demande_conge',
      courriel: {
        sujet: 'Une demande de congé est en souffrance',
        phrase:
          'Une demande de congé attend une décision depuis cinq jours. Elle est signalée sur le tableau de bord.',
        action: 'Voir le tableau de bord',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_CAMPAGNE_LANCEE]: {
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceCampagneLancee',
      variables: ['campagne', 'echeance'],
      resourceType: 'campagne',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_DISPONIBLE]: {
      permission: P.PERFORMANCE_EVALUATION_CONSULTER,
      messageKey: 'notifications.types.performanceEvaluationDisponible',
      variables: ['campagne'],
      resourceType: 'evaluation',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_REAFFECTEE]: {
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceEvaluationReaffectee',
      // L'évalué et la campagne, rien d'autre : un brouillon repris ne se
      // résume pas dans une notification, et le courriel de `HRP-066` ne
      // porte de toute façon aucune donnée RH (`EXI-SOC-05`).
      variables: ['evalue', 'campagne'],
      resourceType: 'evaluation',
      courriel: {
        sujet: 'Une évaluation vous a été confiée',
        phrase:
          'Une évaluation en cours vous a été confiée à la suite d’un changement d’organisation.',
        action: 'Voir l’évaluation',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_RENVOYEE]: {
      // La population des évaluateurs (`HRP-081`) : c'est l'auteur de la
      // copie qu'on prévient, et lui seul peut la reprendre.
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceEvaluationRenvoyee',
      variables: ['evalue', 'campagne'],
      resourceType: 'evaluation',
      courriel: {
        sujet: 'Une évaluation vous est renvoyée',
        phrase:
          'Les ressources humaines vous renvoient une évaluation pour complément. Les précisions figurent sur la plateforme.',
        action: 'Reprendre l’évaluation',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_PRISE_DE_CONNAISSANCE]: {
      // L'auteur de la copie (`HRP-081`) : c'est de son évaluation qu'on
      // lui rend compte.
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performancePriseDeConnaissance',
      variables: ['evalue', 'campagne'],
      resourceType: 'evaluation',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_PRISE_DE_CONNAISSANCE_RH]: {
      // La population qui contrôle (`HRP-089`), et non une personne
      // désignée : les RH sont un droit à l'échelle de l'entreprise
      // (`HRP-063`).
      permission: P.PERFORMANCE_EVALUATION_SUPERVISER,
      messageKey: 'notifications.types.performancePriseDeConnaissanceRh',
      variables: ['evalue', 'campagne'],
      resourceType: 'evaluation',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_RELANCE]: {
      // La population des évaluateurs (`HRP-081`) : c'est à eux qu'on
      // demande de rendre, et `consulter` — que tout le monde détient —
      // aurait désarmé le filtre.
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceEvaluationRelance',
      variables: ['campagne', 'nombre'],
      resourceType: 'campagne',
      courriel: {
        sujet: 'Des évaluations attendent votre saisie',
        phrase:
          'Des évaluations d’une campagne en cours attendent encore votre saisie. Le détail figure sur la plateforme.',
        action: 'Voir mes évaluations',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_OUVERTURE]: {
      // La population des évaluateurs (`HRP-081`), comme la relance
      // manuelle : c'est à eux qu'on demande de rendre.
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceRappelOuverture',
      variables: ['campagne', 'nombre', 'echeance'],
      resourceType: 'campagne',
      courriel: {
        sujet: 'Vos évaluations sont ouvertes à la saisie',
        phrase:
          'La saisie d’une campagne d’évaluation vient de s’ouvrir. Les évaluations qui vous reviennent figurent sur la plateforme.',
        action: 'Voir mes évaluations',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_ECHEANCE]: {
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceRappelEcheance',
      variables: ['campagne', 'nombre', 'echeance'],
      resourceType: 'campagne',
      courriel: {
        sujet: 'La clôture des évaluations approche',
        phrase:
          'Des évaluations d’une campagne en cours attendent encore votre saisie avant la clôture. Le détail figure sur la plateforme.',
        action: 'Voir mes évaluations',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD]: {
      permission: P.PERFORMANCE_EVALUATION_SAISIR,
      messageKey: 'notifications.types.performanceRappelRetard',
      variables: ['campagne', 'nombre'],
      resourceType: 'campagne',
      courriel: {
        sujet: 'La date de clôture des évaluations est passée',
        phrase:
          'La date de clôture d’une campagne d’évaluation est dépassée et des évaluations vous attendent encore. Le détail figure sur la plateforme.',
        action: 'Voir mes évaluations',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_AVANCEMENT]: {
      permission: P.PERFORMANCE_OBJECTIF_CREER,
      messageKey: 'notifications.types.performanceObjectifAvancement',
      variables: ['employe'],
      resourceType: 'objectifs_employe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMMENTAIRE]: {
      permission: P.PERFORMANCE_OBJECTIF_METTRE_A_JOUR,
      messageKey: 'notifications.types.performanceObjectifCommentaire',
      variables: [],
      resourceType: 'mes_objectifs',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU]: {
      permission: P.PERFORMANCE_OBJECTIF_METTRE_A_JOUR,
      messageKey: 'notifications.types.performanceJalonEchu',
      variables: ['jalon'],
      resourceType: 'mes_objectifs',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU_EQUIPE]: {
      permission: P.PERFORMANCE_OBJECTIF_CREER,
      messageKey: 'notifications.types.performanceJalonEchuEquipe',
      variables: ['employe', 'jalon'],
      resourceType: 'objectifs_employe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMPETENCE_PROPOSEE]: {
      permission: P.PERFORMANCE_OBJECTIF_CREER,
      messageKey: 'notifications.types.performanceObjectifCompetenceProposee',
      variables: ['employe', 'competence'],
      resourceType: 'objectifs_employe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_A_VALIDER]: {
      // Le N+2 désigné ou la population RH (`HRP-063`) : tous deux détiennent
      // `valider`, que l'évaluateur seul ne suffit pas à porter.
      permission: P.PERFORMANCE_EVALUATION_VALIDER,
      messageKey: 'notifications.types.performanceEvaluationAValider',
      variables: ['evalue', 'campagne'],
      resourceType: 'validation_evaluation',
      courriel: {
        sujet: 'Une évaluation attend votre validation',
        phrase:
          'Une évaluation soumise attend votre validation avant d’être finalisée. Le détail figure sur la plateforme.',
        action: 'Voir les évaluations à valider',
      },
    },
    [NOTIFICATION_TYPES.PERFORMANCE_CALIBRATION_CONVOCATION]: {
      permission: P.PERFORMANCE_CALIBRATION_PARTICIPER,
      messageKey: 'notifications.types.performanceCalibrationConvocation',
      variables: ['session', 'campagne'],
      resourceType: 'session_calibration',
      courriel: null,
    },
    /*
     * `HRP-127` — trois types et non un à trois publics (`HRP-046`,
     * `HRP-090`) : le délégataire lit par `valider`, l'équipe par
     * `soumettre`, le délégant par `valider` ; aucune variable ne porte une
     * donnée RH, des noms et des dates seulement.
     */
    [NOTIFICATION_TYPES.CONGES_DELEGATION_RECUE]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDelegationRecue',
      variables: ['delegant', 'debut', 'fin'],
      resourceType: 'delegation_conges',
      courriel: {
        sujet: 'Vous remplacez un manager pour la validation des congés',
        phrase:
          'Une délégation de validation des congés vous a été confiée. Connectez-vous pour voir les demandes concernées.',
        action: 'Voir les demandes',
      },
    },
    [NOTIFICATION_TYPES.CONGES_DELEGATION_EQUIPE]: {
      permission: P.CONGES_DEMANDE_SOUMETTRE,
      messageKey: 'notifications.types.congesDelegationEquipe',
      variables: ['delegataire', 'debut', 'fin'],
      resourceType: 'delegation_equipe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.CONGES_DECISION_PAR_DELEGATION]: {
      permission: P.CONGES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.congesDecisionParDelegation',
      variables: ['delegataire'],
      resourceType: 'demande_conge',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD_RH]: {
      // La population qui contrôle (`HRP-089`) et non une personne
      // désignée : les RH sont un droit à l'échelle de l'entreprise
      // (`HRP-063`).
      permission: P.PERFORMANCE_EVALUATION_SUPERVISER,
      messageKey: 'notifications.types.performanceRappelRetardRh',
      // Le nom de l'évaluateur, parce que c'est lui le sujet : « qui n'a
      // pas rendu ? » est la question que les RH posent. Il ne part pas
      // pour autant dans un courriel — le gabarit unique de `HRP-066` n'a
      // aucun champ où le mettre (`CA-7`).
      variables: ['campagne', 'evaluateur', 'nombre'],
      resourceType: 'suivi_campagne',
      courriel: {
        sujet: 'Des évaluations sont en retard',
        phrase:
          'Des évaluations d’une campagne en cours n’ont pas été rendues à la date de clôture. Le suivi figure sur la plateforme.',
        action: 'Voir le suivi de la campagne',
      },
    },
    [NOTIFICATION_TYPES.POSTES_DEMANDE_A_VALIDER]: {
      // `postes.demande.valider` et non `consulter` : le type **désigne la
      // population** des valideurs (`HRP-065`, `HRP-081`, `HRP-090`, même
      // arbitrage). Prendre `consulter`, que le rôle Employé implicite
      // accorde à tout le monde, aurait désarmé le filtre de `HRP-028` pour
      // ce type et pour tous ceux qu'on écrira en le recopiant.
      permission: P.POSTES_DEMANDE_VALIDER,
      messageKey: 'notifications.types.postesDemandeAValider',
      variables: ['intitule'],
      resourceType: 'demande_poste',
      courriel: {
        sujet: 'Une demande de poste attend votre décision',
        phrase:
          'Une demande d’ouverture de poste vous est adressée. Son détail n’est pas dans ce message : connectez-vous pour la traiter.',
        action: 'Traiter la demande',
      },
    },
    [NOTIFICATION_TYPES.POSTES_DEMANDE_REFUSEE]: {
      permission: P.POSTES_DEMANDE_CONSULTER,
      messageKey: 'notifications.types.postesDemandeRefusee',
      variables: ['intitule', 'motif'],
      resourceType: 'demande_poste',
      courriel: {
        sujet: 'Votre demande de poste a été traitée',
        phrase:
          'Votre demande d’ouverture de poste a été traitée. La réponse et son explication sont sur la plateforme.',
        action: 'Voir ma demande',
      },
    },
    [NOTIFICATION_TYPES.POSTES_DEMANDE_VALIDEE]: {
      permission: P.POSTES_DEMANDE_CONSULTER,
      messageKey: 'notifications.types.postesDemandeValidee',
      variables: ['intitule'],
      resourceType: 'demande_poste',
      courriel: null,
    },
    [NOTIFICATION_TYPES.POSTES_POSTE_PROPOSE]: {
      // `postes.candidature.soumettre` : le type **désigne la population**
      // de ceux qui peuvent postuler (`HRP-065`, `HRP-081`, `HRP-090`), que
      // le rôle Employé implicite accorde à chacun — c'est bien tout le
      // monde qui peut être invité. Prendre `postes.correspondance.consulter`
      // aurait filtré le destinataire sur le droit de celui qui invite.
      permission: P.POSTES_CANDIDATURE_SOUMETTRE,
      messageKey: 'notifications.types.postesPostePropose',
      variables: ['intitule'],
      resourceType: 'poste_ouvert',
      courriel: {
        sujet: 'Un poste interne pourrait vous intéresser',
        phrase:
          'Les ressources humaines vous signalent une ouverture de poste en interne. Le détail est sur la plateforme ; postuler reste votre décision.',
        action: 'Voir le poste',
      },
    },
    [NOTIFICATION_TYPES.POSTES_CANDIDATURE_RECUE]: {
      permission: P.POSTES_CANDIDATURE_CONSULTER,
      messageKey: 'notifications.types.postesCandidatureRecue',
      variables: ['poste'],
      resourceType: 'candidature',
      courriel: null,
    },
    [NOTIFICATION_TYPES.POSTES_CANDIDATURE_EQUIPE]: {
      /*
       * **`employes.fiche.consulter` et non `postes.candidature.consulter`**
       * (`HRP-046`, `HRP-090`, `HRP-093` : deux publics, deux types).
       *
       * La seconde ouvrirait au manager la **liste** des candidatures de son
       * équipe, c'est-à-dire tout de suite ce que le délai de `CA-5` existe
       * pour différer. La première décrit exactement la population qui a le
       * droit de savoir quelque chose du parcours de cette personne — ses
       * managers et les RH —, et un collègue ne la détient pas.
       */
      permission: P.EMPLOYES_FICHE_CONSULTER,
      messageKey: 'notifications.types.postesCandidatureEquipe',
      variables: ['collaborateur', 'poste'],
      resourceType: 'candidature_equipe',
      /*
       * **Aucun courriel** (`HRP-066`, le type décide) : le manager n'a rien
       * à instruire et rien à ouvrir — un message qui sort de la plateforme
       * pour dire « connectez-vous, il n'y a rien à faire » est du bruit, et
       * le gabarit unique n'a de toute façon aucun champ où ce nom entrerait.
       */
      courriel: null,
    },
    /*
     * `HRP-122` — les deux portes du circuit parlent d'un **lot** et non d'une
     * personne : `beneficiaire` a disparu. Une liste de notifications lue
     * par-dessus l'épaule ne doit pas apprendre qui reçoit une prime (`HRP-046`,
     * `CA-4`, même retenue), et le geste porte de toute façon sur un
     * département entier (`CA-5`). L'identifiant de la ressource est celui
     * d'une prime du lot : c'est lui qui déduplique (`HRP-028`).
     */
    [NOTIFICATION_TYPES.PRIMES_RECOMMANDATION_A_VALIDER]: {
      permission: P.PRIMES_PRIME_VALIDER,
      messageKey: 'notifications.types.primesRecommandationAValider',
      variables: ['campagne', 'departement', 'nombre'],
      resourceType: 'lot_prime',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PRIMES_PRIME_A_APPROUVER]: {
      permission: P.PRIMES_PRIME_APPROUVER,
      messageKey: 'notifications.types.primesPrimeAApprouver',
      variables: ['campagne', 'departement', 'nombre'],
      resourceType: 'lot_prime',
      courriel: null,
    },
    /*
     * Vers le **manager** : c'est lui seul qui peut corriger un montant
     * (`CA-6`). Le motif ne voyage pas — la table des notifications n'a aucune
     * colonne de texte (`HRP-028`) ; il se lit dans l'historique de la prime,
     * sur l'écran où l'on corrige.
     */
    [NOTIFICATION_TYPES.PRIMES_RECOMMANDATION_RENVOYEE]: {
      permission: P.PRIMES_RECOMMANDATION_CREER,
      messageKey: 'notifications.types.primesRecommandationRenvoyee',
      variables: ['campagne', 'nombre'],
      resourceType: 'planification_prime',
      courriel: null,
    },
    /*
     * Vers **celui qui avait validé l'étape précédente** (`CA-4`, « l'acteur
     * concerné ») : l'étape précédant l'approbation est toujours une
     * validation, d'où la permission de cette porte-là.
     */
    [NOTIFICATION_TYPES.PRIMES_LOT_RENVOYE]: {
      permission: P.PRIMES_PRIME_VALIDER,
      messageKey: 'notifications.types.primesLotRenvoye',
      variables: ['campagne', 'departement', 'nombre'],
      resourceType: 'lot_prime',
      courriel: null,
    },
    /*
     * `HRP-123`, `CA-4` — vers la **direction** : la séparation des tâches a
     * écarté tous ceux qui pouvaient trancher. Filtré sur
     * `primes.budget.deroger`, la permission du niveau au-dessus de la
     * Finance (`HRP-119`) : c'est la population qui décide qui d'autre
     * reçoit le droit — le signal ne l'accorde pas, il le demande.
     */
    [NOTIFICATION_TYPES.PRIMES_LOT_ESCALADE]: {
      permission: P.PRIMES_BUDGET_DEROGER,
      messageKey: 'notifications.types.primesLotEscalade',
      variables: ['campagne', 'departement', 'nombre'],
      resourceType: 'lot_prime',
      courriel: null,
    },
    [NOTIFICATION_TYPES.PRIMES_PRIMES_AUTORISEES]: {
      permission: P.PRIMES_RECOMMANDATION_CREER,
      messageKey: 'notifications.types.primesPrimesAutorisees',
      variables: ['campagne', 'nombre'],
      resourceType: 'planification_prime',
      courriel: null,
    },
    [NOTIFICATION_TYPES.EMPLOYES_DOCUMENT_EXPIRE]: {
      permission: P.EMPLOYES_DOCUMENT_CONSULTER,
      messageKey: 'notifications.types.employesDocumentExpire',
      variables: ['employe', 'document', 'jours'],
      resourceType: 'document_employe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.MOI_DOCUMENT_EXPIRE]: {
      permission: P.MOI_DOCUMENT_CONSULTER,
      // Ni titre ni catégorie : le lien mène au document, le texte n'en dit
      // rien (`CA-4`).
      messageKey: 'notifications.types.moiDocumentExpire',
      variables: ['jours'],
      resourceType: 'document_employe',
      courriel: null,
    },
    [NOTIFICATION_TYPES.EMPLOYES_CHECKLIST_TACHE_EN_RETARD]: {
      permission: P.EMPLOYES_CHECKLIST_COCHER,
      messageKey: 'notifications.types.employesChecklistTacheEnRetard',
      // Ni dossier ni personne : le destinataire est le responsable, la
      // tâche est la sienne, et le lien mène au dossier. Nommer l'employé
      // concerné dans une liste de notifications en dirait plus que
      // nécessaire (`HRP-028`).
      variables: ['tache', 'jours'],
      resourceType: 'tache_checklist',
      courriel: null,
    },
    [NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_A_APPROUVER]: {
      permission: P.EMPLOYES_CHANGEMENT_APPROUVER,
      messageKey: 'notifications.types.employesChangementAApprouver',
      variables: ['employe'],
      resourceType: 'changement_dossier',
      // Une action en attente : `EXI-SOC-05` la double par courriel, sans
      // rien dire du changement (`HRP-066`).
      courriel: {
        sujet: 'Une modification de dossier attend votre validation',
        phrase:
          'Une modification de dossier attend une validation. Son détail n’est pas dans ce message : connectez-vous pour la traiter.',
        action: 'Voir les modifications',
      },
    },
    [NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_APPROUVE]: {
      permission: P.EMPLOYES_FICHE_MODIFIER,
      messageKey: 'notifications.types.employesChangementApprouve',
      variables: ['employe'],
      resourceType: 'changement_dossier_fiche',
      courriel: null,
    },
    [NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_REJETE]: {
      permission: P.EMPLOYES_FICHE_MODIFIER,
      messageKey: 'notifications.types.employesChangementRejete',
      variables: ['employe', 'motif'],
      resourceType: 'changement_dossier_fiche',
      courriel: null,
    },
    [NOTIFICATION_TYPES.EMPLOYES_CHECKLIST_TERMINEE]: {
      permission: P.EMPLOYES_CHECKLIST_CONSULTER,
      messageKey: 'notifications.types.employesChecklistTerminee',
      // Aucune variable : « une checklist est terminée » suffit à faire
      // cliquer, et le lien dit laquelle. La même règle que le rappel de
      // document destiné à l'employé (`HRP-046`, CA-4).
      variables: [],
      resourceType: 'checklist',
      courriel: null,
    },
    [NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI]: {
      permission: P.RAPPORTS_RH_CONSULTER,
      messageKey: 'notifications.types.rapportsPlanificationEnvoi',
      variables: ['rapport'],
      resourceType: 'envoi_rapport',
      // Le gabarit unique (`HRP-066`) : aucune donnée, un lien. C'est le lien
      // qui est le rapport — la pièce jointe, quand l'entreprise l'autorise,
      // est ajoutée par le service, jamais par le type.
      courriel: {
        sujet: 'Votre rapport planifié est disponible',
        phrase:
          'Un rapport que vous recevez régulièrement vient d’être préparé. Il se consulte sur la plateforme, avec vos droits.',
        action: 'Ouvrir le rapport',
      },
    },
    [NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI_EQUIPE]: {
      permission: P.RAPPORTS_EQUIPE_CONSULTER,
      messageKey: 'notifications.types.rapportsPlanificationEnvoi',
      variables: ['rapport'],
      resourceType: 'envoi_rapport',
      // Le gabarit unique (`HRP-066`) : aucune donnée, un lien. C'est le lien
      // qui est le rapport — la pièce jointe, quand l'entreprise l'autorise,
      // est ajoutée par le service, jamais par le type.
      courriel: {
        sujet: 'Votre rapport planifié est disponible',
        phrase:
          'Un rapport que vous recevez régulièrement vient d’être préparé. Il se consulte sur la plateforme, avec vos droits.',
        action: 'Ouvrir le rapport',
      },
    },
    [NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_DESTINATAIRES_ECARTES]: {
      permission: P.RAPPORTS_PLANIFICATION_GERER,
      messageKey: 'notifications.types.rapportsPlanificationDestinatairesEcartes',
      // Un nombre, pas des noms : « qui a perdu quel droit » se lit sur
      // l'écran des planifications, pas dans une liste de notifications.
      variables: ['rapport', 'nombre'],
      resourceType: 'planification_rapport',
      courriel: null,
    },
    [NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ECHEC]: {
      permission: P.RAPPORTS_PLANIFICATION_GERER,
      messageKey: 'notifications.types.rapportsPlanificationEchec',
      variables: ['rapport', 'definitif'],
      resourceType: 'planification_rapport',
      courriel: null,
    },
    [NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_SUSPENDUE]: {
      permission: P.RAPPORTS_PLANIFICATION_GERER,
      messageKey: 'notifications.types.rapportsPlanificationSuspendue',
      variables: ['rapport', 'createur'],
      resourceType: 'planification_rapport',
      courriel: null,
    },
    [NOTIFICATION_TYPES.INTEGRATIONS_JETON_LIMITE]: {
      permission: P.ADMINISTRATION_INTEGRATION_GERER,
      messageKey: 'notifications.types.integrationsJetonLimite',
      // Le nom donné au jeton, choisi par l'administrateur : ni sa valeur ni
      // ce qu'il a lu.
      variables: ['jeton'],
      resourceType: 'jeton_service',
      // Par courriel aussi : un jeton qui s'emballe la nuit n'attend pas
      // qu'on ouvre la plateforme le lendemain.
      courriel: {
        sujet: 'Un jeton de service a dépassé sa limite d’appels',
        phrase:
          'Un jeton de service de votre entreprise a dépassé le nombre d’appels autorisé ; ses appels sont refusés jusqu’à la fin de la fenêtre. Vérifiez son usage et révoquez-le s’il n’est pas attendu.',
        action: 'Voir les jetons de service',
      },
    },
    [NOTIFICATION_TYPES.COMPETENCES_EXTRACTION_EMPLOYE]: {
      // Détenue par tout le monde en portée `propre` : c'est la personne
      // elle-même que l'on informe, et c'est ce droit qui lui ouvre la page.
      permission: P.EMPLOYES_COMPETENCE_CONSULTER,
      messageKey: 'notifications.types.competencesExtractionEmploye',
      variables: ['document'],
      resourceType: 'mes_competences',
      // Par courriel aussi : quelqu'un qui n'ouvre pas la plateforme doit
      // apprendre qu'un document le concernant a été analysé. Le gabarit
      // unique (`HRP-066`) ne porte ni le titre ni ce qui a été trouvé.
      courriel: {
        sujet: 'Une analyse a été réalisée sur l’un de vos documents',
        phrase:
          'Les ressources humaines ont utilisé l’analyse assistée pour proposer des compétences à partir d’un document de votre dossier. Aucune compétence n’est inscrite sans validation par une personne.',
        action: 'Voir mes compétences',
      },
    },
  };

export const ALL_NOTIFICATION_TYPES: readonly NotificationType[] = Object.keys(
  NOTIFICATION_CATALOG,
) as NotificationType[];

/**
 * Clé de traduction affichée quand la ressource visée n'est plus accessible
 * (`CA-5`) : supprimée, archivée, ou sortie du périmètre du destinataire.
 *
 * Une notification n'est pas effacée dans ce cas. L'utilisateur l'a peut-être
 * déjà vue ; la faire disparaître lui laisserait croire qu'il a rêvé.
 */
export const NOTIFICATION_RESSOURCE_INDISPONIBLE = 'notifications.ressourceIndisponible';

export function notificationDefinition(type: NotificationType): NotificationTypeDefinition {
  return NOTIFICATION_CATALOG[type];
}

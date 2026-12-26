import { PERMISSIONS, type Permission } from '@hrp/shared';

/**
 * Libellés français des permissions (HRP-016).
 *
 * Ils vivent côté API parce que c'est l'API qui sert la matrice de
 * `HRP-098` : l'écran affiche ce que le catalogue lui donne, il n'entretient
 * pas une seconde liste qui divergerait au premier ajout de permission.
 *
 * Le type `Record<Permission, string>` est la garantie utile : ajouter une
 * permission au catalogue sans lui écrire de libellé ne compile pas.
 */
export const PERMISSION_LABELS: Record<Permission, string> = {
  [PERMISSIONS.MOI_DOSSIER_CONSULTER]: 'Consulter mon dossier',
  [PERMISSIONS.MOI_EQUIPE_CONSULTER]: 'Consulter mon équipe',
  [PERMISSIONS.MOI_DOCUMENT_CONSULTER]: 'Consulter mes documents',
  [PERMISSIONS.MOI_NOTIFICATIONS_CONSULTER]: 'Consulter mes notifications',
  [PERMISSIONS.MOI_TACHES_CONSULTER]: 'Consulter mes tâches de checklist',
  [PERMISSIONS.MOI_PRIMES_CONSULTER]: 'Consulter mes primes autorisées',

  [PERMISSIONS.ORGANISATION_ORGANIGRAMME_CONSULTER]: 'Consulter l’organigramme',
  [PERMISSIONS.ORGANISATION_ORGANIGRAMME_EXPORTER]: 'Exporter l’organigramme',
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER]: 'Consulter sites, départements et grades',
  [PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER]: 'Configurer sites et départements',

  [PERMISSIONS.EMPLOYES_ANNUAIRE_CONSULTER]: 'Consulter l’annuaire',
  [PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER]: 'Exporter l’annuaire',
  [PERMISSIONS.EMPLOYES_FICHE_CONSULTER]: 'Consulter une fiche employé',
  [PERMISSIONS.EMPLOYES_FICHE_CREER]: 'Créer un employé',
  [PERMISSIONS.EMPLOYES_FICHE_MODIFIER]: 'Modifier une fiche employé',
  [PERMISSIONS.EMPLOYES_FICHE_ARCHIVER]: 'Archiver un employé',
  [PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER]:
    'Approuver un changement de poste, de rattachement ou de manager',
  [PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER]: 'Consulter les checklists d’intégration et de départ',
  [PERMISSIONS.EMPLOYES_CHECKLIST_COCHER]: 'Cocher une tâche de checklist',
  [PERMISSIONS.EMPLOYES_CHECKLIST_CONFIGURER]: 'Configurer les modèles de checklist',
  [PERMISSIONS.EMPLOYES_ACTIONS_CONSULTER]: 'Consulter les actions à traiter aujourd’hui',
  [PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER]: 'Consulter les compétences d’un dossier',
  [PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER]: 'Renseigner et confirmer une compétence',
  [PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER]: 'Tenir le référentiel de compétences',
  [PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE]:
    'Proposer des compétences à partir d’un document (extraction assistée)',
  [PERMISSIONS.EMPLOYES_DONNEES_EXPORTER]: 'Exporter les données personnelles d’une personne',
  [PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER]: 'Anonymiser un dossier parti (irréversible)',
  [PERMISSIONS.EMPLOYES_HISTORIQUE_CONSULTER]: 'Consulter l’historique professionnel',
  [PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER]: 'Consulter un salaire',
  [PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER]: 'Modifier un salaire',
  [PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER]: 'Consulter les documents d’un employé',
  [PERMISSIONS.EMPLOYES_DOCUMENT_EQUIPE_CONSULTER]:
    'Consulter les documents partagés de mon équipe',
  [PERMISSIONS.EMPLOYES_DOCUMENT_DEPOSER]: 'Déposer un document',
  [PERMISSIONS.EMPLOYES_DOCUMENT_SUPPRIMER]: 'Supprimer un document',
  [PERMISSIONS.EMPLOYES_CHAMP_SENSIBLE_CONSULTER]: 'Consulter les champs personnalisés sensibles',
  [PERMISSIONS.EMPLOYES_COORDONNEES_CONSULTER]: 'Consulter les coordonnées personnelles',

  [PERMISSIONS.CONGES_POLITIQUE_CONSULTER]: 'Consulter la politique de congés',
  [PERMISSIONS.CONGES_POLITIQUE_CONFIGURER]: 'Configurer la politique de congés',
  [PERMISSIONS.CONGES_DEMANDE_CONSULTER]: 'Consulter les demandes de congés',
  [PERMISSIONS.CONGES_DEMANDE_SOUMETTRE]: 'Soumettre une demande de congé',
  [PERMISSIONS.CONGES_DEMANDE_ANNULER]: 'Annuler une demande de congé',
  [PERMISSIONS.CONGES_DEMANDE_VALIDER]: 'Valider une demande de congé',
  [PERMISSIONS.CONGES_DELEGATION_GERER]: 'Désigner un remplaçant pour la validation des congés',
  [PERMISSIONS.CONGES_DELEGATION_ADMINISTRER]:
    'Gérer les délégations de validation de l’entreprise',
  [PERMISSIONS.CONGES_SOLDE_CONSULTER]: 'Consulter un solde de congés',
  [PERMISSIONS.CONGES_SOLDE_AJUSTER]: 'Ajuster un solde de congés',
  [PERMISSIONS.CONGES_CALENDRIER_CONSULTER]: 'Consulter le calendrier d’absences',
  [PERMISSIONS.CONGES_CALENDRIER_SUPERVISER]:
    'Consulter les absences de son périmètre, sans les demandes',

  [PERMISSIONS.PERFORMANCE_MODELE_CONSULTER]: 'Consulter une grille d’évaluation',
  [PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER]: 'Configurer une grille d’évaluation',
  [PERMISSIONS.PERFORMANCE_CAMPAGNE_CONSULTER]: 'Consulter une campagne d’évaluation',
  [PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER]: 'Configurer une campagne d’évaluation',
  [PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR]: 'Saisir une évaluation',
  [PERMISSIONS.PERFORMANCE_OBJECTIF_CONSULTER]: 'Consulter les objectifs',
  [PERMISSIONS.PERFORMANCE_OBJECTIF_CREER]: 'Fixer et clore un objectif',
  [PERMISSIONS.PERFORMANCE_OBJECTIF_METTRE_A_JOUR]: 'Mettre à jour l’avancement d’un objectif',
  [PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER]: 'Consulter une évaluation',
  [PERMISSIONS.PERFORMANCE_EVALUATION_FINALISER]: 'Finaliser une évaluation',
  [PERMISSIONS.PERFORMANCE_EVALUATION_ROUVRIR]: 'Rouvrir une évaluation',
  [PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER]: 'Relire toute évaluation',
  [PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER]: 'Valider une évaluation en N+2',
  [PERMISSIONS.PERFORMANCE_CALIBRATION_GERER]: 'Animer une session de calibration',
  [PERMISSIONS.PERFORMANCE_CALIBRATION_PARTICIPER]: 'Participer à une session de calibration',
  [PERMISSIONS.PERFORMANCE_ENTRETIEN_SAISIR]: 'Conduire l’entretien et son plan',
  [PERMISSIONS.PERFORMANCE_ENTRETIEN_CONSULTER]: 'Consulter un entretien',

  [PERMISSIONS.POSTES_DEMANDE_CREER]: 'Demander l’ouverture d’un poste',
  [PERMISSIONS.POSTES_DEMANDE_CONSULTER]: 'Consulter les postes',
  [PERMISSIONS.POSTES_DEMANDE_VALIDER]: 'Valider une demande de poste',
  [PERMISSIONS.POSTES_DEMANDE_GERER]: 'Gérer les demandes de poste',
  [PERMISSIONS.POSTES_BUDGET_CONSULTER]: 'Voir la fourchette budgétaire d’un poste',
  [PERMISSIONS.POSTES_MODELE_CONSULTER]: 'Consulter les modèles de fiches de poste',
  [PERMISSIONS.POSTES_MODELE_CONFIGURER]: 'Configurer les modèles de fiches de poste',
  [PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER]: 'Consulter la correspondance interne d’un poste',
  [PERMISSIONS.POSTES_POLITIQUE_CONSULTER]: 'Consulter la politique de mobilité interne',
  [PERMISSIONS.POSTES_POLITIQUE_CONFIGURER]: 'Configurer la politique de mobilité interne',
  [PERMISSIONS.POSTES_PUBLICATION_CONSULTER]: 'Suivre les publications externes',
  [PERMISSIONS.POSTES_PUBLICATION_CONFIGURER]: 'Publier et clôturer les offres externes',
  [PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE]: 'Postuler à un poste interne',
  [PERMISSIONS.POSTES_CANDIDATURE_CONSULTER]: 'Consulter les candidatures internes',

  [PERMISSIONS.PRIMES_POLITIQUE_CONSULTER]: 'Consulter la politique de primes',
  [PERMISSIONS.PRIMES_POLITIQUE_CONFIGURER]: 'Configurer la politique de primes',
  [PERMISSIONS.PRIMES_BUDGET_CONSULTER]: 'Consulter le suivi des budgets de primes',
  [PERMISSIONS.PRIMES_BUDGET_GERER]: 'Gérer le budget de primes',
  [PERMISSIONS.PRIMES_BUDGET_DEROGER]: 'Accorder une exception au budget de primes',
  [PERMISSIONS.PRIMES_RECOMMANDATION_CREER]: 'Recommander une prime',
  [PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER]: 'Consulter les recommandations de primes',
  [PERMISSIONS.PRIMES_PRIME_VALIDER]: 'Valider une prime (étape RH)',
  [PERMISSIONS.PRIMES_PRIME_APPROUVER]: 'Approuver une prime (étape Finance)',
  [PERMISSIONS.PRIMES_PRIME_EXPORTER]: 'Exporter les primes décidées',
  [PERMISSIONS.PRIMES_PRIME_VERSER]: 'Déclarer le versement d’une prime',

  [PERMISSIONS.RAPPORTS_RH_CONSULTER]: 'Consulter les rapports RH',
  [PERMISSIONS.RAPPORTS_RH_EXPORTER]: 'Exporter les rapports RH',
  [PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER]: 'Consulter les rapports d’équipe',
  [PERMISSIONS.RAPPORTS_PRIMES_CONSULTER]: 'Consulter les rapports de primes',
  [PERMISSIONS.RAPPORTS_PLANIFICATION_GERER]: 'Planifier l’envoi de rapports par courriel',
  [PERMISSIONS.RAPPORTS_COMPOSE_GERER]: 'Enregistrer et partager des rapports composés',

  [PERMISSIONS.ADMINISTRATION_UTILISATEUR_CONSULTER]: 'Consulter les comptes',
  [PERMISSIONS.ADMINISTRATION_UTILISATEUR_CREER]: 'Inviter un compte',
  [PERMISSIONS.ADMINISTRATION_UTILISATEUR_MODIFIER]: 'Modifier un compte',
  [PERMISSIONS.ADMINISTRATION_UTILISATEUR_DESACTIVER]: 'Désactiver un compte',
  [PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER]: 'Consulter les rôles et permissions',
  [PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER]: 'Configurer les rôles et permissions',
  [PERMISSIONS.ADMINISTRATION_ENTREPRISE_CONFIGURER]: 'Configurer l’entreprise',
  [PERMISSIONS.ADMINISTRATION_WORKFLOW_CONSULTER]: 'Consulter les circuits de validation',
  [PERMISSIONS.ADMINISTRATION_WORKFLOW_CONFIGURER]: 'Configurer les circuits de validation',
  [PERMISSIONS.ADMINISTRATION_ABONNEMENT_GERER]: 'Gérer l’abonnement',
  [PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER]:
    'Consulter la rétention et le registre des demandes',
  [PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER]:
    'Régler la rétention et tenir le registre des demandes',
  [PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER]: 'Émettre et révoquer les jetons de service',
  [PERMISSIONS.ADMINISTRATION_PAIE_EXPORTER]: 'Exporter les éléments de paie',
  [PERMISSIONS.ADMINISTRATION_SSO_CONSULTER]: 'Consulter l’authentification unique',
  [PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER]:
    'Configurer l’authentification unique et ses comptes de secours',

  [PERMISSIONS.SECURITE_JOURNAL_CONSULTER]: 'Consulter le journal d’audit',

  [PERMISSIONS.PLATEFORME_ENTREPRISE_CREER]: 'Créer une entreprise cliente (console)',
  [PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE]: 'Suspendre ou réactiver une entreprise',
  [PERMISSIONS.PLATEFORME_ENTREPRISE_ABONNEMENT_GERER]: 'Gérer l’offre d’une entreprise',
  [PERMISSIONS.PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER]:
    'Désigner les administrateurs d’une entreprise',
  [PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE]: 'Consulter les entreprises clientes (console)',
};

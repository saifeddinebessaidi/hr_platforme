import type { CategorieRetention } from '../confidentialite/retention';
import type { CodeSousTraitant } from './sous-traitants';

/**
 * Registre des traitements (`HRP-137`, `CA-5`, `NFR-CMP-01`).
 *
 * Un traitement est une **finalité**, pas un module : la même table
 * `employee` sert la gestion administrative, les congés et l'évaluation, et un
 * registre rangé par table ne dirait pas pourquoi on la tient.
 *
 * **La durée de conservation n'est pas recopiée ici**, elle est citée : chaque
 * traitement nomme les catégories de rétention de `HRP-099`, dont le registre
 * porte traitement, ancrage et durée indicative. Deux tableaux de durées
 * auraient fini par ne pas dire la même chose, et c'est celui du document
 * qu'un client aurait lu.
 *
 * **Un traitement qu'aucune catégorie ne couvre le dit.** `conservation`
 * décrit ce qui se passe aujourd'hui — « conservé avec le dossier, anonymisé
 * avec lui » ou « aucune purge » — plutôt que de laisser croire, par un
 * silence, qu'une durée existe ; le document le range parmi les points
 * ouverts quand `dureeADecider` est vrai — une conservation propre et
 * bornée (« effacé à l'envoi ») n'en est pas un.
 *
 * **Les bases légales sont des propositions.** Elles sont écrites pour être
 * relues par un juriste, par pays cible (`CA-7`), et `VALIDATION_JURIDIQUE`
 * dit qu'elles ne l'ont pas encore été — un registre qui l'affirmerait sans
 * que personne l'ait fait serait la pire ligne du dossier de conformité
 * (`HRP-099`, `DUREES_INDICATIVES`).
 */

export const PERSONNES_CONCERNEES = [
  'SALARIES',
  'ANCIENS_SALARIES',
  'UTILISATEURS_CLIENT',
  'OPERATEURS_EDITEUR',
] as const;

export type PersonnesConcernees = (typeof PERSONNES_CONCERNEES)[number];

export const LIBELLES_PERSONNES: Readonly<Record<PersonnesConcernees, string>> = {
  SALARIES: 'Salariés en poste et en préavis',
  ANCIENS_SALARIES: 'Anciens salariés',
  UTILISATEURS_CLIENT: 'Utilisateurs des entreprises clientes (RH, managers, administrateurs)',
  OPERATEURS_EDITEUR: "Opérateurs de l'éditeur (console plateforme)",
};

export const CODES_TRAITEMENT = [
  'gestion_administrative',
  'documents_employe',
  'gestion_absences',
  'evaluation_performance',
  'objectifs_developpement',
  'mobilite_interne',
  'recommandations_primes',
  'pilotage_reporting',
  'integration_paie',
  'assistance_ia',
  'notifications',
  'authentification_securite',
  'journal_audit',
  'exploitation_plateforme',
] as const;

export type CodeTraitement = (typeof CODES_TRAITEMENT)[number];

export interface Traitement {
  code: CodeTraitement;
  finalite: string;
  personnes: readonly PersonnesConcernees[];
  donnees: string;
  /** Données dont la sensibilité appelle une précaution nommée, ou `null`. */
  sensibles: string | null;
  baseLegaleProposee: string;
  /** Qui y accède, en populations — la matrice des rôles fait foi (`HRP-018`). */
  acces: string;
  retention: readonly CategorieRetention[];
  /**
   * Ce que les catégories ne disent pas : une conservation propre au
   * traitement (« effacé à l'envoi ») ou ce qu'aucune purge ne couvre encore.
   */
  conservation: string | null;
  /** Aucune durée n'est fixée pour une part de ces données : un point ouvert, dit. */
  dureeADecider: boolean;
  sousTraitants: readonly CodeSousTraitant[];
  /** Les tickets qui portent le traitement. */
  tickets: readonly string[];
}

/** Hébergement et base : tout ce qui est persisté passe par eux. */
const SOCLE: readonly CodeSousTraitant[] = ['hebergement_applicatif', 'base_de_donnees'];

export const TRAITEMENTS: Readonly<Record<CodeTraitement, Traitement>> = {
  gestion_administrative: {
    code: 'gestion_administrative',
    finalite:
      'Tenue du dossier du personnel, de la structure (sites, départements, grades), de l’organigramme et de l’historique professionnel',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees:
      'Identité, coordonnées professionnelles et personnelles, poste, rattachements, manager, dates d’entrée et de départ, salaire (table séparée), champs personnalisés',
    sensibles:
      'Salaire et coordonnées personnelles : permissions propres, jamais servis avec la fiche (`HRP-039`, `HRP-040`)',
    baseLegaleProposee: 'Exécution du contrat de travail ; obligations légales de l’employeur',
    acces: 'RH de l’entreprise ; manager pour son équipe ; salarié pour son propre dossier',
    retention: ['dossier_employe'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-036', 'HRP-039', 'HRP-040', 'HRP-043', 'HRP-049'],
  },
  documents_employe: {
    code: 'documents_employe',
    finalite: 'Conservation des documents du salarié et rappels d’expiration',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees: 'Contrats, avenants, attestations, diplômes, pièces d’identité, chiffrés au repos',
    sensibles:
      'Documents `CONFIDENTIEL_RH` fermés au manager ; consultations sensibles tracées (`HRP-045`)',
    baseLegaleProposee: 'Obligations légales de l’employeur ; exécution du contrat de travail',
    acces:
      'RH ; manager pour ce qui lui est explicitement partagé ; salarié pour ce qui lui est destiné',
    retention: ['documents'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: [...SOCLE, 'stockage_fichiers'],
    tickets: ['HRP-044', 'HRP-045', 'HRP-046'],
  },
  gestion_absences: {
    code: 'gestion_absences',
    finalite: 'Demandes de congés, circuits de validation, soldes et calendrier d’équipe',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees: 'Dates et types d’absence, motifs de refus, mouvements de solde, justificatifs',
    sensibles:
      'Un type d’absence peut révéler une donnée de santé : il n’est jamais montré aux collègues (`RG-CON-05`, `HRP-072`)',
    baseLegaleProposee: 'Exécution du contrat de travail ; obligations légales (congés payés)',
    acces: 'Salarié ; valideur désigné ; RH',
    retention: ['conges'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-056', 'HRP-058', 'HRP-060', 'HRP-062', 'HRP-065'],
  },
  evaluation_performance: {
    code: 'evaluation_performance',
    finalite:
      'Campagnes d’évaluation par le manager direct, entretiens, validation N+2 et calibration',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees: 'Notes par critère, commentaires, score, entretien et plan de développement',
    sensibles:
      'Décision individuelle portant sur la personne : seul le manager direct évalue, l’évalué lit sa copie finalisée et peut la commenter (`RG-EVA-01`, `RG-EVA-08`)',
    baseLegaleProposee: 'Intérêt légitime de l’employeur (gestion des compétences), à confirmer',
    acces: 'Évaluateur figé ; RH en supervision ; évalué pour sa copie publiée',
    retention: ['evaluations'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-078', 'HRP-082', 'HRP-086', 'HRP-090', 'HRP-135'],
  },
  objectifs_developpement: {
    code: 'objectifs_developpement',
    finalite: 'Objectifs individuels, jalons et compétences visées',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees: 'Intitulé, critère, avancement, issue déclarée',
    sensibles: null,
    baseLegaleProposee: 'Intérêt légitime de l’employeur, à confirmer',
    acces: 'Salarié ; manager ; RH',
    retention: ['dossier_employe'],
    conservation:
      'Aucune catégorie propre : les objectifs suivent le dossier et ne sont pas purgés séparément',
    dureeADecider: true,
    sousTraitants: SOCLE,
    tickets: ['HRP-126'],
  },
  mobilite_interne: {
    code: 'mobilite_interne',
    finalite:
      'Référentiel de compétences, demandes de poste, correspondance interne explicable et candidatures internes',
    personnes: ['SALARIES'],
    donnees:
      'Compétences et niveaux, candidatures internes, motivation, score de correspondance figé',
    sensibles:
      'Le score est une aide et ne décide pas (`RG-POS-02`) ; aucune donnée de candidat externe (`RG-POS-04`)',
    baseLegaleProposee: 'Intérêt légitime de l’employeur ; démarche volontaire du salarié',
    acces: 'RH détenant la permission sensible de correspondance ; salarié pour ses candidatures',
    retention: ['dossier_employe'],
    conservation:
      'Aucune catégorie propre : compétences et candidatures suivent le dossier ; une candidature close n’est pas purgée séparément',
    dureeADecider: true,
    sousTraitants: SOCLE,
    tickets: ['HRP-105', 'HRP-110', 'HRP-112', 'HRP-115'],
  },
  recommandations_primes: {
    code: 'recommandations_primes',
    finalite:
      'Recommandations de prime, circuit RH → Finance, budgets et déclaration du versement effectué hors plateforme',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees:
      'Score retenu, base éligible, montant suggéré et retenu, justification, date de versement déclarée',
    sensibles: 'Rémunération : nul ne recommande ni ne traite sa propre prime (`RG-PRI-03`)',
    baseLegaleProposee: 'Exécution du contrat de travail ; intérêt légitime, à confirmer',
    acces: 'Manager pour son équipe ; RH ; approbateur Finance',
    retention: [],
    conservation: 'Aucune catégorie de rétention : les recommandations sont conservées sans purge',
    dureeADecider: true,
    sousTraitants: SOCLE,
    tickets: ['HRP-117', 'HRP-120', 'HRP-122', 'HRP-125'],
  },
  pilotage_reporting: {
    code: 'pilotage_reporting',
    finalite: 'Indicateurs RH agrégés, rapports composés et planifiés, exports nominatifs tracés',
    personnes: ['SALARIES', 'ANCIENS_SALARIES'],
    donnees: 'Agrégats sous seuil de ré-identification ; composition nominative pour les seuls RH',
    sensibles:
      'Un groupe de moins de cinq personnes est masqué, total compris (`HRP-095`, `HRP-118`)',
    baseLegaleProposee: 'Intérêt légitime de l’employeur ; obligations légales (index, bilans)',
    acces: 'RH ; manager pour son équipe ; destinataires sous leur propre portée',
    retention: [],
    conservation:
      'Rien n’est stocké hors des exécutions différées, effacées après vingt-quatre heures (`HRP-132`) ; les pièces jointes sont effacées à l’envoi (`HRP-129`)',
    dureeADecider: false,
    sousTraitants: [...SOCLE, 'courriel_transactionnel'],
    tickets: ['HRP-095', 'HRP-097', 'HRP-129', 'HRP-132'],
  },
  integration_paie: {
    code: 'integration_paie',
    finalite: 'Mise à disposition des éléments variables de paie à l’outil choisi par l’entreprise',
    personnes: ['SALARIES'],
    donnees:
      'Matricule, absences prises et restituées, primes autorisées — le matricule est la seule donnée personnelle',
    sensibles: null,
    baseLegaleProposee: 'Exécution du contrat de travail ; obligations légales (paie)',
    acces: 'Jeton de service en lecture seule, choisi et révoqué par l’entreprise',
    retention: [],
    conservation:
      'Rien de propre n’est stocké : l’export se recalcule depuis les registres de congés et de primes (`HRP-134`)',
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-134'],
  },
  assistance_ia: {
    code: 'assistance_ia',
    finalite:
      'Propositions de compétences depuis un document et synthèses de rapports, vérifiées par une personne',
    personnes: ['SALARIES'],
    donnees: 'Texte minimisé d’un document analysable ; agrégats déjà passés au seuil',
    sensibles:
      'Aucune décision automatique : chaque proposition se tranche ligne à ligne (`HRP-130`), aucune synthèse n’est stockée (`HRP-131`)',
    baseLegaleProposee: 'Intérêt légitime, sur activation explicite de l’entreprise',
    acces: 'Responsable RH',
    retention: [],
    conservation:
      'Extraits effacés dès que la proposition est tranchée, ou à trente jours (`HRP-130`)',
    dureeADecider: false,
    sousTraitants: [...SOCLE, 'modele_ia'],
    tickets: ['HRP-130', 'HRP-131'],
  },
  notifications: {
    code: 'notifications',
    finalite: 'Notifications dans la plateforme et courriels transactionnels',
    personnes: ['SALARIES', 'UTILISATEURS_CLIENT'],
    donnees:
      'Destinataire, type, lien vers la ressource — aucune donnée RH dans un courriel (`HRP-066`)',
    sensibles: null,
    baseLegaleProposee: 'Exécution du contrat avec l’entreprise cliente',
    acces: 'Le destinataire',
    retention: [],
    conservation: 'Aucune purge des notifications lues ni de la file de courriels',
    dureeADecider: true,
    sousTraitants: [...SOCLE, 'courriel_transactionnel'],
    tickets: ['HRP-028', 'HRP-029', 'HRP-066'],
  },
  authentification_securite: {
    code: 'authentification_securite',
    finalite:
      'Comptes, sessions, double authentification, authentification unique, limitation de débit',
    personnes: ['UTILISATEURS_CLIENT', 'SALARIES', 'OPERATEURS_EDITEUR'],
    donnees: 'Adresse, empreinte Argon2, sessions, secrets MFA chiffrés, identité fédérée épinglée',
    sensibles: 'Aucun mot de passe transmis ni affiché (`HRP-023`)',
    baseLegaleProposee: 'Exécution du contrat ; obligation de sécurité (art. 32 RGPD)',
    acces: 'Le titulaire ; administrateurs de l’entreprise pour la gestion des comptes',
    retention: ['journaux_techniques'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: [...SOCLE, 'courriel_transactionnel'],
    tickets: ['HRP-013', 'HRP-015', 'HRP-023', 'HRP-133'],
  },
  journal_audit: {
    code: 'journal_audit',
    finalite: 'Traçabilité des actes métier et des accès sensibles',
    personnes: ['UTILISATEURS_CLIENT', 'SALARIES', 'OPERATEURS_EDITEUR'],
    donnees: 'Acteur, action, ressource, avant / après, valeurs sensibles masquées à la lecture',
    sensibles: 'Table en ajout seul, purgée derrière sa seule porte (`HRP-026`, `HRP-099`)',
    baseLegaleProposee: 'Obligation de sécurité ; intérêt légitime (preuve)',
    acces: 'Détenteurs de `securite.journal.consulter` ; auditeur',
    retention: ['journal_audit'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-026', 'HRP-099'],
  },
  exploitation_plateforme: {
    code: 'exploitation_plateforme',
    finalite: 'Console opérateur : création, offre, suspension et hébergement des entreprises',
    personnes: ['OPERATEURS_EDITEUR', 'UTILISATEURS_CLIENT'],
    donnees:
      'Fiche entreprise, compteurs d’usage — l’éditeur n’a aucun accès courant aux données RH (`HRP-022`)',
    sensibles: null,
    baseLegaleProposee: 'Exécution du contrat avec l’entreprise cliente',
    acces: 'Opérateurs de l’éditeur, sous portée plateforme',
    retention: ['journaux_techniques'],
    conservation: null,
    dureeADecider: false,
    sousTraitants: SOCLE,
    tickets: ['HRP-019', 'HRP-021', 'HRP-022', 'HRP-136'],
  },
};

/**
 * Validation juridique des mentions, des conditions et des bases légales
 * (`CA-7`). **Rien n'est validé** tant qu'un juriste, par pays cible, ne l'a
 * pas fait — et c'est la valeur que le document affiche.
 */
export interface ValidationJuridique {
  pays: string;
  par: string;
  le: string;
  portee: string;
}

export const VALIDATIONS_JURIDIQUES: readonly ValidationJuridique[] = [];

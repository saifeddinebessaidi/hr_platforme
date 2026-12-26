import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Controller, Get, Module } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROLES,
  computeEffectiveRights,
  isPlatformPermission,
  platformOperatorRights,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import {
  inventaireDesRoutes,
  routesSansControle,
  urlDe,
  type RouteDeclaree,
} from '../../test/route-inventory';
import { HierarchyService } from './hierarchy.service';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';

/**
 * Suite de sécurité systématique (HRP-032).
 *
 * Ce fichier clôt la phase 1. Les tickets précédents ont **implémenté** les
 * contrôles ; celui-ci les rend non régressables, et c'est une différence de
 * nature : un contrôle écrit une fois protège les endpoints qui existaient ce
 * jour-là, une suite qui énumère protège ceux des cent tickets suivants.
 *
 * Le principe tient en une phrase : **aucune liste d'endpoints n'est écrite à
 * la main**. Les routes sont découvertes dans le graphe de modules de Nest,
 * puis chaque batterie s'applique à toutes. Un endpoint ajouté demain entre
 * donc dans la vérification sans que personne l'y inscrive — et s'il laisse
 * passer quelqu'un, c'est ici que cela se voit.
 *
 * Cinq batteries, une par critère :
 *
 *  • `CA-2` — toute route déclare exactement un contrôle d'accès ;
 *  • `CA-3` — sans session, tout ce qui n'est pas public répond 401 ;
 *  • `CA-4` — un employé de base est refusé partout où il n'a pas le droit ;
 *  • `CA-5` — un opérateur plateforme est refusé sur tout ce qui est RH ;
 *  • `CA-1` — une ressource d'une autre entreprise répond 404, sans fuite.
 *
 * Et un rapport (`CA-6`), écrit à la fin : il donne à lire ce que la suite a
 * réellement couvert, et surtout ce qu'elle n'a **pas** pu couvrir.
 */

// ---------------------------------------------------------------------------
// Exclusions — liste blanche explicite, à revoir à chaque ajout
// ---------------------------------------------------------------------------

/**
 * Routes exclues de la batterie inter-entreprises (`CA-1`).
 *
 * **Uniquement les routes du domaine `plateforme`**, et pour une raison de
 * fond : elles portent sur les entreprises elles-mêmes, pas sur des lignes à
 * l'intérieur d'une entreprise. « L'entreprise B vue depuis l'entreprise A »
 * n'a pas de sens — un opérateur les voit toutes, un compte d'entreprise n'en
 * voit aucune, et c'est `HRP-022` qui l'éprouve. Aucune autre exclusion.
 */
function exclueDuCroisementTenant(route: RouteDeclaree): boolean {
  if (route.permission !== undefined && isPlatformPermission(route.permission)) return true;
  return PARAMETRE_SANS_RESSOURCE.includes(route.nom);
}

/**
 * Routes dont le paramètre **n'est pas un identifiant de ressource**.
 *
 * `/assistant/etapes/:etape` prend un mot d'un vocabulaire clos — `profil`,
 * `structure`… — et non la clé d'une ligne. Il n'existe donc pas d'« étape de
 * l'entreprise B » à viser : la batterie n'aurait rien à éprouver, et
 * l'isolation y passe par la portée tenant de l'écriture, que `HRP-011`
 * couvre déjà.
 *
 * Liste explicite plutôt qu'une heuristique sur le nom du paramètre : une
 * heuristique finirait par exclure une vraie ressource en silence.
 */
const PARAMETRE_SANS_RESSOURCE: readonly string[] = [
  'AssistantController.declarer',
  // `/checklists/modeles/:type` prend `INTEGRATION` ou `DEPART`, et non la
  // clé d'une ligne : il n'existe pas de « modèle de l'entreprise B » à
  // viser, le modèle est résolu depuis le tenant en portée (`HRP-055`).
  'ChecklistController.modele',
  'ChecklistController.definirLeModele',
  // `HRP-095` — `/rapports/indicateurs/:code` prend le **code d'un
  // indicateur** du registre, un vocabulaire clos et commun à toutes les
  // entreprises : il n'existe pas de « turnover de l'entreprise B » à viser.
  // L'isolation y passe par la portée posée sur les dossiers qu'il agrège,
  // que `HRP-011` et `HRP-017` couvrent déjà.
  'RapportsController.un',
  'RapportsEquipeController.un',
  // `HRP-097` — même vocabulaire clos : la composition et l'export d'un
  // indicateur sont désignés par son code, et la population qu'ils lisent
  // est celle que la portée a posée sur les dossiers.
  'RapportsController.composer',
  'RapportsController.exporter',
  'RapportsEquipeController.composer',
];

/**
 * Corps valides, par route.
 *
 * La garde s'exécute avant la validation, mais la **lecture en base** vient
 * après : un corps invalide produirait un 422 et la batterie inter-entreprises
 * ne prouverait rien. Toute route écrivante à paramètre doit figurer ici ; une
 * route absente est signalée comme non couverte plutôt que tenue pour vérifiée.
 */
/**
 * Paramètres d'URL valides, pour les routes **lisantes** qui en exigent.
 *
 * Même raison que `CORPS_VALIDES`, de l'autre côté du verbe : un `GET` dont
 * la requête ne passe pas la validation répond 422 et n'éprouve rien de
 * l'isolation.
 */
const QUERIES_VALIDES: Readonly<Record<string, Record<string, string>>> = {
  // `HRP-059` — le décompte veut un type de congé et deux dates.
  'MonDecompteController.calculer': {
    typeCongeId: '01930000-0000-7000-8000-00000000f00d',
    debut: '2026-01-05',
    fin: '2026-01-09',
  },
  'DecompteEmployeController.calculer': {
    typeCongeId: '01930000-0000-7000-8000-00000000f00d',
    debut: '2026-01-05',
    fin: '2026-01-09',
  },
  // `HRP-095` — un indicateur veut sa période, bornes incluses (`CA-7`).
  'RapportsController.liste': { debut: '2026-01-01', fin: '2026-12-31' },
  'RapportsController.un': { debut: '2026-01-01', fin: '2026-12-31' },
  'RapportsEquipeController.liste': { debut: '2026-01-01', fin: '2026-12-31' },
  'RapportsEquipeController.un': { debut: '2026-01-01', fin: '2026-12-31' },
  // `HRP-097` — la composition et l'export prennent la même période.
  'RapportsController.composer': { debut: '2026-01-01', fin: '2026-12-31' },
  'RapportsController.exporter': { debut: '2026-01-01', fin: '2026-12-31' },
  'RapportsEquipeController.composer': { debut: '2026-01-01', fin: '2026-12-31' },
};

/** Une politique de primes recevable : barème complet, sans trou (`HRP-117`). */
const POLITIQUE_PRIME_VALIDE = {
  nom: 'Prime annuelle',
  population: {
    departementIds: [],
    gradeIds: [],
    siteIds: [],
    ancienneteMinMois: 0,
    statuts: [],
  },
  base: 'MONTANT_FIXE',
  montantFixe: 300_000,
  tauxCible: 1_000,
  typePlafond: 'MONTANT',
  plafond: 100_000,
  tranches: [{ scoreMin: 0, scoreMax: 10_000, multiplicateur: 1_200 }],
};

/** Une définition de rapport composé recevable (`HRP-132`). */
const DEFINITION_RAPPORT_VALIDE = {
  version: 1,
  domaine: 'EMPLOYES',
  indicateurs: ['effectif'],
  dimensions: [],
  granularite: null,
  periode: { debut: '2026-01-01', fin: '2026-12-31' },
  filtres: {},
  visualisation: 'TABLEAU',
};

const UUID_QUELCONQUE = '01930000-0000-7000-8000-00000000c0de';

const CORPS_VALIDES: Readonly<Record<string, object>> = {
  'ChangementsDossierController.rejeter': { motif: 'Motif suffisamment long.' },
  // `HRP-122` à `HRP-135` — chaque geste veut son corps : sans lui, 422, et
  // la batterie n'aurait rien éprouvé de l'isolation.
  'CircuitPrimeController.valider': { etape: 1, decision: 'ACCORDEE' },
  'CircuitPrimeController.approuver': { etape: 1, decision: 'ACCORDEE' },
  'PlanificationPrimeController.saisir': { montantCentimes: null },
  'GestionRapportsComposesController.modifier': {
    nom: 'Rapport',
    definition: DEFINITION_RAPPORT_VALIDE,
  },
  'GestionRapportsComposesController.partager': { destinataires: [] },
  'PlanificationsController.modifier': {
    indicateur: 'effectif',
    periodicite: 'MENSUELLE',
    jourExecution: 1,
    destinataires: [UUID_QUELCONQUE],
  },
  'PlanificationsController.changerEtat': { active: false },
  'ObjectifsController.modifier': { intitule: 'Objectif' },
  'ObjectifsController.ajouterJalon': { libelle: 'Jalon', echeance: '2027-03-31' },
  'ObjectifsController.modifierJalon': { libelle: 'Jalon' },
  'ObjectifsController.statutJalon': { statut: 'ATTEINT' },
  'ObjectifsController.mettreAJour': { avancement: 50 },
  'ObjectifsController.cloturer': { issue: 'ATTEINT' },
  'ValidationsEvaluationController.decider': { decision: 'VALIDER' },
  'CalibrationController.inclure': { evaluationId: UUID_QUELCONQUE },
  'ObjectifsController.creer': {
    intitule: 'Objectif',
    critereReussite: 'Critère de réussite mesurable.',
    echeance: '2027-06-30',
  },
  'VersementPrimeController.confirmer': { dateVersement: '2026-06-30' },
  'VersementPrimeController.annuler': { motif: 'Versement déclaré par erreur.' },
  'ExtractionCompetencesController.lancer': { documentId: UUID_QUELCONQUE },
  'ExtractionCompetencesController.decider': { decision: 'REJETER' },
  'CalibrationController.ajuster': {
    evaluationId: UUID_QUELCONQUE,
    scoreCentiemes: 400,
    justification: 'Ajustement décidé en session de calibration.',
  },
  // `HRP-077` — la duplication exige un nom : sans lui, 422, et la batterie
  // n'aurait rien éprouvé de l'isolation.
  // `HRP-105` — fusionner veut l'identifiant de l'absorbée, enregistrer une
  // compétence et un niveau : sans eux, 422, et la batterie n'aurait rien
  // éprouvé de l'isolation.
  'CompetencesController.fusionner': { absorbeeId: '01930000-0000-7000-8000-00000000c0de' },
  'CompetencesController.enregistrer': {
    competenceId: '01930000-0000-7000-8000-00000000c0de',
    niveau: 2,
  },
  'CompetencesController.declarer': {
    competenceId: '01930000-0000-7000-8000-00000000c0de',
    niveau: 2,
  },
  // `HRP-106` — refuser et clore exigent un motif, la modification le corps
  // complet : sans eux, 422, et la batterie n'aurait rien éprouvé de
  // l'isolation.
  'DemandesPosteController.refuser': { motif: 'Motif suffisamment long.' },
  'DemandesPosteController.clore': { motif: 'Motif suffisamment long.' },
  // `HRP-115` — le mode est déclaré, jamais inféré : un corps vide n'est
  // plus valide sur `pourvoir`.
  'DemandesPosteController.pourvoir': { mode: 'EXTERNE' },
  // `HRP-117` — le jeu s'envoie en entier, barème compris, et le barème doit
  // couvrir `[0, 10000]` sans recouvrement : un corps vide est refusé bien
  // avant la question du périmètre.
  'PolitiquesPrimeController.modifier': POLITIQUE_PRIME_VALIDE,
  'PolitiquesPrimeController.versionner': POLITIQUE_PRIME_VALIDE,
  'PolitiquesPrimeController.creer': POLITIQUE_PRIME_VALIDE,
  'PolitiquesPrimeController.dupliquer': { nom: 'Copie de la politique' },
  // `HRP-119` — réviser exige un motif, l'exception une justification de
  // vingt caractères : sans eux, 422, et la batterie n'aurait rien éprouvé
  // de l'isolation.
  'BudgetsPrimeController.allouer': {
    departementId: '01930000-0000-7000-8000-00000000c0de',
    exercice: 2026,
    montantCentimes: 1_000_000,
    consolidation: 'PROPRE',
    motif: 'Enveloppe votée en comité.',
  },
  'BudgetsPrimeController.reviser': {
    montantCentimes: 1_000_000,
    consolidation: 'PROPRE',
    motif: 'Enveloppe revue en comité.',
  },
  'BudgetsPrimeController.demanderException': {
    montantCentimes: 100_000,
    justification: 'Dépassement exceptionnel justifié par la rétention.',
  },
  'BudgetsPrimeController.trancherException': { statut: 'REFUSEE' },
  'PolitiquesPrimeController.changerStatut': { statut: 'ARCHIVEE' },
  // `HRP-120` — la création prend une campagne et un dossier, la saisie un
  // montant assorti de sa justification (`CA-5`).
  'RecommandationsPrimeController.creer': {
    campagneId: '00000000-0000-4000-8000-000000000020',
    employeId: '00000000-0000-4000-8000-000000000021',
  },
  'RecommandationsPrimeController.modifier': {
    montantCentimes: 240_000,
    justification: 'Montant arrêté au-delà de la suggestion après entretien.',
  },
  'DemandesPosteController.modifier': {
    intitule: 'Poste',
    departementId: '01930000-0000-7000-8000-00000000c0de',
    managerRecruteurId: '01930000-0000-7000-8000-00000000c0de',
    typeContrat: 'CDI',
    motif: 'CREATION',
    competences: [],
  },
  'ModeleEvaluationController.dupliquer': { nom: 'Copie' },
  // `HRP-109` — dupliquer exige un intitulé, modifier le corps complet :
  // sans eux, 422, et la batterie n'aurait rien éprouvé de l'isolation.
  'ModelesPosteController.dupliquer': { intitule: 'Copie de la fiche' },
  'ModelesPosteController.modifier': { intitule: 'Fiche', competences: [] },
  // `HRP-114` — publier exige la plateforme et le lien (`RG-POS-03`),
  // clôturer son issue, prolonger sa date : sans eux, 422, et la batterie
  // n'aurait rien éprouvé de l'isolation.
  'PublicationsController.publier': {
    plateforme: 'Keejob',
    lienOffre: 'https://www.keejob.com/offre/12345',
  },
  'PublicationsController.cloturer': { issue: 'POURVUE' },
  'PublicationsController.prolonger': { clotureLePrevue: '2026-12-31' },
  'UtilisateursController.changerRoles': { roles: [] },
  'UtilisateursController.changerStatut': { statut: 'DISABLED' },
  // La validation passe avant le service : un corps vide répondrait 422, et
  // la batterie n'aurait rien éprouvé de l'isolation (`HRP-034`).
  'SitesController.changerStatut': { statut: 'ARCHIVED' },
  'DepartementsController.changerStatut': { statut: 'ARCHIVED' },
  'EquipesController.changerStatut': { statut: 'ARCHIVED' },
  'EquipesController.renommer': { nom: 'Équipe renommée' },
  'RolesRhController.changerStatut': { statut: 'ARCHIVED' },
  'RolesRhController.renommer': { nom: 'Rôle renommé' },
  'GradesController.changerStatut': { statut: 'ARCHIVED' },
  // `HRP-039` — le salaire se pose en entier : un corps vide répondrait 422
  // avant que l'isolation n'ait été éprouvée.
  'EmployesController.definirSalaire': { montant: '1000.00', devise: 'TND', effetAu: '2026-01-01' },
  // `HRP-043` — une correction se motive : un corps vide répondrait 422 avant
  // que l'isolation n'ait été éprouvée.
  'EmployesController.corrigerHistorique': { motif: 'erreur de saisie' },
  // `HRP-055` — cocher demande un état : un corps vide répondrait 422 avant
  // que l'isolation n'ait été éprouvée.
  'ChecklistController.cocher': { faite: true },
  // `HRP-057` — un statut, une liste de jours, une année : un corps vide
  // répondrait 422 avant que l'isolation n'ait été éprouvée.
  'TypesCongeController.changerStatut': { statut: 'ARCHIVED' },
  'CalendriersFeriesController.changerStatut': { statut: 'ARCHIVED' },
  'CalendriersFeriesController.definirLesJours': { jours: [] },
  'CalendriersFeriesController.importer': { annee: 2026 },
  // `HRP-098` — la matrice s'envoie en entier : un corps vide répondrait 422
  // avant que l'isolation n'ait été éprouvée, et la duplication exige un code.
  'RolesController.apercu': { permissions: [] },
  'RolesController.modifier': { permissions: [] },
  'RolesController.dupliquer': { code: 'copie_rh', libelle: 'Copie RH' },
  // `HRP-099` — fermer une demande exige un traitement d'au moins dix
  // caractères : un corps vide répondrait 422 avant que l'isolation n'ait
  // été éprouvée, et l'anonymisation exige la confirmation du matricule.
  'ConfidentialiteController.traiter': {
    statut: 'TRAITEE',
    traitement: 'traitement de la batterie de sécurité',
  },
  'DonneesEmployeController.anonymiser': { confirmation: 'E-000' },
  // `HRP-062` — refuser et annuler exigent un motif d'au moins dix
  // caractères : un corps vide répondrait 422 avant que l'isolation n'ait
  // été éprouvée.
  'DemandesCongeController.refuser': { motif: 'motif de refus de la batterie' },
  'DemandesCongeController.annuler': { motif: 'motif d’annulation de la batterie' },
  // `HRP-082` — la version optimiste est exigée des deux écritures : un corps
  // vide répondrait 422 avant que l'isolation n'ait été éprouvée.
  'EvaluationController.enregistrer': { version: 0 },
  'EvaluationController.soumettre': { version: 0 },
  // `HRP-087` — une réouverture se motive, en vingt caractères : un corps
  // vide répondrait 422 avant que l'isolation n'ait été éprouvée.
  'EvaluationController.rouvrir': { motif: 'motif de réouverture de la batterie' },
  // `HRP-088` — dix caractères au moins, sinon 422 avant toute lecture.
  'EvaluationController.annoter': { contenu: 'note complémentaire de la batterie' },
  'EvaluationController.enregistrerEntretien': {
    tenuLe: '2028-02-03',
    notes: 'notes d’entretien de la batterie',
  },
  'EvaluationController.ajouterAction': {
    libelle: 'action convenue de la batterie',
    responsableId: '01999999-9999-7999-8999-999999999999',
    echeance: '2028-06-30',
  },
  'EvaluationController.avancerAction': { statut: 'EN_COURS' },
  // `HRP-092` — la relance désigne un évaluateur : un corps vide répondrait
  // 422 avant que l'isolation n'ait été éprouvée.
  'CampagneController.relancer': { evaluateurId: '01999999-9999-7999-8999-999999999999' },
  // `HRP-058` — un ajustement se motive : un corps vide répondrait 422 avant
  // que l'isolation n'ait été éprouvée.
  'SoldesEmployeController.ajuster': {
    typeCongeId: '01930000-0000-7000-8000-00000000f00d',
    quantiteDemiJournees: 2,
    motif: 'Reprise du reliquat 2025',
  },
};

/** Identifiant inexistant, pour les batteries qui n'éprouvent pas l'isolation. */
const ID_QUELCONQUE = '01930000-0000-7000-8000-00000000f00d';

// ---------------------------------------------------------------------------
// Témoin — un endpoint sans décorateur, pour éprouver le détecteur lui-même
// ---------------------------------------------------------------------------

/**
 * Contrôleur témoin **non monté** dans l'application.
 *
 * Il sert à vérifier que le détecteur de `CA-2` échoue bien lorsqu'une route
 * ne déclare rien. Sans lui, « aucune route fautive » resterait vrai même si
 * le détecteur était cassé — un garde-fou qui ne détecte plus rien passe au
 * vert, exactement comme un garde-fou qui n'a rien à détecter.
 */
@Controller('cobayes-sans-controle')
class CobayeSansControleController {
  @Get()
  oubli(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ controllers: [CobayeSansControleController] })
class CobayeSansControleModule {}

// ---------------------------------------------------------------------------

interface ResultatBatterie {
  batterie: string;
  route: string;
  verdict: 'vérifié' | 'ignoré' | 'non couvert';
  detail: string;
}

describe('Suite de sécurité systématique', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';

  let routes: RouteDeclaree[];

  /** Compte d'entreprise A détenant les droits d'administration. */
  let cookieAdministrateur: string;
  /** Compte d'entreprise A sans aucun rôle explicite : l'employé de base. */
  let cookieEmploye: string;
  /** Compte sans entreprise : l'opérateur plateforme. */
  let cookieOperateur: string;

  /** Ressources de l'entreprise **B**, visées depuis l'entreprise A (`CA-1`). */
  const ressourcesB = {
    utilisateur: '',
    changementDossier: '',
    invitation: '',
    notification: '',
    site: '',
    equipe: '',
    roleRh: '',
    departement: '',
    grade: '',
    employe: '',
    documentEmploye: '',
    tacheChecklist: '',
    typeConge: '',
    calendrierFeries: '',
    demandeConge: '',
    modeleEvaluation: '',
    campagneEvaluation: '',
    evaluation: '',
    role: '',
    demandeAcces: '',
    competence: '',
    demandePoste: '',
    modelePoste: '',
    posteOuvert: '',
    politiquePrime: '',
    budgetPrime: '',
    exceptionBudget: '',
    recommandationPrime: '',
    delegation: '',
    objectif: '',
    sessionCalibration: '',
    rapportCompose: '',
    executionRapport: '',
    jetonService: '',
    planificationRapport: '',
    propositionCompetence: '',
  };

  const journal: ResultatBatterie[] = [];

  const noter = (
    batterie: string,
    route: RouteDeclaree,
    verdict: ResultatBatterie['verdict'],
    detail: string,
  ): void => {
    journal.push({
      batterie,
      route: `${route.methode.toUpperCase()} ${route.chemin}`,
      verdict,
      detail,
    });
  };

  const appeler = (route: RouteDeclaree, options: { cookie?: string; id?: string } = {}) => {
    const url = `/${API_PREFIX}${urlDe(route, () => options.id ?? ID_QUELCONQUE)}`;
    let appel = request(app.getHttpServer())[route.methode](url);
    if (options.cookie) appel = appel.set('Cookie', options.cookie);
    const query = QUERIES_VALIDES[route.nom];
    if (query !== undefined) appel = appel.query(query);

    return route.methode === 'get' || route.methode === 'delete'
      ? appel
      : appel.send(CORPS_VALIDES[route.nom] ?? {});
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // La hiérarchie réelle exige la table employé (`HRP-033`). Aucune
      // batterie ne touche un modèle porté : toutes s'arrêtent avant.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);

    routes = inventaireDesRoutes(module.get(ModulesContainer), module.get(Reflector));

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());

    const attributions = module.get(RoleAssignmentService);
    const creer = async (email: string, tenantId: string | null) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;

    const administrateur = await creer('admin@a.tn', TENANT_A);
    const employe = await creer('employe@a.tn', TENANT_A);
    const operateur = await creer('ops@hrp.tn', null);
    ressourcesB.utilisateur = await creer('admin@b.tn', TENANT_B);
    // `HRP-127` — une délégation unit deux comptes distincts
    // (`delegation_pas_soi_meme`) : le second est celui-ci.
    const delegataireB = await creer('delegataire@b.tn', TENANT_B);

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(administrateur, ROLES.OWNER);
      await attributions.assignSystemRole(administrateur, ROLES.AUDITOR);
      // Cumul assumé : la batterie `CA-1` n'a de sens que si l'appelant
      // **détient le droit** sur la route visée. Un 404 obtenu faute de
      // permission ne prouverait rien de l'isolation (`HRP-034`).
      await attributions.assignSystemRole(administrateur, ROLES.TENANT_ADMIN);

      // Le salaire n'est accordé par **aucun** rôle système (`HRP-018`) :
      // c'est une autorisation nominative. Posé ici parce que la batterie
      // `CA-1` n'éprouve l'isolation que sur des routes dont l'appelant
      // détient le droit — sans cela, `/employes/:id/salaire` répondrait 403
      // et ne dirait rien de l'entreprise à qui appartient le dossier.
      const roleAdmin = await prisma.db.role.findFirst({ where: { code: ROLES.TENANT_ADMIN } });
      for (const permission of [
        PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
        PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER,
        // L'historique professionnel est confié aux rôles RH et au manager
        // (`HRP-043`), pas à l'administrateur : même raison que le salaire,
        // la batterie n'éprouve l'isolation que sur un droit détenu.
        PERMISSIONS.EMPLOYES_HISTORIQUE_CONSULTER,
        // Les documents employés sont confiés aux rôles RH (`HRP-045`), pas à
        // l'administrateur : même raison que le salaire.
        PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER,
        PERMISSIONS.EMPLOYES_DOCUMENT_DEPOSER,
        PERMISSIONS.EMPLOYES_DOCUMENT_SUPPRIMER,
        // Même raison : l'ajustement de solde (`HRP-058`) n'est accordé qu'aux
        // rôles RH, et sans lui la route répondrait 403 sans rien dire de
        // l'entreprise à qui appartient le dossier visé.
        PERMISSIONS.CONGES_SOLDE_AJUSTER,
        // Valider une demande (`HRP-062`) est confié au manager et aux rôles
        // RH, pas à l'administrateur : même raison encore, un 403 ne dirait
        // rien de l'entreprise à qui appartient la demande visée.
        PERMISSIONS.CONGES_DEMANDE_VALIDER,
        // Saisir une évaluation (`HRP-081`) est le propre du **manager** : la
        // route le déclare pour désigner la population des évaluateurs, et
        // sans ce droit greffé ici la batterie lirait un 403 là où elle veut
        // éprouver un 404.
        PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR,
        // Finaliser (`HRP-086`) est confié aux rôles RH : sans ce droit
        // greffé ici, la batterie lirait un 403 là où elle veut éprouver un
        // 404 — même raison que la ligne ci-dessus.
        PERMISSIONS.PERFORMANCE_EVALUATION_FINALISER,
        // Rouvrir (`HRP-087`) est confié au seul responsable RH, et avec lui
        // la lecture de l'historique des corrections : même raison encore.
        PERMISSIONS.PERFORMANCE_EVALUATION_ROUVRIR,
        // Relire toute évaluation (`HRP-089`) est confié au seul responsable
        // RH — c'est la population qui contrôle, et le manager n'en est pas :
        // même raison encore, un 403 ne dirait rien de l'entreprise à qui
        // appartient l'évaluation visée.
        PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER,
        // Conduire l'entretien (`HRP-091`) est le propre du **manager**, qui
        // mène la conversation : même raison encore, un 403 ne dirait rien
        // de l'entreprise à qui appartient l'évaluation visée.
        PERMISSIONS.PERFORMANCE_ENTRETIEN_SAISIR,
        // Exporter les données d'une personne et anonymiser son dossier
        // (`HRP-099`) sont confiés aux rôles RH : c'est le responsable RH qui
        // tient le dossier du personnel, l'administrateur règle les durées.
        // Greffés ici pour la même raison que les lignes ci-dessus — sans le
        // droit, la batterie lirait un 403 là où elle veut éprouver un 404.
        PERMISSIONS.EMPLOYES_DONNEES_EXPORTER,
        PERMISSIONS.EMPLOYES_DONNEES_ANONYMISER,
        // Tenir le référentiel de compétences (`HRP-105`) est confié au seul
        // responsable RH — une fusion réécrit les associations de tout le
        // monde : même raison encore, sans ce droit greffé ici la batterie
        // lirait un 403 là où elle veut éprouver un 404.
        PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER,
        PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER,
        // Demander, valider et gérer un poste (`HRP-106`) sont trois
        // populations distinctes — manager, valideur, RH — et l'administrateur
        // n'en est aucune. Greffées ici pour la même raison : sans elles, la
        // batterie lirait un 403 là où elle veut éprouver un 404.
        PERMISSIONS.POSTES_DEMANDE_CREER,
        PERMISSIONS.POSTES_DEMANDE_VALIDER,
        PERMISSIONS.POSTES_DEMANDE_GERER,
        // Le catalogue de fiches de poste (`HRP-109`) est tenu par les rôles
        // RH, et la correspondance interne (`HRP-111`) a sa permission
        // sensible à elle : l'administrateur n'en détient aucune. Greffées
        // ici pour la même raison que tout ce qui précède — sans elles, la
        // batterie lirait un 403 là où elle veut éprouver un 404.
        PERMISSIONS.POSTES_MODELE_CONSULTER,
        PERMISSIONS.POSTES_MODELE_CONFIGURER,
        PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER,
        // Postuler (`HRP-112`) est le propre du salarié : les routes de
        // `/moi/postes/` le déclarent pour désigner cette population, et
        // elles prennent un identifiant de **poste** — c'est son isolation
        // qu'on vient éprouver ici.
        PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE,
        // Allouer et réviser une enveloppe (`HRP-119`) est le propre de
        // l'**approbateur Finance**, qui est une autre population que
        // l'administrateur (`CA-4`) : greffée ici pour la même raison que
        // tout ce qui précède — sans elle, la batterie lirait un 403 là où
        // elle veut éprouver un 404 sur le budget d'une autre entreprise.
        PERMISSIONS.PRIMES_BUDGET_GERER,
        // Recommander une prime (`HRP-120`) est le propre du **manager** :
        // greffée ici pour la même raison — la batterie veut un 404 sur la
        // recommandation d'une autre entreprise, pas un 403 sur le droit.
        PERMISSIONS.PRIMES_RECOMMANDATION_CREER,
        // `HRP-122` à `HRP-135` — portes du circuit des primes, délégation,
        // générateur et planification de rapports, jetons de service,
        // objectifs, validation N+2 et calibration : chacune désigne une
        // population que l'administrateur n'est pas. Greffées pour la même
        // raison que tout ce qui précède — un 403 sur le droit ne prouverait
        // rien de l'isolation. Celles qu'un rôle système de l'administrateur
        // porte déjà sont écartées plus bas.
        PERMISSIONS.PRIMES_PRIME_VALIDER,
        PERMISSIONS.PRIMES_PRIME_APPROUVER,
        PERMISSIONS.CONGES_DELEGATION_GERER,
        PERMISSIONS.CONGES_DELEGATION_ADMINISTRER,
        PERMISSIONS.RAPPORTS_RH_CONSULTER,
        PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER,
        PERMISSIONS.RAPPORTS_RH_EXPORTER,
        PERMISSIONS.RAPPORTS_COMPOSE_GERER,
        PERMISSIONS.RAPPORTS_PLANIFICATION_GERER,
        PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER,
        PERMISSIONS.PERFORMANCE_OBJECTIF_CREER,
        PERMISSIONS.PERFORMANCE_OBJECTIF_METTRE_A_JOUR,
        PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER,
        PERMISSIONS.PERFORMANCE_CALIBRATION_GERER,
        PERMISSIONS.PERFORMANCE_CALIBRATION_PARTICIPER,
        // `HRP-125`, `HRP-130` — le constat d'un versement et l'extraction
        // assistée : deux populations à part, même raison.
        PERMISSIONS.PRIMES_PRIME_VERSER,
        PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE,
      ]) {
        await prisma.db.rolePermission.createMany({
          data: [{ tenantId: TENANT_A, roleId: roleAdmin!.id, permissionCode: permission }],
          skipDuplicates: true,
        });
      }

      // `HRP-130` — l'extraction est **désactivée par défaut** et la
      // politique se lit avant le dossier : sans l'activer, la route
      // répondrait 409 pour toute entreprise, ce qui ne fuit rien mais
      // n'éprouve rien non plus. Activée ici pour atteindre le dossier visé.
      await prisma.db.tenant.update({
        where: { id: TENANT_A },
        data: {
          skillExtractionEnabled: true,
          skillExtractionProvider: 'LOCAL_LEXICAL',
          skillExtractionAcceptedAt: new Date(),
        },
      });
    });
    await runWithTenant(TENANT_B, () =>
      attributions.assignSystemRole(ressourcesB.utilisateur, ROLES.OWNER),
    );

    // Les ressources de B que l'entreprise A tentera d'atteindre. Créées
    // directement : ce qui est éprouvé est l'isolation à la lecture, pas le
    // chemin par lequel elles sont nées.
    await runWithTenant(TENANT_B, async () => {
      const invitation = await prisma.db.invitation.create({
        data: {
          tenantId: TENANT_B,
          userId: ressourcesB.utilisateur,
          tokenHash: 'b'.repeat(64),
          expiresAt: new Date(Date.now() + 86_400_000),
        },
        select: { id: true },
      });
      ressourcesB.invitation = invitation.id;

      const notification = await prisma.db.notification.create({
        data: {
          tenantId: TENANT_B,
          recipientUserId: ressourcesB.utilisateur,
          type: 'temoin',
          messageKey: 'temoin',
          resourceType: 'temoin',
        },
        select: { id: true },
      });
      ressourcesB.notification = notification.id;

      // Structure organisationnelle de B (`HRP-033`, `HRP-034`).
      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_B,
          code: 'B-SITE',
          name: 'Site de B',
          country: 'TN',
          city: 'Sfax',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      ressourcesB.site = site.id;

      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_B, code: 'B-DEP', name: 'Département de B' },
        select: { id: true },
      });
      ressourcesB.departement = departement.id;

      const equipe = await prisma.db.team.create({
        data: {
          tenantId: TENANT_B,
          code: 'B-EQU',
          name: 'Équipe de B',
          departmentId: departement.id,
        },
        select: { id: true },
      });
      ressourcesB.equipe = equipe.id;

      const roleRh = await prisma.db.jobRole.create({
        data: { tenantId: TENANT_B, code: 'B-ROLE', name: 'Rôle de B', teamId: equipe.id },
        select: { id: true },
      });
      ressourcesB.roleRh = roleRh.id;

      const grade = await prisma.db.grade.create({
        data: { tenantId: TENANT_B, code: 'B-GRADE', name: 'Grade de B', level: 1 },
        select: { id: true },
      });
      ressourcesB.grade = grade.id;

      // Politique de congés de B (`HRP-056`, `HRP-057`).
      const typeConge = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_B, code: 'B-CP', name: 'Congé payé de B', color: '#2e7d32' },
        select: { id: true },
      });
      ressourcesB.typeConge = typeConge.id;

      const calendrier = await prisma.db.holidayCalendar.create({
        data: { tenantId: TENANT_B, code: 'B-TN', name: 'Calendrier de B', country: 'TN' },
        select: { id: true },
      });
      ressourcesB.calendrierFeries = calendrier.id;

      // Dossier employé de B (`HRP-036`, `HRP-039`). Créé directement : ce
      // qui est éprouvé est l'isolation à la lecture, pas le chemin par
      // lequel il est né.
      const employe = await prisma.db.employee.create({
        data: {
          tenantId: TENANT_B,
          employeeNumber: 'B-001',
          firstName: 'Témoin',
          lastName: 'de B',
          workEmail: 'temoin@b.tn',
          jobTitle: 'Poste de B',
          departmentId: departement.id,
          siteId: site.id,
          status: 'PRE_ONBOARDING',
          hireDate: new Date('2026-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.employe = employe.id;

      // Demande de congé de B (`HRP-060`).
      const demande = await prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          leaveTypeId: typeConge.id,
          startDate: new Date('2026-06-01T00:00:00.000Z'),
          endDate: new Date('2026-06-05T00:00:00.000Z'),
          halfDays: 10,
        },
        select: { id: true },
      });
      ressourcesB.demandeConge = demande.id;

      // Grille d'évaluation de B (`HRP-075`, `HRP-077`).
      const grille = await prisma.db.evaluationTemplate.create({
        data: {
          tenantId: TENANT_B,
          name: 'Grille de B',
          scaleMin: 1,
          scaleMax: 5,
          scaleStep: 'UNIT',
          criteria: {
            create: [{ tenantId: TENANT_B, label: 'Critère de B', weight: 10_000, position: 0 }],
          },
        },
        select: { id: true },
      });
      ressourcesB.modeleEvaluation = grille.id;

      // Campagne d'évaluation de B (`HRP-078`).
      const campagne = await prisma.db.evaluationCampaign.create({
        data: {
          tenantId: TENANT_B,
          name: 'Campagne de B',
          templateId: grille.id,
          periodStart: new Date('2027-01-01T00:00:00.000Z'),
          periodEnd: new Date('2027-12-31T00:00:00.000Z'),
          opensOn: new Date('2028-01-05T00:00:00.000Z'),
          closesOn: new Date('2028-01-31T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.campagneEvaluation = campagne.id;

      // Évaluation de B (`HRP-081`). Son évaluateur est un dossier de B : ce
      // qui est éprouvé est qu'un compte de A ne la trouve pas, et non la
      // relation à l'évaluateur, que `evaluations-endpoints.int.spec.ts`
      // éprouve de son côté.
      // Un second dossier : `evaluation_pas_soi_meme` (`HRP-078`) refuse
      // qu'on s'évalue soi-même, jusque dans une fixture.
      const evaluateurB = await prisma.db.employee.create({
        data: {
          tenantId: TENANT_B,
          employeeNumber: 'B-EVAL',
          firstName: 'Évaluateur',
          lastName: 'de B',
          workEmail: 'evaluateur@b.tn',
          jobTitle: 'Responsable',
          departmentId: departement.id,
          siteId: site.id,
          status: 'ACTIVE',
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });

      const evaluation = await prisma.db.evaluation.create({
        data: {
          tenantId: TENANT_B,
          campaignId: campagne.id,
          employeeId: ressourcesB.employe,
          evaluatorId: evaluateurB.id,
          templateId: grille.id,
        },
        select: { id: true },
      });
      ressourcesB.evaluation = evaluation.id;

      // `HRP-098` — un rôle **personnalisé** de B : un rôle système répondrait
      // 409 avant d'avoir rien prouvé de l'isolation, et c'est 404 qu'on vient
      // vérifier ici.
      const roleB = await prisma.db.role.create({
        data: {
          tenantId: TENANT_B,
          code: 'role_de_b',
          label: 'Rôle de B',
          isSystem: false,
          allowedScopes: ['ENTREPRISE'],
          defaultScope: 'ENTREPRISE',
        },
        select: { id: true },
      });
      ressourcesB.role = roleB.id;

      // Document employé de B (`HRP-045`), et le fichier qu'il porte
      // (`HRP-044`). Créés directement : ce qui est éprouvé est l'isolation à
      // la lecture, pas le chemin par lequel ils sont nés.
      const fichier = await prisma.db.file.create({
        data: {
          tenantId: TENANT_B,
          storageKey: `tenant/${TENANT_B}/employe_document/2026/temoin`,
          originalName: 'contrat.pdf',
          fileType: 'PDF',
          sizeBytes: 10,
          checksum: 'b'.repeat(64),
          domain: 'employe_document',
        },
        select: { id: true },
      });
      const document = await prisma.db.employeeDocument.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          fileId: fichier.id,
          title: 'Contrat de B',
          category: 'CONTRAT',
        },
        select: { id: true },
      });
      ressourcesB.documentEmploye = document.id;

      // Checklist de B et l'une de ses tâches (`HRP-055`).
      const checklist = await prisma.db.checklist.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          type: 'INTEGRATION',
          referenceDate: new Date('2026-01-01T00:00:00.000Z'),
          tasks: {
            create: [
              {
                tenantId: TENANT_B,
                label: 'Tâche de B',
                roleOrigin: ROLES.MANAGER,
                dueDate: new Date('2026-01-01T00:00:00.000Z'),
                position: 0,
              },
            ],
          },
        },
        select: { tasks: { select: { id: true } } },
      });
      ressourcesB.tacheChecklist = checklist.tasks[0]?.id ?? '';

      // Demande d'accès de B (`HRP-099`). Le registre est porté par le
      // dossier qu'il vise : c'est donc l'isolation du dossier qui est
      // éprouvée ici, par le chemin de la demande.
      const demandeAcces = await prisma.db.privacyRequest.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          type: 'ACCES',
          requester: 'Témoin de B',
          receivedOn: new Date('2026-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.demandeAcces = demandeAcces.id;

      // Compétence de B (`HRP-105`). Le référentiel est une entité de
      // l'entreprise : celle d'en face ne doit pas même se laisser archiver,
      // et un 403 dirait qu'elle existe.
      const competence = await prisma.db.skill.create({
        data: {
          tenantId: TENANT_B,
          label: 'Compétence de B',
          labelNormalized: '',
          category: 'TECHNIQUE',
        },
        select: { id: true },
      });
      ressourcesB.competence = competence.id;

      // Demande de poste de B (`HRP-106`). `RG-POS-01` se vérifie d'abord
      // comme une question d'isolation : l'ouvrir depuis A doit répondre
      // **404** — pas 409, qui dirait qu'elle existe et n'est pas validée.
      const demandePoste = await prisma.db.jobRequest.create({
        data: {
          tenantId: TENANT_B,
          title: 'Poste de B',
          departmentId: departement.id,
          hiringManagerId: employe.id,
          contractType: 'CDI',
          reason: 'CREATION',
          currency: 'TND',
        },
        select: { id: true },
      });
      ressourcesB.demandePoste = demandePoste.id;

      // Modèle de fiche de poste de B (`HRP-109`). Le catalogue est une
      // entité de l'entreprise : celui d'en face ne doit ni se lire, ni se
      // versionner, ni se dupliquer depuis A.
      const modelePoste = await prisma.db.jobTemplate.create({
        data: {
          tenantId: TENANT_B,
          title: 'Fiche de B',
          version: 1,
          status: 'BROUILLON',
        },
        select: { id: true },
      });
      ressourcesB.modelePoste = modelePoste.id;

      // Politique de primes de B (`HRP-117`). Elle porte le barème qui
      // traduit une performance en coefficient : la lire depuis A dirait
      // comment une autre entreprise rémunère sa performance.
      const politiquePrime = await prisma.db.bonusPolicy.create({
        data: {
          tenantId: TENANT_B,
          lineageId: randomUUID(),
          version: 1,
          name: 'Politique de B',
          // Pas de valeur par défaut en base sur ces colonnes : les listes
          // vides (« tout le monde », `HRP-117`) s'écrivent explicitement.
          eligibleDepartmentIds: [],
          eligibleGradeIds: [],
          eligibleSiteIds: [],
          eligibleStatuses: [],
          base: 'MONTANT_FIXE',
          fixedAmountCents: 300_000,
          targetRateHundredths: 1_000,
          capKind: 'MONTANT',
          capValue: 100_000,
        },
        select: { id: true },
      });
      ressourcesB.politiquePrime = politiquePrime.id;

      // Budget de primes de B et son exception (`HRP-119`). L'enveloppe d'un
      // département et le montant qu'on a dû dépasser disent ce qu'une autre
      // entreprise consacre à ses primes : la lire depuis A serait exactement
      // la fuite que `RG-SEC-01` ferme.
      const budgetPrime = await prisma.db.bonusBudget.create({
        data: {
          tenantId: TENANT_B,
          departmentId: departement.id,
          fiscalYear: 2026,
          allocatedCents: 5_000_000,
        },
        select: { id: true },
      });
      ressourcesB.budgetPrime = budgetPrime.id;

      const exceptionBudget = await prisma.db.bonusBudgetException.create({
        data: {
          tenantId: TENANT_B,
          budgetId: budgetPrime.id,
          amountCents: 100_000,
          justification: 'Dépassement exceptionnel justifié par la rétention.',
          requestedByUserId: ressourcesB.utilisateur,
        },
        select: { id: true },
      });
      ressourcesB.exceptionBudget = exceptionBudget.id;

      // Recommandation de prime de B (`HRP-120`). Le montant recommandé pour
      // un salarié d'une autre entreprise est de la rémunération : la lire
      // depuis A serait la fuite que `RG-SEC-01` ferme, et son détail de
      // calcul porterait en plus le salaire qui l'a produite.
      const recommandationPrime = await prisma.db.bonusRecommendation.create({
        data: {
          tenantId: TENANT_B,
          campaignId: ressourcesB.campagneEvaluation,
          employeeId: ressourcesB.employe,
          departmentId: departement.id,
          recommenderUserId: ressourcesB.utilisateur,
        },
        select: { id: true },
      });
      ressourcesB.recommandationPrime = recommandationPrime.id;

      // Poste **ouvert** de B (`HRP-112`). Les routes de `/moi/postes/` ne
      // prennent pas d'identifiant d'employé (`HRP-068`) mais bien celui d'un
      // poste : celui d'une autre entreprise doit répondre 404, et non une
      // fiche d'offre.
      const posteOuvert = await prisma.db.jobRequest.create({
        data: {
          tenantId: TENANT_B,
          title: 'Poste ouvert de B',
          departmentId: departement.id,
          hiringManagerId: employe.id,
          contractType: 'CDI',
          reason: 'CREATION',
          currency: 'TND',
        },
        select: { id: true },
      });
      // `HRP-106` : une demande **naît en brouillon** et ne franchit que les
      // transitions de la table, déclencheur compris. On la fait donc
      // avancer pas à pas, comme le produit le fait.
      for (const etape of ['EN_VALIDATION', 'VALIDEE', 'OUVERTE_INTERNE'] as const) {
        await prisma.db.jobRequest.update({
          where: { id: posteOuvert.id },
          data: {
            status: etape,
            // `demande_poste_etape_coherente` : l'étape courante n'existe
            // que pendant la validation.
            currentStepPosition: etape === 'EN_VALIDATION' ? 1 : null,
            ...(etape === 'OUVERTE_INTERNE'
              ? { openedAt: new Date('2026-01-01T00:00:00.000Z') }
              : {}),
          },
        });
      }
      ressourcesB.posteOuvert = posteOuvert.id;

      // `HRP-126` — un objectif de B. Le jalon partage la route de son
      // objectif (`/objectifs/:id/jalons/:jalonId`) : l'objectif d'une autre
      // entreprise répond 404 avant qu'on cherche le jalon.
      const objectif = await prisma.db.objective.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          title: 'Objectif de B',
          successCriterion: 'Critère de réussite de B.',
          dueOn: new Date('2027-06-30T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.objectif = objectif.id;

      // `HRP-127` — une délégation de validation de B.
      const delegation = await prisma.db.delegation.create({
        data: {
          tenantId: TENANT_B,
          delegatorUserId: ressourcesB.utilisateur,
          delegateUserId: delegataireB,
          startsOn: new Date('2027-01-04T00:00:00.000Z'),
          endsOn: new Date('2027-01-15T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.delegation = delegation.id;

      // `HRP-129` — une planification de rapport de B.
      const planification = await prisma.db.reportSchedule.create({
        data: {
          tenantId: TENANT_B,
          indicatorCode: 'effectif',
          periodicity: 'MENSUELLE',
          runDay: 1,
          createdByUserId: ressourcesB.utilisateur,
          startsOn: new Date('2027-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.planificationRapport = planification.id;

      // `HRP-132` — un rapport composé de B et une exécution différée.
      const rapport = await prisma.db.composedReport.create({
        data: {
          tenantId: TENANT_B,
          name: 'Rapport de B',
          definition: DEFINITION_RAPPORT_VALIDE,
          createdByUserId: ressourcesB.utilisateur,
        },
        select: { id: true },
      });
      ressourcesB.rapportCompose = rapport.id;
      const execution = await prisma.db.composedReportRun.create({
        data: {
          tenantId: TENANT_B,
          reportId: rapport.id,
          requestedByUserId: ressourcesB.utilisateur,
          gate: 'RH',
          definition: DEFINITION_RAPPORT_VALIDE,
          estimate: {},
        },
        select: { id: true },
      });
      ressourcesB.executionRapport = execution.id;

      // `HRP-134` — un jeton de service de B.
      const jeton = await prisma.db.serviceToken.create({
        data: {
          tenantId: TENANT_B,
          name: 'Jeton de B',
          tokenHash: 'b'.repeat(64),
          hint: 'hrp_bbbb',
          scopes: ['paie.lecture'],
          expiresAt: new Date('2099-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });
      ressourcesB.jetonService = jeton.id;

      // `HRP-135` — une session de calibration de B.
      const session = await prisma.db.calibrationSession.create({
        data: { tenantId: TENANT_B, campaignId: campagne.id, name: 'Session de B' },
        select: { id: true },
      });
      ressourcesB.sessionCalibration = session.id;

      // Quatre yeux — un changement structurant en attente sur le dossier de B.
      const changement = await prisma.db.employeeChangeRequest.create({
        data: {
          tenantId: TENANT_B,
          employeeId: ressourcesB.employe,
          before: { poste: 'Avant' },
          changes: { poste: 'Après' },
          requestedByUserId: ressourcesB.utilisateur,
        },
        select: { id: true },
      });
      ressourcesB.changementDossier = changement.id;

      // `HRP-130` — une proposition d'extraction de B. Sans elle, la route
      // de décision aurait été visée avec l'identifiant d'une compétence :
      // un 404 sur la mauvaise table ne prouve rien de l'isolation.
      const extraction = await prisma.db.skillExtraction.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          documentTitle: 'Diplôme de B',
          providerCode: 'LOCAL_LEXICAL',
          status: 'TERMINEE',
          charactersSent: 0,
          propositions: {
            create: [
              { tenantId: TENANT_B, rank: 1, detectedLabel: 'Compétence de B', confidence: 50 },
            ],
          },
        },
        select: { propositions: { select: { id: true } } },
      });
      ressourcesB.propositionCompetence = extraction.propositions[0]?.id ?? '';
    });

    const cookie = async (userId: string): Promise<string> =>
      `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

    cookieAdministrateur = await cookie(administrateur);
    cookieEmploye = await cookie(employe);
    cookieOperateur = await cookie(operateur);
  });

  afterAll(async () => {
    ecrireRapport(journal, routes);
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // Garde-fou du garde-fou
  // ---------------------------------------------------------------------------
  it('découvre les routes de l’application', () => {
    // Une suite de sécurité qui ne couvrirait rien passerait au vert sans rien
    // vérifier — exactement la panne que ce ticket existe pour empêcher.
    expect(routes.length).toBeGreaterThan(10);
    expect(routes.map((route) => route.nom)).toContain('AuthController.login');
    expect(routes.some((route) => route.parametres.length > 0)).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // CA-2 — toute route déclare son contrôle d'accès
  // ---------------------------------------------------------------------------
  describe('CA-2 — aucune route sans contrôle déclaré', () => {
    it('ne trouve aucune route fautive dans l’application', () => {
      const fautives = routesSansControle(routes).map((route) => route.nom);
      for (const route of routes) {
        noter('CA-2 — contrôle déclaré', route, 'vérifié', marqueurDe(route));
      }

      expect(fautives).toEqual([]);
    }, 60_000);

    /**
     * Le détecteur lui-même, éprouvé sur un endpoint volontairement nu : sans
     * cela, « aucune route fautive » resterait vrai même s'il était cassé.
     */
    it('nomme la route lorsqu’un endpoint ne déclare rien', async () => {
      const temoin = await Test.createTestingModule({
        imports: [CobayeSansControleModule],
      }).compile();

      const fautives = routesSansControle(
        inventaireDesRoutes(temoin.get(ModulesContainer), temoin.get(Reflector)),
      );

      expect(fautives.map((route) => route.nom)).toEqual(['CobayeSansControleController.oubli']);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — sans session
  // ---------------------------------------------------------------------------
  describe('CA-3 — sans session, tout ce qui n’est pas public répond 401', () => {
    it('refuse chaque route non publique', async () => {
      const ecarts: string[] = [];

      for (const route of routes) {
        if (route.public) {
          // Seule porte de sortie, et elle est figée par
          // `permission-coverage.spec.ts` : en ouvrir une de plus demande de
          // l'écrire noir sur blanc.
          noter('CA-3 — sans session', route, 'ignoré', 'route publique');
          continue;
        }

        const reponse = await appeler(route);
        if (reponse.status !== 401 || reponse.body.code !== ERROR_CODES.UNAUTHENTICATED) {
          ecarts.push(`${route.nom} → ${reponse.status} ${String(reponse.body.code ?? '')}`);
        }
        noter('CA-3 — sans session', route, 'vérifié', `401 attendu, ${reponse.status} reçu`);
      }

      expect(ecarts).toEqual([]);
    }, 60_000);
  });

  // ---------------------------------------------------------------------------
  // CA-4 — un employé de base
  // ---------------------------------------------------------------------------
  describe('CA-4 — un employé de base est refusé là où il n’a pas le droit', () => {
    it('refuse chaque route dont il ne détient pas la permission', async () => {
      // Les droits implicites du rôle Employé, calculés depuis le catalogue :
      // ce qu'un compte sans aucune attribution détient réellement (`HRP-016`).
      const droits = computeEffectiveRights([]);
      const ecarts: string[] = [];

      for (const route of routes) {
        if (route.public || route.permission === undefined) {
          noter('CA-4 — employé de base', route, 'ignoré', marqueurDe(route));
          continue;
        }

        const detenue = droits.has(route.permission);
        const reponse = await appeler(route, { cookie: cookieEmploye });

        if (detenue ? reponse.status === 403 : reponse.status !== 403) {
          ecarts.push(
            `${route.nom} (${route.permission}, ${detenue ? 'détenue' : 'non détenue'}) → ${reponse.status}`,
          );
        }

        noter(
          'CA-4 — employé de base',
          route,
          'vérifié',
          detenue ? 'permission détenue, accès ouvert' : `403 attendu, ${reponse.status} reçu`,
        );
      }

      expect(ecarts).toEqual([]);
    }, 60_000);
  });

  // ---------------------------------------------------------------------------
  // CA-5 — un opérateur plateforme
  // ---------------------------------------------------------------------------
  describe('CA-5 — un opérateur plateforme est refusé sur tout ce qui est RH', () => {
    it('refuse chaque route hors du domaine plateforme', async () => {
      const droits = platformOperatorRights();
      const ecarts: string[] = [];

      for (const route of routes) {
        if (route.public || route.permission === undefined) {
          noter('CA-5 — opérateur plateforme', route, 'ignoré', marqueurDe(route));
          continue;
        }

        const exploitation = isPlatformPermission(route.permission);
        const reponse = await appeler(route, { cookie: cookieOperateur });

        if (exploitation ? reponse.status === 403 : reponse.status !== 403) {
          ecarts.push(`${route.nom} (${route.permission}) → ${reponse.status}`);
        }

        noter(
          'CA-5 — opérateur plateforme',
          route,
          'vérifié',
          exploitation
            ? 'route d’exploitation, accès ouvert'
            : `403 attendu, ${reponse.status} reçu`,
        );
        expect(droits.has(route.permission)).toBe(exploitation);
      }

      expect(ecarts).toEqual([]);
    }, 60_000);
  });

  // ---------------------------------------------------------------------------
  // CA-1 — une ressource d'une autre entreprise
  // ---------------------------------------------------------------------------
  describe('CA-1 — une ressource d’une autre entreprise répond 404', () => {
    /**
     * L'appelant **détient le droit**. C'est tout l'intérêt : un 404 obtenu
     * faute de permission ne prouverait rien sur l'isolation. Ce qui est
     * éprouvé ici, c'est qu'un administrateur en règle, visant une ressource
     * réelle, ne la trouve pas parce qu'elle appartient à quelqu'un d'autre.
     */
    it('refuse chaque route à paramètre, sans dire que la ressource existe', async () => {
      const ecarts: string[] = [];
      const nonCouvertes: string[] = [];

      for (const route of routes) {
        if (route.parametres.length === 0 || route.permission === undefined) {
          noter('CA-1 — autre entreprise', route, 'ignoré', 'aucune ressource désignée');
          continue;
        }

        if (exclueDuCroisementTenant(route)) {
          noter('CA-1 — autre entreprise', route, 'ignoré', 'route d’exploitation (HRP-022)');
          continue;
        }

        const ressource = ressourceVisee(route, ressourcesB);
        if (ressource === null) {
          // Signalé, pas passé sous silence : une route à paramètre que la
          // fixture ne sait pas viser est une route **non vérifiée**, et c'est
          // à la fixture de s'étendre, pas à la suite de fermer les yeux.
          nonCouvertes.push(`${route.nom} (${route.chemin})`);
          noter('CA-1 — autre entreprise', route, 'non couvert', 'ressource non cartographiée');
          continue;
        }

        const reponse = await appeler(route, { cookie: cookieAdministrateur, id: ressource });

        // **404, jamais 403** : un 403 dirait que la ressource existe, et
        // c'est précisément l'information qu'on refuse de donner (`HRP-011`).
        if (reponse.status !== 404 || reponse.body.code !== ERROR_CODES.NOT_FOUND) {
          ecarts.push(`${route.nom} → ${reponse.status} ${String(reponse.body.code ?? '')}`);
        }

        // Aucune fuite : ni l'identifiant visé, ni l'adresse du compte de
        // l'autre entreprise ne doivent reparaître dans la réponse.
        const corps = JSON.stringify(reponse.body);
        expect(corps).not.toContain(ressource);
        expect(corps).not.toContain('admin@b.tn');
        expect(corps).not.toContain(TENANT_B);

        noter('CA-1 — autre entreprise', route, 'vérifié', `404 attendu, ${reponse.status} reçu`);
      }

      expect(nonCouvertes).toEqual([]);
      expect(ecarts).toEqual([]);
    }, 60_000);

    /** Contre-témoin : la même route, sur une ressource de **sa** maison, passe. */
    it('laisse passer la même route sur une ressource de sa propre entreprise', async () => {
      const sienne = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.user.findFirstOrThrow({ where: { email: 'employe@a.tn' }, select: { id: true } }),
      );

      const reponse = await request(app.getHttpServer())
        .patch(`/${API_PREFIX}/utilisateurs/${sienne.id}/statut`)
        .set('Cookie', cookieAdministrateur)
        .send({ statut: 'DISABLED' });

      expect(reponse.status).toBe(200);
    });
  });
});

/** Marqueur d'accès d'une route, en une ligne lisible dans le rapport. */
function marqueurDe(route: RouteDeclaree): string {
  if (route.public) return '@Public()';
  if (route.sessionSeule) return '@SessionRequise()';
  return route.permission ?? route.permissionInconnue ?? 'aucun';
}

/**
 * Identifiant d'entreprise B correspondant au paramètre d'une route.
 *
 * Cartographie par préfixe plutôt que par nom de contrôleur : c'est le chemin
 * qui dit quelle ressource un paramètre désigne, et il est stable quand le
 * contrôleur est renommé. `null` = non cartographiée, donc **non vérifiée**.
 */
function ressourceVisee(
  route: RouteDeclaree,
  ressources: Readonly<Record<string, string>>,
): string | null {
  if (route.chemin.startsWith('/utilisateurs/invitations/'))
    return ressources['invitation'] ?? null;
  if (route.chemin.startsWith('/utilisateurs/')) return ressources['utilisateur'] ?? null;
  if (route.chemin.startsWith('/notifications/')) return ressources['notification'] ?? null;
  if (route.chemin.startsWith('/sites/')) return ressources['site'] ?? null;
  if (route.chemin.startsWith('/departements/')) return ressources['departement'] ?? null;
  if (route.chemin.startsWith('/equipes/')) return ressources['equipe'] ?? null;
  if (route.chemin.startsWith('/roles-rh/')) return ressources['roleRh'] ?? null;
  if (route.chemin.startsWith('/grades/')) return ressources['grade'] ?? null;
  // Avant `/employes/` : la file des changements n'est pas un dossier.
  if (route.chemin.startsWith('/employes/changements/'))
    return ressources['changementDossier'] ?? null;
  if (route.chemin.startsWith('/employes/')) return ressources['employe'] ?? null;
  if (route.chemin.startsWith('/documents/')) return ressources['documentEmploye'] ?? null;
  // `HRP-055` — une tâche de checklist appartient au dossier qu'elle suit.
  if (route.chemin.startsWith('/checklists/taches/')) return ressources['tacheChecklist'] ?? null;
  // `HRP-057` — la politique de congés : types et calendriers de jours fériés.
  if (route.chemin.startsWith('/conges/types/')) return ressources['typeConge'] ?? null;
  // `HRP-060` — une demande de congé.
  if (route.chemin.startsWith('/conges/demandes/')) return ressources['demandeConge'] ?? null;
  if (route.chemin.startsWith('/calendriers-feries/'))
    return ressources['calendrierFeries'] ?? null;
  // `HRP-051` — le chemin hiérarchique vise un dossier employé.
  if (route.chemin.startsWith('/organigramme/chemin/')) return ressources['employe'] ?? null;
  // `HRP-077` — une grille d'évaluation.
  if (route.chemin.startsWith('/performance/modeles/'))
    return ressources['modeleEvaluation'] ?? null;
  // `HRP-078` — une campagne d'évaluation.
  if (route.chemin.startsWith('/performance/campagnes/'))
    return ressources['campagneEvaluation'] ?? null;
  // `HRP-081` — une évaluation.
  if (route.chemin.startsWith('/performance/evaluations/')) return ressources['evaluation'] ?? null;
  // `HRP-094` — l'historique vise un **dossier employé**, pas une
  // évaluation : c'est lui que la portée filtre (`HRP-036`).
  if (route.chemin.startsWith('/performance/historique/')) return ressources['employe'] ?? null;
  // `HRP-090` — l'évalué agit sur **son** évaluation, désignée par son
  // identifiant : celle d'une autre entreprise doit répondre 404 comme les
  // autres, et le dossier de la session y est recoupé en plus.
  if (route.chemin.startsWith('/moi/evaluations/')) return ressources['evaluation'] ?? null;
  // `HRP-098` — un rôle de la matrice.
  if (route.chemin.startsWith('/roles/')) return ressources['role'] ?? null;
  // `HRP-099` — une demande du registre des personnes.
  if (route.chemin.startsWith('/confidentialite/demandes/'))
    return ressources['demandeAcces'] ?? null;
  // `HRP-105` — une compétence du référentiel.
  // `HRP-130` — une proposition d'extraction, avant le référentiel.
  if (route.chemin.startsWith('/competences/propositions/'))
    return ressources['propositionCompetence'] ?? null;
  if (route.chemin.startsWith('/competences/')) return ressources['competence'] ?? null;
  // `HRP-106`, `HRP-114` — une demande d'ouverture de poste, et les offres
  // externes qui vivent sous elle.
  if (route.chemin.startsWith('/postes/demandes/')) return ressources['demandePoste'] ?? null;
  // `HRP-109` — un modèle de fiche de poste.
  if (route.chemin.startsWith('/postes/modeles/')) return ressources['modelePoste'] ?? null;
  // `HRP-112` — un poste ouvert, vu par l'employé. Le paramètre désigne le
  // **poste** et jamais une personne (`HRP-068`).
  if (route.chemin.startsWith('/moi/postes/')) return ressources['posteOuvert'] ?? null;
  // `HRP-117` — une politique de primes, ses versions et ses copies.
  if (route.chemin.startsWith('/primes/politiques/')) return ressources['politiquePrime'] ?? null;
  // `HRP-119` — l'exception **avant** le budget : les deux chemins partagent
  // leur préfixe, et tester le plus large d'abord aurait servi un
  // identifiant de budget à la route des exceptions.
  if (route.chemin.startsWith('/primes/budgets/exceptions/')) {
    return ressources['exceptionBudget'] ?? null;
  }
  if (route.chemin.startsWith('/primes/budgets/')) return ressources['budgetPrime'] ?? null;
  // `HRP-120` — une recommandation de prime et son geste.
  if (route.chemin.startsWith('/primes/recommandations/')) {
    return ressources['recommandationPrime'] ?? null;
  }
  // `HRP-121`, `HRP-122` — la planification et le lot visent une campagne
  // d'évaluation ; le lot porte aussi un département, rempli du même
  // identifiant : la campagne d'une autre entreprise répond 404 d'abord.
  if (route.chemin.startsWith('/primes/campagnes/'))
    return ressources['campagneEvaluation'] ?? null;
  if (route.chemin.startsWith('/primes/circuit/lots/'))
    return ressources['campagneEvaluation'] ?? null;
  // `HRP-126` — un objectif, et ses jalons par lui.
  if (route.chemin.startsWith('/objectifs/')) return ressources['objectif'] ?? null;
  // `HRP-127` — une délégation, de soi ou d'autrui.
  if (route.chemin.startsWith('/conges/delegations/')) return ressources['delegation'] ?? null;
  // `HRP-129` — une planification de rapport.
  if (route.chemin.startsWith('/rapports/planifications/'))
    return ressources['planificationRapport'] ?? null;
  // `HRP-132` — l'exécution différée d'abord, le rapport enregistré ensuite.
  if (
    route.chemin.startsWith('/rapports/composes/executions/') ||
    route.chemin.startsWith('/rapports/equipe/composes/executions/')
  )
    return ressources['executionRapport'] ?? null;
  if (
    route.chemin.startsWith('/rapports/composes/') ||
    route.chemin.startsWith('/rapports/equipe/composes/')
  )
    return ressources['rapportCompose'] ?? null;
  // `HRP-134` — un jeton de service.
  if (route.chemin.startsWith('/administration/jetons-service/'))
    return ressources['jetonService'] ?? null;
  // `HRP-135` — la validation N+2 vise une évaluation, la calibration sa
  // session.
  if (route.chemin.startsWith('/performance/validations/')) return ressources['evaluation'] ?? null;
  if (route.chemin.startsWith('/performance/calibration/'))
    return ressources['sessionCalibration'] ?? null;
  return null;
}

/**
 * Rapport de couverture (`CA-6`).
 *
 * Écrit à chaque exécution, et volontairement en Markdown : il est fait pour
 * être lu dans l'éditeur et comparé d'une version à l'autre. Ce qu'il montre
 * de plus utile n'est pas la liste des réussites mais la colonne « non
 * couvert » — une route qu'aucune batterie n'a su éprouver.
 */
function ecrireRapport(
  journal: readonly ResultatBatterie[],
  routes: readonly RouteDeclaree[],
): void {
  const chemin = join(__dirname, '../../../../docs/SECURITE.md');
  mkdirSync(dirname(chemin), { recursive: true });

  const batteries = [...new Set(journal.map((ligne) => ligne.batterie))].sort();
  const compter = (batterie: string, verdict: string): number =>
    journal.filter((ligne) => ligne.batterie === batterie && ligne.verdict === verdict).length;

  const lignes: string[] = [
    '# Rapport de sécurité — couverture des routes',
    '',
    '> Produit par `apps/api/src/authz/securite.int.spec.ts` (`HRP-032`) à chaque',
    '> exécution de `pnpm verify`. Ne pas modifier à la main.',
    '',
    `**${routes.length} routes** découvertes dans le graphe de modules.`,
    '',
    '## Résultat par batterie',
    '',
    '| Batterie | Vérifiées | Ignorées | Non couvertes |',
    '| --- | ---: | ---: | ---: |',
    ...batteries.map(
      (batterie) =>
        `| ${batterie} | ${compter(batterie, 'vérifié')} | ${compter(batterie, 'ignoré')} | ${compter(batterie, 'non couvert')} |`,
    ),
    '',
    '## Routes couvertes',
    '',
    '| Route | Contrôle déclaré |',
    '| --- | --- |',
    ...routes.map(
      (route) =>
        `| \`${route.methode.toUpperCase()} ${route.chemin}\` | \`${marqueurDe(route)}\` |`,
    ),
    '',
    '## Détail',
    '',
    '| Batterie | Route | Verdict | Détail |',
    '| --- | --- | --- | --- |',
    ...journal.map(
      (ligne) => `| ${ligne.batterie} | \`${ligne.route}\` | ${ligne.verdict} | ${ligne.detail} |`,
    ),
    '',
  ];

  writeFileSync(chemin, lignes.join('\n'), 'utf8');
}

import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLES,
  SYSTEM_ROLES,
  TENANT_SYSTEM_ROLES,
  isPlatformPermission,
  type Permission,
  type Role,
} from './permissions';

/**
 * Jeu de tests **figé** de la matrice des permissions (HRP-018).
 *
 * Chaque rôle y est écrit à la main, permission par permission. C'est
 * volontairement redondant avec `permissions.ts` : un test qui recalculerait
 * la liste depuis la définition ne détecterait aucune dérive, puisqu'il
 * dériverait avec elle. Ici, ajouter une permission à un rôle fait échouer ce
 * fichier — ce qui oblige à l'écrire deux fois, donc à le décider une fois.
 *
 * Source : section `matrice-permissions` de la documentation produit. Les
 * écarts assumés sont justifiés en commentaire dans `permissions.ts`.
 */

const MATRICE_FIGEE: Readonly<Record<Role, readonly string[]>> = {
  // CA-2 — l'exploitant du SaaS n'a aucun droit sur les données RH d'un
  // client. Ses seules permissions sont celles du domaine `plateforme`, qui
  // portent sur l'état d'exploitation des entreprises (HRP-019).
  [ROLES.OPERATOR]: [
    'plateforme.entreprise.abonnement',
    // L'éditeur désigne l'administrateur de son client — il ne lit rien d'autre.
    'plateforme.entreprise.administrateurs',
    'plateforme.entreprise.creer',
    'plateforme.entreprise.lire',
    'plateforme.entreprise.suspendre',
  ],

  [ROLES.OWNER]: [
    'administration.abonnement.gerer',
    // `HRP-099` — les durées de conservation et le registre des demandes
    // sont un paramétrage d'entreprise : l'écran `CFG-PRV-001` est celui de
    // l'administrateur, pas des RH.
    'administration.confidentialite.configurer',
    'administration.confidentialite.consulter',
    'administration.entreprise.configurer',
    'administration.role.configurer',
    'administration.role.consulter',
    'administration.utilisateur.consulter',
    'administration.utilisateur.creer',
    'administration.utilisateur.desactiver',
    'administration.utilisateur.modifier',
    // `HRP-067` — dessiner les circuits de validation est un geste
    // d'administration : l'écran `CFG-WFL-001` est celui de l'admin.
    'administration.workflow.configurer',
    'administration.workflow.consulter',
    // Qui est absent, quand — sans le type ni la demande : l'administration
    // ne valide rien, mais elle doit savoir qui est là.
    'conges.calendrier.superviser',
    'organisation.structure.consulter',
    // `HRP-119`, `CA-4` — déroger à une enveloppe de primes relève du niveau
    // **au-dessus de la Finance**, et c'est le Propriétaire. Il lit le suivi
    // pour la même raison : on ne déroge pas à un chiffre qu'on ne voit pas.
    'primes.budget.consulter',
    'primes.budget.deroger',
    'rapports.rh.consulter',
    // `HRP-133` — l'authentification unique se configure par les comptes de
    // secours, dont le Propriétaire fait toujours partie.
    'administration.sso.consulter',
    'administration.sso.configurer',
    // `HRP-134` — jetons de service et export paie : une intégration sort
    // des données de la plateforme, c'est une décision de direction.
    'administration.integration.gerer',
    'administration.paie.exporter',
  ],

  [ROLES.TENANT_ADMIN]: [
    'administration.confidentialite.configurer',
    'administration.confidentialite.consulter',
    'administration.entreprise.configurer',
    'administration.role.configurer',
    'administration.role.consulter',
    'administration.utilisateur.consulter',
    'administration.utilisateur.creer',
    'administration.utilisateur.desactiver',
    'administration.utilisateur.modifier',
    'administration.workflow.configurer',
    'administration.workflow.consulter',
    'conges.calendrier.consulter',
    'conges.calendrier.superviser',
    'conges.politique.configurer',
    'conges.politique.consulter',
    'employes.changement.approuver',
    'employes.checklist.consulter',
    'employes.fiche.archiver',
    'employes.fiche.consulter',
    'employes.fiche.creer',
    'employes.fiche.modifier',
    'organisation.organigramme.consulter',
    'organisation.organigramme.exporter',
    'organisation.structure.configurer',
    'organisation.structure.consulter',
    'performance.campagne.configurer',
    'performance.campagne.consulter',
    'performance.modele.configurer',
    'performance.modele.consulter',
    'postes.modele.configurer',
    'postes.modele.consulter',
    'postes.politique.configurer',
    'postes.politique.consulter',
    'postes.publication.configurer',
    // `HRP-117` — `consulter` s'ajoute à `configurer` : deux permissions et
    // non une, c'est ce qui rend la lecture seule possible sans la bricoler
    // à l'affichage (`HRP-034`, `HRP-077`, `HRP-109`, `HRP-113`).
    // `HRP-119`, `CA-3` — l'administrateur **lit** le suivi des enveloppes.
    // Il ne les alloue pas (c'est la Finance) et ne déroge pas (`CA-4`).
    'primes.budget.consulter',
    'primes.politique.configurer',
    'primes.politique.consulter',
    'rapports.rh.consulter',
    'rapports.rh.exporter',
    'securite.journal.consulter',
    // `HRP-129`, `HRP-132` — planifier et reprendre un rapport orphelin.
    'rapports.planification.gerer',
    'rapports.compose.gerer',
    // `HRP-133`, `HRP-134` — authentification unique et intégrations.
    'administration.sso.consulter',
    'administration.sso.configurer',
    'administration.integration.gerer',
  ],

  [ROLES.HR_MANAGER]: [
    // `HRP-099` — les RH tiennent le registre des demandes et répondent aux
    // personnes ; l'administrateur règle les durées, les RH les appliquent au
    // quotidien.
    'administration.confidentialite.configurer',
    'administration.confidentialite.consulter',
    // Lecture seule (`HRP-067`) : le responsable RH déroule le circuit tous
    // les jours, il ne le dessine pas.
    'administration.workflow.consulter',
    'conges.calendrier.consulter',
    // `HRP-062`, CA-7 : défaire une absence accordée est un geste RH. Le
    // manager valide, il ne défait pas.
    'conges.demande.annuler',
    'conges.demande.consulter',
    'conges.demande.valider',
    'conges.politique.configurer',
    'conges.politique.consulter',
    'conges.solde.ajuster',
    'conges.solde.consulter',
    // Le centre d'actions « à traiter aujourd'hui » : un écran de pilotage RH.
    'employes.actions.consulter',
    'employes.annuaire.exporter',
    // Changements structurants — quatre yeux : l'administrateur et le
    // responsable RH approuvent ce qu'un autre a demandé.
    'employes.changement.approuver',
    'employes.champ_sensible.consulter',
    'employes.checklist.configurer',
    'employes.competence.configurer',
    'employes.competence.consulter',
    'employes.competence.renseigner',
    'employes.checklist.consulter',
    'employes.coordonnees.consulter',
    'employes.document.consulter',
    'employes.document.deposer',
    'employes.document.supprimer',
    // `HRP-099` — répondre à une demande d'accès et anonymiser un dossier
    // parti sont deux gestes sur **un dossier** : leur portée est celle des
    // dossiers, et ils sont au seul rôle RH.
    'employes.donnees.anonymiser',
    'employes.donnees.exporter',
    'employes.fiche.archiver',
    'employes.fiche.consulter',
    'employes.fiche.creer',
    'employes.fiche.modifier',
    'employes.historique.consulter',
    'organisation.organigramme.consulter',
    'organisation.organigramme.exporter',
    'organisation.structure.consulter',
    'performance.campagne.configurer',
    'performance.campagne.consulter',
    'performance.evaluation.consulter',
    'performance.evaluation.finaliser',
    'performance.evaluation.rouvrir',
    // `HRP-089` — relire n'importe quelle évaluation de l'entreprise avant
    // de l'arrêter. Au seul responsable RH : c'est la population qui
    // contrôle, et la distribution de `CA-2` est l'instrument qui mesure le
    // manager — la lui ouvrir aurait été une autre décision.
    'performance.evaluation.superviser',
    'performance.modele.configurer',
    'performance.modele.consulter',
    'postes.budget.consulter',
    'postes.candidature.consulter',
    'postes.correspondance.consulter',
    'postes.demande.consulter',
    'postes.demande.gerer',
    'postes.demande.valider',
    'postes.modele.configurer',
    'postes.modele.consulter',
    'postes.politique.configurer',
    'postes.politique.consulter',
    // `HRP-114` — publier en externe **est** le geste `ouvrir_externe` :
    // un rôle qui ouvre un poste doit pouvoir déclarer où il est publié,
    // sans quoi `RG-POS-03` lui ferme l'ouverture elle-même.
    'postes.publication.configurer',
    'postes.publication.consulter',
    // `HRP-119`, `CA-3` — « l'écart entre recommandé et budget est
    // l'information que les RH et la Finance attendent en arbitrage » :
    // réserver la lecture à qui alloue aurait fermé l'arbitrage aux RH.
    'primes.budget.consulter',
    'primes.prime.valider',
    'primes.recommandation.consulter',
    'rapports.rh.consulter',
    'rapports.rh.exporter',
    'securite.journal.consulter',
    // `HRP-134` — l'export paie depuis l'écran, sous sa portée.
    'administration.paie.exporter',
    // `HRP-130` — l'extraction assistée, permission sensible au seul
    // responsable RH.
    'employes.competence.extraire',
    // `HRP-127` — sa propre délégation, et celles des autres.
    'conges.delegation.gerer',
    'conges.delegation.administrer',
    // `HRP-135` — valideur N+2 de repli (population RH) et animateur de
    // la calibration.
    'performance.evaluation.valider',
    'performance.calibration.gerer',
    // `HRP-126` — fixer et suivre les objectifs.
    'performance.objectif.consulter',
    'performance.objectif.creer',
    // `HRP-125` — constater le versement et exporter les primes décidées.
    'primes.prime.exporter',
    'primes.prime.verser',
    // `HRP-129`, `HRP-132` — rapports planifiés et composés.
    'rapports.planification.gerer',
    'rapports.compose.gerer',
  ],

  [ROLES.HR_OFFICER]: [
    'conges.calendrier.consulter',
    'conges.demande.consulter',
    'employes.actions.consulter',
    'employes.checklist.consulter',
    'employes.competence.consulter',
    'employes.competence.renseigner',
    'employes.champ_sensible.consulter',
    'employes.coordonnees.consulter',
    'employes.document.consulter',
    'employes.document.deposer',
    'employes.fiche.consulter',
    'employes.fiche.modifier',
    'employes.historique.consulter',
    'organisation.organigramme.consulter',
    'organisation.structure.consulter',
    'postes.candidature.consulter',
    'postes.correspondance.consulter',
    'postes.demande.consulter',
    'postes.demande.gerer',
    'postes.modele.consulter',
    'postes.politique.consulter',
    // `HRP-114` — publier en externe **est** le geste `ouvrir_externe` :
    // un rôle qui ouvre un poste doit pouvoir déclarer où il est publié,
    // sans quoi `RG-POS-03` lui ferme l'ouverture elle-même.
    'postes.publication.configurer',
    'postes.publication.consulter',
    'rapports.rh.consulter',
  ],

  [ROLES.MANAGER]: [
    'conges.calendrier.consulter',
    'conges.demande.consulter',
    'conges.demande.valider',
    'conges.solde.consulter',
    'employes.checklist.consulter',
    'employes.competence.consulter',
    'employes.competence.renseigner',
    'employes.document.equipe_consulter',
    'employes.fiche.consulter',
    'employes.fiche.modifier',
    'employes.historique.consulter',
    'organisation.organigramme.consulter',
    'performance.entretien.saisir',
    'performance.evaluation.consulter',
    'performance.evaluation.saisir',
    'performance.modele.consulter',
    'postes.budget.consulter',
    'postes.demande.consulter',
    'postes.correspondance.consulter',
    'postes.demande.creer',
    'postes.demande.valider',
    'postes.modele.consulter',
    'postes.publication.consulter',
    'primes.recommandation.consulter',
    'primes.recommandation.creer',
    'rapports.equipe.consulter',
    // `HRP-127` — désigner son remplaçant pendant une absence.
    'conges.delegation.gerer',
    // `HRP-135` — valideur N+2 désigné, participant à la calibration.
    'performance.evaluation.valider',
    'performance.calibration.participer',
    // `HRP-126` — fixer les objectifs de son équipe ; renseigner
    // l'avancement est partagé avec l'employé (`CA-3`).
    'performance.objectif.consulter',
    'performance.objectif.creer',
    'performance.objectif.mettre_a_jour',
  ],

  [ROLES.FINANCE_APPROVER]: [
    'primes.budget.consulter',
    'primes.budget.gerer',
    // **Pas `primes.budget.deroger`** (`HRP-119`, `CA-4`) : l'exception est
    // au-dessus de l'approbateur Finance — laissée ici, elle se serait
    // accordée elle-même et `RG-PRI-02` n'aurait rien coûté.
    'primes.prime.approuver',
    'primes.recommandation.consulter',
    'rapports.primes.consulter',
    // `HRP-125` — constater le versement et exporter les primes décidées.
    'primes.prime.exporter',
    'primes.prime.verser',
  ],

  [ROLES.EMPLOYEE]: [
    'conges.calendrier.consulter',
    'conges.demande.annuler',
    'conges.demande.consulter',
    'conges.demande.soumettre',
    'conges.solde.consulter',
    'employes.annuaire.consulter',
    'employes.checklist.cocher',
    'employes.competence.consulter',
    'moi.document.consulter',
    'moi.dossier.consulter',
    'moi.equipe.consulter',
    'moi.notifications.consulter',
    'moi.taches.consulter',
    'organisation.organigramme.consulter',
    // `HRP-091` — la lecture de l'entretien est ouverte à tous ; la
    // relation dit **lequel** (`verdictEntretien`), et un tiers reçoit 404.
    'performance.entretien.consulter',
    'performance.evaluation.consulter',
    // `HRP-112` — **`postes.demande.consulter` a quitté cette liste.** Elle
    // ouvrait au salarié le pilotage des postes (`POS-LST-001`), où sa
    // portée `propre` ne lui montrait presque rien ; le marché interne est
    // un autre écran, et c'est celle-ci qui en désigne la population.
    'postes.candidature.soumettre',
    // `HRP-125` — lire ses primes, si la politique d'entreprise les publie
    // (fermée par défaut) : la forme ferme, pas la permission.
    'moi.primes.consulter',
    // `HRP-126` — lire ses objectifs et renseigner leur avancement, jamais
    // fixer le critère (`CA-8`).
    'performance.objectif.consulter',
    'performance.objectif.mettre_a_jour',
  ],

  [ROLES.AUDITOR]: [
    // `HRP-099` — l'auditeur relit les durées et le registre, il n'y touche
    // pas : c'est le cas d'usage exact de la lecture seule de l'écran.
    'administration.confidentialite.consulter',
    'administration.role.consulter',
    'conges.demande.consulter',
    'conges.politique.consulter',
    'conges.solde.consulter',
    'employes.fiche.consulter',
    'organisation.organigramme.consulter',
    'organisation.structure.consulter',
    'performance.campagne.consulter',
    'postes.demande.consulter',
    'postes.politique.consulter',
    'postes.publication.consulter',
    // `HRP-117` — « quel barème s'appliquait en mars ? » est exactement ce
    // qu'un auditeur vient vérifier devant une recommandation contestée.
    // `HRP-119` — « de combien a-t-on dépassé, et qui l'a autorisé ? » est
    // ce qu'un auditeur vient relire devant une prime contestée.
    'primes.budget.consulter',
    'primes.politique.consulter',
    'primes.recommandation.consulter',
    'rapports.rh.consulter',
    'securite.journal.consulter',
    // `HRP-126` — lecture seule, comme le reste de la performance.
    'performance.objectif.consulter',
  ],
};

const permissionsDe = (code: Role): Permission[] =>
  [...(SYSTEM_ROLES.find((role) => role.code === code)?.permissions ?? [])].sort();

describe('matrice des permissions figée (HRP-018)', () => {
  it.each(Object.keys(MATRICE_FIGEE) as Role[])('%s détient exactement sa liste', (code) => {
    expect(permissionsDe(code)).toEqual([...MATRICE_FIGEE[code]].sort());
  });

  it('couvre tous les rôles du catalogue — aucun rôle n’échappe au gel', () => {
    expect(SYSTEM_ROLES.map((role) => role.code).sort()).toEqual(Object.keys(MATRICE_FIGEE).sort());
  });

  it('provisionne 8 rôles dans une entreprise, le 9ᵉ étant celui de la plateforme (CA-1)', () => {
    expect(TENANT_SYSTEM_ROLES).toHaveLength(8);
    expect(SYSTEM_ROLES).toHaveLength(9);
  });
});

describe('moindre privilège', () => {
  it('n’accorde le salaire à aucun rôle par défaut', () => {
    const avecSalaire = SYSTEM_ROLES.filter((role) =>
      role.permissions.some((permission) => permission.startsWith('employes.salaire.')),
    );

    expect(avecSalaire).toEqual([]);
  });

  it('ne confie l’approbation d’une prime qu’à l’approbateur Finance', () => {
    const approbateurs = SYSTEM_ROLES.filter((role) =>
      role.permissions.includes(PERMISSIONS.PRIMES_PRIME_APPROUVER),
    ).map((role) => role.code);

    expect(approbateurs).toEqual([ROLES.FINANCE_APPROVER]);
  });

  it('ne confie l’approbation d’un changement structurant qu’à l’administrateur et au responsable RH', () => {
    // Le manager **demande** — il détient `employes.fiche.modifier` — et ne
    // tranche pas : demander et appliquer sont deux gestes (quatre yeux).
    const approbateurs = SYSTEM_ROLES.filter((role) =>
      role.permissions.includes(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER),
    ).map((role) => role.code);

    expect(approbateurs.sort()).toEqual([ROLES.HR_MANAGER, ROLES.TENANT_ADMIN].sort());
  });

  it('ne confie les champs personnalisés sensibles qu’aux rôles RH (HRP-035, CA-5)', () => {
    const avecChampsSensibles = SYSTEM_ROLES.filter((role) =>
      role.permissions.includes(PERMISSIONS.EMPLOYES_CHAMP_SENSIBLE_CONSULTER),
    ).map((role) => role.code);

    expect(avecChampsSensibles.sort()).toEqual([ROLES.HR_MANAGER, ROLES.HR_OFFICER].sort());
  });

  it('ne confie le dépôt et la lecture complète des documents qu’aux rôles RH', () => {
    // Le manager reçoit `employes.document.equipe_consulter` (`HRP-045`), qui
    // n'ouvre **que** les documents explicitement partagés et jamais un
    // confidentiel RH. Les autres droits sur les documents — déposer,
    // supprimer, tout lire — restent aux RH.
    const avecDocuments = SYSTEM_ROLES.filter((role) =>
      role.permissions.some(
        (permission) =>
          permission.startsWith('employes.document.') &&
          permission !== PERMISSIONS.EMPLOYES_DOCUMENT_EQUIPE_CONSULTER,
      ),
    ).map((role) => role.code);

    expect(avecDocuments.sort()).toEqual([ROLES.HR_MANAGER, ROLES.HR_OFFICER].sort());
  });
});

describe('garde-fous par rôle', () => {
  it('CA-2 — l’opérateur plateforme ne lit aucune donnée RH cliente', () => {
    // La règle n'est pas « aucune permission » — la console en exige une
    // (HRP-019) — mais « aucune permission hors du domaine plateforme ».
    // Formulée ainsi, elle tient encore quand la console s'étoffera, et
    // échoue toujours si une permission RH s'y glisse.
    const horsPlateforme = permissionsDe(ROLES.OPERATOR).filter(
      (permission) => !isPlatformPermission(permission),
    );

    expect(horsPlateforme).toEqual([]);
  });

  it('CA-2 — aucun rôle d’entreprise ne détient de permission d’exploitation', () => {
    const intrus = TENANT_SYSTEM_ROLES.filter((role) =>
      role.permissions.some((permission) => isPlatformPermission(permission)),
    ).map((role) => role.code);

    expect(intrus).toEqual([]);
  });

  it('CA-3 — le manager n’a ni salaire, ni approbation de prime, ni configuration de campagne', () => {
    const manager = permissionsDe(ROLES.MANAGER);

    expect(manager).not.toContain(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
    expect(manager).not.toContain(PERMISSIONS.PRIMES_PRIME_APPROUVER);
    expect(manager).not.toContain(PERMISSIONS.PERFORMANCE_CAMPAGNE_CONFIGURER);
  });

  it('CA-4 — l’auditeur ne détient que des permissions de lecture', () => {
    const ecritures = permissionsDe(ROLES.AUDITOR).filter(
      (permission) => !permission.endsWith('.consulter'),
    );

    expect(ecritures).toEqual([]);
  });
});

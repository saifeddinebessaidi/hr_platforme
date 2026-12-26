/**
 * La fiche employé : onglets et projection (HRP-040, écran `EMP-PRO-001`).
 *
 * Deux règles, et toutes deux tiennent dans des fonctions pures — elles se
 * vérifient donc cas par cas, sans base et sans requête HTTP :
 *
 *  • **quels onglets cet utilisateur voit-il ?** La réponse est la même
 *    partout : l'écran, pour ne pas montrer un onglet vide, et le serveur,
 *    pour refuser l'appel direct (`CA-2`). Deux listes écrites séparément
 *    divergeraient au premier onglet ajouté.
 *  • **que contient la réponse ?** La projection est appliquée **côté
 *    serveur** : un champ retiré à l'affichage mais présent dans le corps de
 *    la réponse est un champ divulgué — il suffit d'ouvrir l'onglet réseau du
 *    navigateur.
 */

import { PERMISSIONS, type Permission } from '../auth/permissions';
import { CLES_COORDONNEES, CLES_ETAT_CIVIL, type EmployeFiche } from './employe.schema';

// ---------------------------------------------------------------------------
// Onglets — CA-2
// ---------------------------------------------------------------------------

export interface OngletFiche {
  /** Identifiant stable, clé de traduction et ancre d'URL. */
  id: string;
  /**
   * Permission exigée. `null` : l'onglet est ouvert à quiconque peut lire la
   * fiche — c'est le cas du premier, qui *est* la fiche.
   */
  permission: Permission | null;
  /**
   * L'onglet a-t-il un contenu ?
   *
   * Un onglet déclaré mais vide se clique et ne montre rien, ce qui se lit
   * comme une panne. Ils sont tous déclarés ici pour que l'ordre et les
   * permissions soient décidés une fois ; chacun bascule à `true` avec le
   * ticket qui livre son contenu — une ligne à changer, et le test de
   * couverture d'onglets s'en aperçoit.
   */
  livre: boolean;
  /** Ticket qui le livre, pour qu'aucun ne reste oublié à `false`. */
  ticket: string;
}

/**
 * Les onglets de la fiche, **dans l'ordre d'affichage**.
 *
 * L'ordre n'est pas décoratif : il va du plus large au plus spécialisé, et
 * c'est le premier onglet qui s'ouvre par défaut.
 */
export const ONGLETS_FICHE: readonly OngletFiche[] = [
  { id: 'informations', permission: null, livre: true, ticket: 'HRP-040' },
  {
    id: 'equipe',
    /*
     * Le droit de lire **des fiches**, et non celui de l'organigramme.
     *
     * Le contenu de cet onglet est une liste de fiches, projetée exactement
     * comme la fiche ouverte : le même droit la gouverne. L'adosser à
     * `organisation.organigramme.consulter` aurait paru plus juste et aurait
     * mal tourné — le rôle Employé implicite l'accorde à **tout le monde**,
     * en portée `propre` : l'onglet se serait affiché pour chacun et n'aurait
     * rien montré sur le dossier d'un autre, ce qui se lit comme une panne.
     */
    permission: PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
    livre: true,
    ticket: 'HRP-040',
  },
  {
    id: 'conges',
    permission: PERMISSIONS.CONGES_DEMANDE_CONSULTER,
    livre: true,
    ticket: 'HRP-062',
  },
  {
    id: 'performance',
    /*
     * `performance.evaluation.consulter`, que le rôle Employé implicite
     * accorde à tout le monde — et c'est la **portée** qui désigne ensuite
     * qui voit quoi (`HRP-094`) : son propre parcours, celui de son équipe
     * directe, celui de son périmètre. `superviser` aurait fermé l'onglet au
     * manager, à qui `CA-4` l'ouvre précisément.
     */
    permission: PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER,
    livre: true,
    ticket: 'HRP-094',
  },
  {
    id: 'documents',
    /*
     * `moi.document.consulter`, que tout le monde détient — et non le droit
     * RH. L'onglet s'ouvre à quiconque peut déjà ouvrir la fiche ; ce qu'il
     * **montre** dépend de la relation au dossier (`HRP-045`), pas de la
     * permission qui l'affiche. Y mettre le droit RH masquerait l'onglet au
     * manager, à qui certains documents sont pourtant partagés.
     */
    permission: PERMISSIONS.MOI_DOCUMENT_CONSULTER,
    livre: true,
    ticket: 'HRP-045',
  },
  {
    id: 'checklists',
    /*
     * `employes.checklist.consulter`, et non le droit de cocher — que tout le
     * monde détient en portée `propre` (`HRP-055`). L'onglet montre **toute**
     * la checklist d'un dossier : il s'ouvre à qui a le droit de la lire, et
     * ce qu'on peut y cocher dépend ensuite de la relation à chaque tâche.
     */
    permission: PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER,
    livre: true,
    ticket: 'HRP-055',
  },
  {
    id: 'primes',
    /*
     * `HRP-125`, `CA-5`, `CA-6` — `primes.recommandation.consulter`, que le
     * rôle Employé implicite **ne détient pas** : l'onglet n'apparaît qu'aux
     * RH, à la Finance, à l'auditeur et au manager, et la portée dit ensuite
     * de quels dossiers (`HRP-120`). Son propre historique ne s'y lit pas —
     * c'est `/moi/primes`, sous la politique de l'entreprise.
     */
    permission: PERMISSIONS.PRIMES_RECOMMANDATION_CONSULTER,
    livre: true,
    ticket: 'HRP-125',
  },
  {
    id: 'objectifs',
    /*
     * `HRP-126` — `performance.objectif.consulter` : l'employé la détient en
     * portée `propre`, le manager sur son équipe, les RH et l'auditeur sur
     * l'entreprise ; la portée dit de quels dossiers (`SCOPED_MODELS`), et
     * les gestes viennent du serveur avec l'objectif (`HRP-069`).
     */
    permission: PERMISSIONS.PERFORMANCE_OBJECTIF_CONSULTER,
    livre: true,
    ticket: 'HRP-126',
  },
  {
    id: 'competences',
    /*
     * `HRP-130` — `employes.competence.consulter` : la portée dit de quels
     * dossiers (`EmployeeSkill` est dans `SCOPED_MODELS`, `HRP-105`). La
     * saisie manuelle et l'extraction assistée y vivent côte à côte, chacune
     * sous sa propre permission (`CA-7`).
     */
    permission: PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER,
    livre: true,
    ticket: 'HRP-130',
  },
  {
    id: 'historique',
    // Le **parcours**, pas le journal d'audit : le premier se lit pour
    // instruire une promotion, le second pour instruire un litige. Deux
    // lectures, deux permissions (`HRP-043`).
    permission: PERMISSIONS.EMPLOYES_HISTORIQUE_CONSULTER,
    livre: true,
    ticket: 'HRP-043',
  },
];

/**
 * Onglets qu'un utilisateur voit, selon ses permissions (`CA-2`).
 *
 * Les onglets non livrés sont écartés **ici** et non à l'affichage : l'écran
 * ne doit pas avoir à connaître l'état d'avancement du produit, et le serveur
 * refuse de toute façon un appel direct sur un contenu qui n'existe pas.
 */
export function ongletsVisibles(permissions: Iterable<string>): OngletFiche[] {
  const detenues = new Set<string>(permissions);
  return ONGLETS_FICHE.filter(
    (onglet) => onglet.livre && (onglet.permission === null || detenues.has(onglet.permission)),
  );
}

// ---------------------------------------------------------------------------
// Projection — CA-3
// ---------------------------------------------------------------------------

/** Ce que l'appelant a le droit de lire sur un dossier. */
export interface DroitsDeLecture {
  /** `employes.coordonnees.consulter` — adresse, téléphones, contact d'urgence. */
  coordonnees: boolean;
}

/**
 * Retire d'une fiche ce que l'appelant n'a pas le droit de lire (`CA-3`).
 *
 * Les clés sont **retirées**, pas mises à `null`, et `coordonneesLisibles`
 * dit laquelle des deux situations on regarde. La nuance porte toute la
 * règle : un formulaire qui recevrait `telephone: null` le renverrait tel
 * quel au premier enregistrement et **effacerait** un numéro que son
 * utilisateur n'a jamais vu. Absent, le champ n'est pas modifié (`PATCH`
 * partiel), et l'écran sait qu'il n'a pas à proposer la section.
 */
export function projeterFiche(fiche: EmployeFiche, droits: DroitsDeLecture): EmployeFiche {
  if (droits.coordonnees) return { ...fiche, coordonneesLisibles: true };

  const projetee = { ...fiche, coordonneesLisibles: false } as Record<string, unknown>;
  for (const cle of [...CLES_COORDONNEES, ...CLES_ETAT_CIVIL]) delete projetee[cle];
  return projetee as unknown as EmployeFiche;
}

// ---------------------------------------------------------------------------
// En-tête — CA-1 et CA-5
// ---------------------------------------------------------------------------

/**
 * Le manager, tel que l'en-tête l'affiche (`CA-1`, `CA-5`).
 *
 * Le **nom est toujours rendu** : `CA-1` l'exige dans l'en-tête, et savoir
 * qui dirige qui est une information d'organisation. C'est le **lien** qui
 * est conditionnel, et il ne peut pas se décider dans le navigateur : la
 * portée d'autorisation vit au serveur, et un manager n'est pas dans sa
 * propre équipe directe. `accessible` est donc calculé là-bas — une tentative
 * d'ouverture, pas une supposition.
 */
export interface ManagerAffiche {
  id: string;
  prenom: string;
  nom: string;
  /** La fiche de ce manager s'ouvre-t-elle pour l'appelant ? */
  accessible: boolean;
}

/** Fiche et contexte d'affichage, tels que `GET /employes/:id` les rend. */
export interface FicheEmployeComplete {
  employe: EmployeFiche;
  /** `null` quand le dossier n'a pas de manager — un cas normal. */
  manager: ManagerAffiche | null;
  /** Manager cité à l'import et pas encore dans l'entreprise. */
  managerAttendu: string | null;
  /** Onglets que cet appelant peut ouvrir (`CA-2`). */
  onglets: readonly string[];
}

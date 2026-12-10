/**
 * Checklists d'intégration et de départ (HRP-055, écran `EMP-LIF-001`,
 * `EXI-EMP-05`, `PRO-01`, `PRO-07`).
 *
 * Deux modèles par entreprise — une arrivée, un départ —, et une checklist
 * **instanciée** depuis le modèle au moment où la date de référence est
 * connue. L'instanciation est une **copie**, pas une référence : un modèle
 * corrigé en mars ne doit pas réécrire ce qu'on a demandé à quelqu'un en
 * janvier, ni déplacer une échéance déjà passée.
 *
 * Trois décisions structurent ce fichier :
 *
 *  • **le responsable est résolu à l'instanciation, puis figé** — un rôle dit
 *    « le manager », et c'est le manager *du jour de l'arrivée* qui doit
 *    préparer le poste ; une mobilité six mois plus tard ne lui retire pas
 *    une tâche déjà faite, ni ne l'attribue à quelqu'un qui n'était pas là ;
 *  • **l'échéance est un décalage en jours** autour de la date de référence,
 *    négatif avant, positif après : « remettre le matériel la veille » et
 *    « clôturer les accès le lendemain » sont la même règle, de signe
 *    contraire ;
 *  • **une tâche automatique n'est pas cochable à la main** — la
 *    désactivation du compte est faite par la tâche des départs (`HRP-038`),
 *    et la cocher soi-même affirmerait un fait qui n'a pas eu lieu.
 *
 * Les fonctions sont **pures** : le calcul d'échéance et la résolution d'un
 * rôle en personne sont ce que `Comment tester` demande d'éprouver en
 * unitaire, et ni l'un ni l'autre n'a besoin d'une base.
 */

import { z } from 'zod';
import { ROLES, type Role } from '../auth/permissions';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const TYPES_CHECKLIST = ['INTEGRATION', 'DEPART'] as const;

export type TypeChecklist = (typeof TYPES_CHECKLIST)[number];

export const typeChecklistSchema = z.enum(TYPES_CHECKLIST);

export const STATUTS_CHECKLIST = ['EN_COURS', 'TERMINEE'] as const;

export type StatutChecklist = (typeof STATUTS_CHECKLIST)[number];

export const STATUTS_TACHE = ['A_FAIRE', 'FAITE'] as const;

export type StatutTache = (typeof STATUTS_TACHE)[number];

/**
 * Rôles auxquels une tâche de modèle peut s'adresser.
 *
 * **Liste close**, et plus courte que celle des rôles : une tâche confiée à
 * l'Auditeur ou au Propriétaire n'a pas de sens, et un rôle de plateforme
 * encore moins — l'éditeur n'entre pas dans l'intégration de ses clients
 * (`HRP-022`).
 */
export const ROLES_RESPONSABLES = [
  ROLES.HR_MANAGER,
  ROLES.HR_OFFICER,
  ROLES.MANAGER,
  ROLES.TENANT_ADMIN,
] as const;

export type RoleResponsable = (typeof ROLES_RESPONSABLES)[number];

export const roleResponsableSchema = z.enum(ROLES_RESPONSABLES);

/** Bornes du décalage, en jours autour de la date de référence. */
export const DECALAGE_MIN = -90;
export const DECALAGE_MAX = 365;

export const LIBELLE_TACHE_MAX = 200;

// ---------------------------------------------------------------------------
// Modèle
// ---------------------------------------------------------------------------

/**
 * Une tâche de modèle.
 *
 * `role` **ou** `responsableId`, jamais les deux et jamais aucun des deux :
 * une tâche sans responsable n'est la tâche de personne, et c'est ainsi
 * qu'une checklist se termine sans que rien n'ait été fait.
 */
export const tacheModeleSchema = z
  .object({
    libelle: z.string().trim().min(1).max(LIBELLE_TACHE_MAX),
    role: roleResponsableSchema.nullish(),
    responsableId: z.uuid().nullish(),
    decalageJours: z.coerce.number().int().min(DECALAGE_MIN).max(DECALAGE_MAX),
  })
  .refine((valeur) => (valeur.role == null) !== (valeur.responsableId == null), {
    message: 'une tâche porte un rôle ou une personne, exactement un des deux',
    path: ['role'],
  });

export type TacheModeleInput = z.infer<typeof tacheModeleSchema>;

export const modeleChecklistSchema = z.object({
  taches: z.array(tacheModeleSchema).max(100),
});

export type ModeleChecklistInput = z.infer<typeof modeleChecklistSchema>;

export interface TacheModeleFiche {
  id: string;
  libelle: string;
  role: RoleResponsable | null;
  responsableId: string | null;
  decalageJours: number;
  /**
   * Tâche exécutée par la plateforme (`CA-4`), non cochable à la main.
   *
   * Elle appartient au modèle sans y avoir été saisie : elle est ajoutée à
   * l'instanciation d'un départ, et le modèle ne peut ni la retirer ni la
   * déplacer — ce n'est pas une préférence d'entreprise, c'est un fait
   * technique.
   */
  automatique: boolean;
  position: number;
}

export interface ModeleChecklistFiche {
  type: TypeChecklist;
  taches: TacheModeleFiche[];
}

// ---------------------------------------------------------------------------
// Instance
// ---------------------------------------------------------------------------

export interface TacheFiche {
  id: string;
  libelle: string;
  /** `null` quand aucun titulaire du rôle n'a été trouvé (`CA-2`). */
  responsableId: string | null;
  responsableNom: string | null;
  /** Rôle d'origine, conservé pour expliquer une résolution vide. */
  roleOrigine: RoleResponsable | null;
  echeance: string;
  statut: StatutTache;
  faiteLe: string | null;
  faitePar: string | null;
  automatique: boolean;
  position: number;
  /** Échue et non faite (`CA-3`). Dérivé, jamais stocké. */
  enRetard: boolean;
  /** L'appelant peut-il cocher cette tâche (`CA-5`) ? */
  cochable: boolean;
}

export interface ChecklistFiche {
  id: string;
  employeId: string;
  type: TypeChecklist;
  statut: StatutChecklist;
  dateReference: string;
  termineeLe: string | null;
  taches: TacheFiche[];
}

export const cocherTacheSchema = z.object({
  faite: z.boolean(),
});

export type CocherTacheInput = z.infer<typeof cocherTacheSchema>;

/** Codes de refus propres au domaine, pour que l'écran nomme la cause. */
export const REFUS_CHECKLIST = {
  /** Tâche exécutée par la plateforme : personne ne la coche (`CA-4`). */
  TACHE_AUTOMATIQUE: 'checklist.tache_automatique',
  /** La tâche n'est pas la vôtre (`CA-5`). */
  PAS_RESPONSABLE: 'checklist.pas_responsable',
} as const;

// ---------------------------------------------------------------------------
// Échéances — fonction pure
// ---------------------------------------------------------------------------

/**
 * L'échéance d'une tâche : la date de référence décalée de `decalageJours`.
 *
 * En **jours civils** et non en jours ouvrés : aucun critère ne le demande,
 * et un décompte ouvré supposerait un calendrier de jours fériés par site
 * dont les checklists n'ont pas besoin pour dire « le jour de l'arrivée »
 * ou « trois jours avant ».
 *
 * Le calcul se fait en **UTC** : une date civile est un jour, pas un instant,
 * et passer par l'heure locale du serveur ferait basculer l'échéance d'un
 * jour selon le fuseau de celui qui l'a saisie.
 */
export function calculerEcheance(reference: string, decalageJours: number): string {
  const [annee, mois, jour] = reference.split('-').map(Number);
  const base = Date.UTC(annee ?? 0, (mois ?? 1) - 1, jour ?? 1);
  const decalee = new Date(base + decalageJours * 24 * 60 * 60 * 1000);

  return decalee.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Résolution rôle → personne — fonction pure
// ---------------------------------------------------------------------------

/**
 * Ce qu'il faut savoir pour résoudre un rôle en personne, à l'instant de
 * l'instanciation.
 */
export interface ContexteResolution {
  /** Manager direct de l'employé concerné, s'il en a un. */
  managerId: string | null;
  /**
   * Titulaires de chaque rôle, **déjà ordonnés** par le service.
   *
   * Un ordre stable est nécessaire : deux instanciations du même modèle dans
   * la même entreprise doivent désigner la même personne, sinon « qui a reçu
   * cette tâche » dépendrait de l'ordre de lecture de la base.
   */
  titulaires: Readonly<Partial<Record<Role, readonly string[]>>>;
}

/**
 * Le responsable d'une tâche, résolu une fois pour toutes (`CA-2`).
 *
 * Une personne nommée l'emporte : elle a été désignée explicitement, le rôle
 * n'a pas à la recouvrir. Un rôle `MANAGER` se résout sur le **manager
 * direct** de l'employé et non sur un titulaire quelconque du rôle — c'est
 * tout l'intérêt : « présenter l'équipe » revient à son manager, pas à un
 * manager.
 *
 * Aucun titulaire trouvé rend `null` plutôt que de choisir au hasard : la
 * tâche existe, visible et non attribuée, et les RH la réassignent. La faire
 * disparaître laisserait croire qu'elle n'était pas nécessaire.
 */
export function resoudreResponsable(
  tache: Pick<TacheModeleFiche, 'role' | 'responsableId'>,
  contexte: ContexteResolution,
): string | null {
  if (tache.responsableId !== null) return tache.responsableId;
  if (tache.role === null) return null;
  if (tache.role === ROLES.MANAGER) return contexte.managerId;

  return contexte.titulaires[tache.role]?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// Droit de cocher — fonction pure
// ---------------------------------------------------------------------------

/**
 * Qui peut cocher une tâche (`CA-5`).
 *
 * **Tout le monde voit, seul le responsable coche** — et les RH, qui doivent
 * pouvoir solder une checklist dont le responsable est parti ou n'a jamais
 * été résolu. Une tâche automatique n'est cochable par personne : la cocher
 * affirmerait un fait que la plateforme n'a pas encore produit.
 *
 * C'est la **relation** qui autorise, pas la portée — comme pour les
 * documents (`HRP-045`) : la permission ouvre l'écran, le lien à la tâche
 * décide du geste.
 */
export function peutCocher(
  tache: Pick<TacheFiche, 'responsableId' | 'automatique'>,
  acteur: { employeId: string | null; estRh: boolean },
): boolean {
  if (tache.automatique) return false;
  if (acteur.estRh) return true;

  return tache.responsableId !== null && tache.responsableId === acteur.employeId;
}

/** Libellé de la tâche automatique de départ, clé de traduction. */
export const TACHE_DESACTIVATION_COMPTE = 'checklist.taches.desactivationCompte';

/**
 * Modèles livrés à la création d'une entreprise.
 *
 * Des **valeurs par défaut**, pas une règle : chaque entreprise les modifie.
 * Les livrer vides aurait fait d'un écran de configuration le passage obligé
 * avant la première embauche, et la checklist serait restée inutilisée.
 */
export const MODELES_PAR_DEFAUT: Readonly<
  Record<TypeChecklist, readonly Omit<TacheModeleFiche, 'id' | 'automatique' | 'position'>[]>
> = {
  INTEGRATION: [
    {
      libelle: 'checklist.defauts.posteDeTravail',
      role: ROLES.TENANT_ADMIN,
      responsableId: null,
      decalageJours: -3,
    },
    {
      libelle: 'checklist.defauts.contratSigne',
      role: ROLES.HR_MANAGER,
      responsableId: null,
      decalageJours: -1,
    },
    {
      libelle: 'checklist.defauts.accueil',
      role: ROLES.MANAGER,
      responsableId: null,
      decalageJours: 0,
    },
    {
      libelle: 'checklist.defauts.presentationEquipe',
      role: ROLES.MANAGER,
      responsableId: null,
      decalageJours: 0,
    },
    {
      libelle: 'checklist.defauts.pointIntegration',
      role: ROLES.MANAGER,
      responsableId: null,
      decalageJours: 30,
    },
  ],
  DEPART: [
    {
      libelle: 'checklist.defauts.entretienDepart',
      role: ROLES.HR_MANAGER,
      responsableId: null,
      decalageJours: -7,
    },
    {
      libelle: 'checklist.defauts.restitutionMateriel',
      role: ROLES.MANAGER,
      responsableId: null,
      decalageJours: 0,
    },
    {
      libelle: 'checklist.defauts.soldeDeTout',
      role: ROLES.HR_MANAGER,
      responsableId: null,
      decalageJours: 1,
    },
  ],
};

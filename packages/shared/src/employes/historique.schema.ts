/**
 * Historique professionnel d'un employé (HRP-043).
 *
 * **Métier et lisible**, là où le journal d'audit (`HRP-026`) est technique et
 * exhaustif. Les deux existent, et ils ne répondent pas à la même question :
 * l'audit dit « qui a touché à quoi, quand », l'historique dit « quel a été le
 * parcours de cette personne ». Fondre l'un dans l'autre donnerait un journal
 * illisible à qui instruit une promotion, et un historique inutilisable à qui
 * instruit un litige.
 *
 * Il se construit **tout seul** à partir des modifications de la fiche : une
 * double saisie se périme au premier oubli, et c'est toujours l'entrée
 * manquante qui compte le jour de la mobilité.
 */

import { z } from 'zod';
import { dateCivileSchema, modifierEmployeSchema } from './employe.schema';

// ---------------------------------------------------------------------------
// Types de changement
// ---------------------------------------------------------------------------

/**
 * Les changements **structurants**, et eux seuls.
 *
 * Une correction d'orthographe sur un nom n'est pas un événement de carrière.
 * La liste est close : ce qui n'y figure pas reste au journal d'audit, qui
 * enregistre tout.
 */
export const TYPES_CHANGEMENT = [
  'POSTE',
  'DEPARTEMENT',
  'EQUIPE',
  'MANAGER',
  'GRADE',
  'SITE',
  'STATUT',
  'SALAIRE',
] as const;

export type TypeChangement = (typeof TYPES_CHANGEMENT)[number];

export const typeChangementSchema = z.enum(TYPES_CHANGEMENT);

/**
 * Changements dont la lecture exige `employes.salaire.consulter` (`CA-4`).
 *
 * Un manager voit la mobilité de son collaborateur ; sa rémunération ne le
 * regarde pas. Les entrées sont **retirées** de la réponse, pas masquées —
 * « salaire modifié le 3 mars » dit déjà qu'il y a eu une augmentation.
 */
export const CHANGEMENTS_SOUS_PERMISSION_SALAIRE: readonly TypeChangement[] = ['SALAIRE'];

export function exigeLaPermissionSalaire(type: TypeChangement): boolean {
  return CHANGEMENTS_SOUS_PERMISSION_SALAIRE.includes(type);
}

// ---------------------------------------------------------------------------
// Contrat
// ---------------------------------------------------------------------------

export const MOTIF_HISTORIQUE_MAX = 500;

export interface EntreeHistorique {
  id: string;
  employeId: string;
  type: TypeChangement;
  /** Valeur avant le changement, déjà rendue lisible. `null` : il n'y en avait pas. */
  avant: string | null;
  apres: string | null;
  /** Jour où le changement prend effet. Peut être à venir (`CA-2`). */
  dateEffet: string;
  motif: string | null;
  /** Compte qui a saisi le changement. `null` pour une tâche automatique. */
  acteurUserId: string | null;
  /**
   * Jour où le changement a été **porté sur la fiche**. `null` tant qu'il est
   * à venir : c'est ce qui distingue « décidé » de « appliqué » (`CA-2`).
   */
  applique: boolean;
  /**
   * Corrigée : l'entrée reste, barrée (`CA-5`). Une erreur de saisie qui
   * disparaîtrait laisserait un trou que personne ne saurait expliquer.
   */
  corrigee: boolean;
  motifCorrection: string | null;
}

/** Une entrée, enrichie de la durée passée dans cette position (`CA-3`). */
export interface EntreeHistoriqueAffichee extends EntreeHistorique {
  /**
   * Jours écoulés entre cette entrée et la suivante du même type — ou
   * aujourd'hui pour la plus récente. `null` quand le changement est à venir :
   * une position qui n'a pas commencé n'a pas de durée.
   */
  dureeJours: number | null;
}

export const corrigerEntreeSchema = z.object({
  motif: z.string().trim().min(1).max(MOTIF_HISTORIQUE_MAX),
});

export type CorrigerEntreeInput = z.infer<typeof corrigerEntreeSchema>;

/** Effet différé, porté par une modification de fiche (`CA-2`). */
export const effetSchema = z.object({
  /** Jour d'effet. Absent : le changement s'applique immédiatement. */
  dateEffet: dateCivileSchema.optional(),
  motif: z.string().trim().max(MOTIF_HISTORIQUE_MAX).optional(),
});

export type EffetInput = z.infer<typeof effetSchema>;

/**
 * Corps d'une modification de fiche, **date d'effet comprise**.
 *
 * Les deux voyagent ensemble parce qu'ils décrivent un seul geste : « ce
 * changement, à partir de cette date ». Les séparer en deux appels laisserait
 * une fenêtre où le changement est enregistré sans sa date.
 */
export const modifierEmployeAvecEffetSchema = modifierEmployeSchema.extend(effetSchema.shape);

export type ModifierEmployeAvecEffetInput = z.infer<typeof modifierEmployeAvecEffetSchema>;

// ---------------------------------------------------------------------------
// Durées — CA-3
// ---------------------------------------------------------------------------

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;

function jours(depuis: string, jusqua: string): number {
  const debut = Date.parse(`${depuis}T00:00:00.000Z`);
  const fin = Date.parse(`${jusqua}T00:00:00.000Z`);
  return Math.max(0, Math.round((fin - debut) / MS_PAR_JOUR));
}

/**
 * Classe par date d'effet **décroissante** et calcule la durée de chaque
 * position (`CA-3`).
 *
 * La durée se compte **par type** : un changement de département ne met pas
 * fin à l'ancienneté dans le poste. C'est cette lecture-là que
 * `HRP-110` consomme pour l'ancienneté dans la position.
 *
 * Les entrées **corrigées sont exclues du calcul** tout en restant affichées :
 * une saisie reconnue fausse ne doit pas découper une période qui n'a jamais
 * été interrompue. Les entrées **à venir** n'ont pas de durée — une position
 * qui n'a pas commencé n'en a pas.
 *
 * Fonction pure : la durée d'une carrière doit s'éprouver sans base.
 */
export function historiqueAffiche(
  entrees: readonly EntreeHistorique[],
  aujourdhui: string,
): EntreeHistoriqueAffichee[] {
  const triees = [...entrees].sort((a, b) =>
    a.dateEffet === b.dateEffet ? b.id.localeCompare(a.id) : b.dateEffet.localeCompare(a.dateEffet),
  );

  /** Début de la position suivante, par type — on descend dans le temps. */
  const finDePosition = new Map<TypeChangement, string>();

  return triees.map((entree) => {
    if (entree.corrigee || entree.dateEffet > aujourdhui) {
      return { ...entree, dureeJours: null };
    }

    const fin = finDePosition.get(entree.type) ?? aujourdhui;
    finDePosition.set(entree.type, entree.dateEffet);

    return { ...entree, dureeJours: jours(entree.dateEffet, fin) };
  });
}

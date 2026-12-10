/**
 * Assistant de mise en route d'une entreprise (HRP-048, écran `PLT-SET-001`).
 *
 * La documentation est directe : « un produit puissant mais difficile à
 * configurer est plus difficile à vendre à de petites entreprises ». Ce que
 * l'assistant apporte n'est pas une fonctionnalité de plus, c'est une heure au
 * lieu d'une semaine.
 *
 * Deux principes tiennent le fichier :
 *
 *  • **une étape est terminée quand son effet existe**, pas quand quelqu'un a
 *    cliqué « suivant ». Un drapeau posé à la main ment dès qu'on supprime ce
 *    qu'on venait de créer ;
 *  • **une étape se passe**, et son report est une information en soi — la
 *    carte de reprise la rappelle tant que l'assistant n'est pas achevé.
 */

import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { NOM_ENTREPRISE_MAX, deviseSchema, estFuseauConnu } from './creation.schema';

// ---------------------------------------------------------------------------
// Les étapes
// ---------------------------------------------------------------------------

export const ETAPES_ASSISTANT_IDS = [
  'profil',
  'structure',
  'import',
  'conges',
  'evaluation',
] as const;

export type EtapeAssistant = (typeof ETAPES_ASSISTANT_IDS)[number];

export interface DefinitionEtape {
  id: EtapeAssistant;
  /**
   * L'étape a-t-elle un écran ?
   *
   * Toutes le sont désormais : les deux dernières montent `CFG-LEA-001`
   * (`HRP-057`) et `PERF-TPL-001` (`HRP-077`). Le champ reste, pour qu'une
   * étape ajoutée demain puisse être déclarée avant son écran.
   */
  livre: boolean;
  ticket: string;
  /**
   * Son achèvement se **déduit** des données de l'entreprise, ou se déclare.
   *
   * Déduit chaque fois que c'est possible : « il existe au moins un site »
   * est vérifiable, « l'administrateur a cliqué suivant » ne l'est pas. Le
   * profil fait exception — il est rempli dès la création de l'entreprise
   * (`HRP-020`), et ce que l'étape demande est qu'on l'ait **relu**.
   */
  deduite: boolean;
}

export const ETAPES_ASSISTANT: readonly DefinitionEtape[] = [
  { id: 'profil', livre: true, ticket: 'HRP-048', deduite: false },
  { id: 'structure', livre: true, ticket: 'HRP-048', deduite: true },
  { id: 'import', livre: true, ticket: 'HRP-048', deduite: true },
  { id: 'conges', livre: true, ticket: 'HRP-057', deduite: true },
  { id: 'evaluation', livre: true, ticket: 'HRP-077', deduite: true },
];

/** Permission qui ouvre l'assistant : Propriétaire et Administrateur. */
export const PERMISSION_ASSISTANT: Permission = PERMISSIONS.ADMINISTRATION_ENTREPRISE_CONFIGURER;

// ---------------------------------------------------------------------------
// État
// ---------------------------------------------------------------------------

export const STATUTS_ETAPE = ['A_FAIRE', 'TERMINEE', 'PASSEE'] as const;

export type StatutEtape = (typeof STATUTS_ETAPE)[number];

export interface EtapeAvancement {
  etape: EtapeAssistant;
  statut: StatutEtape;
  livre: boolean;
  ticket: string;
}

export interface EtatAssistant {
  etapes: readonly EtapeAvancement[];
  /** Étapes livrées et terminées, sur le nombre d'étapes livrées. */
  terminees: number;
  total: number;
  /** Première étape **livrée** qui reste à faire. `null` : il n'en reste pas. */
  reprendreA: EtapeAssistant | null;
  /** Toutes les étapes livrées sont terminées ou passées. */
  acheve: boolean;
}

/**
 * Compose l'état de l'assistant.
 *
 * `faites` vient des **données réelles** pour les étapes déduites ; `passees`
 * et `declarees` de ce que l'administrateur a dit. L'ordre de priorité n'est
 * pas indifférent : une étape dont l'effet existe est terminée, **même si elle
 * avait été passée** — l'avoir reportée puis faite autrement ne doit pas
 * laisser une tâche ouverte.
 */
export function etatAssistant(entree: {
  faites: ReadonlySet<string>;
  declarees: ReadonlySet<string>;
  passees: ReadonlySet<string>;
}): EtatAssistant {
  const etapes = ETAPES_ASSISTANT.map<EtapeAvancement>((definition) => {
    const terminee = definition.deduite
      ? entree.faites.has(definition.id)
      : entree.declarees.has(definition.id);

    return {
      etape: definition.id,
      statut: terminee ? 'TERMINEE' : entree.passees.has(definition.id) ? 'PASSEE' : 'A_FAIRE',
      livre: definition.livre,
      ticket: definition.ticket,
    };
  });

  const livrees = etapes.filter((etape) => etape.livre);

  return {
    etapes,
    terminees: livrees.filter((etape) => etape.statut === 'TERMINEE').length,
    total: livrees.length,
    // `CA-2` — on reprend à la première **à faire**, pas à la première passée :
    // repasser indéfiniment devant une étape reportée serait du harcèlement.
    reprendreA: livrees.find((etape) => etape.statut === 'A_FAIRE')?.etape ?? null,
    acheve: livrees.every((etape) => etape.statut !== 'A_FAIRE'),
  };
}

// ---------------------------------------------------------------------------
// Profil de l'entreprise — étape 1
// ---------------------------------------------------------------------------

/**
 * Ce que l'étape « profil » montre et laisse ajuster.
 *
 * Ni le pays ni l'identifiant légal : ils fondent la facturation et la
 * conformité, et se changent depuis la console opérateur (`HRP-020`) — pas
 * depuis un assistant de mise en route.
 */
export interface ProfilEntreprise {
  nom: string;
  pays: string;
  fuseau: string;
  devise: string;
}

/**
 * Ajustement du profil, depuis l'assistant.
 *
 * Le **fuseau** et la **devise** sont les deux réglages qu'une entreprise
 * découvre faux à l'usage : un horaire décalé d'une heure, un montant dans la
 * mauvaise monnaie. Les ouvrir ici évite d'avoir à rappeler l'éditeur.
 */
export const modifierProfilSchema = z.object({
  nom: z.string().trim().min(1).max(NOM_ENTREPRISE_MAX),
  fuseau: z.string().trim().min(1).refine(estFuseauConnu, { message: 'fuseau IANA inconnu' }),
  devise: deviseSchema,
});

export type ModifierProfilInput = z.infer<typeof modifierProfilSchema>;

/** Pourcentage d'avancement, pour la barre de progression. */
export function progression(etat: EtatAssistant): number {
  return etat.total === 0 ? 100 : Math.round((etat.terminees / etat.total) * 100);
}

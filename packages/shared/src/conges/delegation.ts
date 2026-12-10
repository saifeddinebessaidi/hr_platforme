import { z } from 'zod';

/**
 * Délégation de la validation des congés (HRP-127, `EXI-CON-06`, `RG-CON-04`).
 *
 * Quatre décisions portent ce fichier.
 *
 *  • **La délégation n'est pas un droit, c'est un périmètre.** Le délégataire
 *    doit déjà détenir `conges.demande.valider` : déléguer étend la population
 *    sur laquelle il l'exerce — l'équipe directe du délégant —, jamais ce
 *    qu'il a le droit de faire. Un circuit dit qui *doit*, la permission qui
 *    *peut* (`HRP-067`, `HRP-122`) ; la délégation suit la même ligne.
 *  • **L'expiration est une date, pas une tâche.** Une délégation est active
 *    si le jour courant tombe dans `[debut, fin]` et qu'elle n'a pas été
 *    révoquée : c'est relu à chaque résolution et à chaque décision, si bien
 *    qu'aucun drapeau n'a à être rabattu le jour dit (`HRP-038`, sélection
 *    « échue » plutôt que « date du jour »).
 *  • **Une seule profondeur** (`CA-7`) : A → B et B → C ne coexistent jamais
 *    sur des périodes qui se recouvrent. La règle est une fonction pure,
 *    redite par un déclencheur sous verrou consultatif.
 *  • **La règle absolue l'emporte** (`CA-4`) : la délégation couvre
 *    l'**équipe** du délégant, dont il ne fait pas partie — sa propre demande
 *    remonte à son propre manager, et un délégataire ne valide jamais la
 *    sienne (`TST-012`).
 */

export const DOMAINES_DELEGATION = ['CONGES'] as const;
export type DomaineDelegation = (typeof DOMAINES_DELEGATION)[number];

/**
 * « Temporaire » (`EXI-CON-06`) : au-delà, ce n'est plus un remplacement le
 * temps d'une absence, c'est une réorganisation — qui se fait sur le lien
 * manager du dossier (`HRP-037`), pas ici. Constante dite une fois pour le
 * schéma, l'écran et la base (`HRP-046`, `HRP-066`).
 */
export const DUREE_DELEGATION_MAX_JOURS = 180;

export const REFUS_DELEGATION = {
  /** On ne se délègue pas à soi-même. */
  SOI_MEME: 'delegation-soi-meme',
  /** Fin avant début. */
  DATES: 'delegation-dates-incoherentes',
  /** Une délégation ne commence pas dans le passé : elle ne rejoue rien. */
  PASSEE: 'delegation-passee',
  TROP_LONGUE: 'delegation-trop-longue',
  /** Le délégataire ne détient pas `conges.demande.valider`. */
  SANS_DROIT: 'delegation-delegataire-sans-droit',
  /** Le délégataire n'a pas de compte utilisable. */
  COMPTE_INUTILISABLE: 'delegation-compte-inutilisable',
  /** Le délégant ou le délégataire n'a aucun compte rattaché. */
  SANS_COMPTE: 'delegation-sans-compte',
  /** `CA-7` — une seule profondeur. */
  CHAINE: 'delegation-en-chaine',
  /** Deux remplaçants pour la même absence : lequel tranche ? */
  CHEVAUCHEMENT: 'delegation-chevauchement',
  /** Révoquer ce qui est déjà révoqué ou échu. */
  TERMINEE: 'delegation-terminee',
  /** `CA-2` — à la décision : la délégation a expiré ou a été révoquée. */
  EXPIREE: 'delegation-expiree',
  /** `CA-4` — à la décision : c'est la demande du délégant lui-même. */
  DEMANDE_DU_DELEGANT: 'delegation-demande-du-delegant',
} as const;

export type RefusDelegation = (typeof REFUS_DELEGATION)[keyof typeof REFUS_DELEGATION];

export const ETATS_DELEGATION = ['A_VENIR', 'ACTIVE', 'EXPIREE', 'REVOQUEE'] as const;
export type EtatDelegation = (typeof ETATS_DELEGATION)[number];

/** La période et la révocation : tout ce dont l'état se déduit. */
export interface PeriodeDelegation {
  /** `AAAA-MM-JJ`, inclus. */
  debut: string;
  /** `AAAA-MM-JJ`, inclus. */
  fin: string;
  /** Horodatage ISO de la révocation, ou `null`. */
  revoqueeLe: string | null;
}

/**
 * L'état, **dérivé et jamais stocké** (`HRP-038`, `HRP-088`). La révocation
 * l'emporte sur la date : une délégation révoquée avant son début n'est pas
 * « à venir ».
 */
export function etatDelegation(delegation: PeriodeDelegation, aujourdhui: string): EtatDelegation {
  if (delegation.revoqueeLe !== null) return 'REVOQUEE';
  if (aujourdhui < delegation.debut) return 'A_VENIR';
  if (aujourdhui > delegation.fin) return 'EXPIREE';
  return 'ACTIVE';
}

export function delegationActive(delegation: PeriodeDelegation, aujourdhui: string): boolean {
  return etatDelegation(delegation, aujourdhui) === 'ACTIVE';
}

/** Bornes incluses des deux côtés. */
export function periodesSeRecouvrent(
  a: { debut: string; fin: string },
  b: { debut: string; fin: string },
): boolean {
  return a.debut <= b.fin && b.debut <= a.fin;
}

/** Nombre de jours civils, bornes incluses. */
export function dureeEnJours(debut: string, fin: string): number {
  const ms = Date.parse(`${fin}T00:00:00Z`) - Date.parse(`${debut}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

export interface DelegationProjetee extends PeriodeDelegation {
  delegantUserId: string;
  delegataireUserId: string;
}

/**
 * Le premier refus d'une délégation nouvelle face à celles qui existent, ou
 * `null`. L'ordre est déclaré, du plus structurel au plus relationnel
 * (`HRP-061`) : une saisie mal formée se corrige avant qu'on lui oppose une
 * situation.
 *
 * Les délégations révoquées ne comptent pas ; celles qui sont échues ne
 * comptent pas davantage, mais la règle n'a pas à le dire — une délégation
 * nouvelle ne commence pas dans le passé, donc ne recouvre jamais une
 * délégation échue.
 */
export function refusDeDelegation(
  nouvelle: { delegantUserId: string; delegataireUserId: string; debut: string; fin: string },
  existantes: readonly DelegationProjetee[],
  aujourdhui: string,
): RefusDelegation | null {
  if (nouvelle.delegantUserId === nouvelle.delegataireUserId) return REFUS_DELEGATION.SOI_MEME;
  if (nouvelle.fin < nouvelle.debut) return REFUS_DELEGATION.DATES;
  if (nouvelle.debut < aujourdhui) return REFUS_DELEGATION.PASSEE;
  if (dureeEnJours(nouvelle.debut, nouvelle.fin) > DUREE_DELEGATION_MAX_JOURS) {
    return REFUS_DELEGATION.TROP_LONGUE;
  }

  const enVigueur = existantes.filter(
    (d) => d.revoqueeLe === null && periodesSeRecouvrent(d, nouvelle),
  );

  // `CA-7` — A → B alors que B → C, ou B → C alors que A → B.
  const chaine = enVigueur.some(
    (d) =>
      d.delegataireUserId === nouvelle.delegantUserId ||
      d.delegantUserId === nouvelle.delegataireUserId,
  );
  if (chaine) return REFUS_DELEGATION.CHAINE;

  if (enVigueur.some((d) => d.delegantUserId === nouvelle.delegantUserId)) {
    return REFUS_DELEGATION.CHEVAUCHEMENT;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Schémas d'entrée
// ---------------------------------------------------------------------------

const dateCivile = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/**
 * Le délégataire est désigné par son **dossier** (l'écran le cherche dans
 * l'annuaire, `HRP-041`) ; le serveur en déduit le compte.
 */
export const creerDelegationSchema = z
  .object({
    delegataireEmployeId: z.string().uuid(),
    debut: dateCivile,
    fin: dateCivile,
  })
  .strict();
export type CreerDelegationInput = z.infer<typeof creerDelegationSchema>;

/** Les RH désignent aussi le délégant (`conges.delegation.administrer`). */
export const creerDelegationPourAutruiSchema = creerDelegationSchema
  .extend({ delegantEmployeId: z.string().uuid() })
  .strict();
export type CreerDelegationPourAutruiInput = z.infer<typeof creerDelegationPourAutruiSchema>;

// ---------------------------------------------------------------------------
// Contrat de lecture
// ---------------------------------------------------------------------------

export interface PersonneDelegation {
  userId: string;
  nom: string;
}

export interface Delegation {
  id: string;
  domaine: DomaineDelegation;
  delegant: PersonneDelegation;
  delegataire: PersonneDelegation;
  debut: string;
  fin: string;
  etat: EtatDelegation;
  creeeLe: string;
  creeeParNom: string | null;
  revoqueeLe: string | null;
  /** Ce que l'appelant peut en faire (`HRP-069`). */
  actions: { revoquer: boolean };
}

/** `CA-3` — ce que porte l'entrée d'audit d'une décision prise par délégation. */
export interface AgissantPour {
  delegationId: string;
  delegantUserId: string;
}

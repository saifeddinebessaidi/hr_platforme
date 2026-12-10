import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import { ajouterMois, decalerDeJours } from '../calculs/dates';
import { INDICATEURS, codeIndicateurSchema, type CodeIndicateur } from './indicateurs';

/**
 * Rapports planifiés par courriel (`HRP-129`, `EXI-REP-04`).
 *
 * **Le rapport est calculé avec le périmètre du destinataire, jamais avec
 * celui du créateur** — c'est tout le ticket. Une planification n'est donc
 * pas « un rapport qu'on diffuse » mais « une question qu'on pose, à date
 * fixe, au nom de chacun » : un manager destinataire d'un rapport créé par
 * les RH reçoit le chiffre de **son équipe**, par la porte qu'il aurait
 * empruntée lui-même à l'écran (`HRP-095`).
 *
 * **Les destinataires sont des comptes, jamais des adresses** (`CA-4`) : la
 * forme refuse une adresse avant tout contrôle, et le service vérifie
 * ensuite que chaque compte est actif, de l'entreprise, et lit le rapport.
 */

export const PERIODICITES_RAPPORT = ['HEBDOMADAIRE', 'MENSUELLE', 'TRIMESTRIELLE'] as const;
export type PeriodiciteRapport = (typeof PERIODICITES_RAPPORT)[number];

/**
 * Ce que reçoit le destinataire.
 *
 * `LIEN` est le défaut et le seul envoi qui ne sort rien de la plateforme.
 * `CSV` **demande** en plus la composition en pièce jointe ; elle n'est
 * jointe que si l'entreprise l'autorise **et** si le destinataire détient le
 * droit d'exporter — une pièce jointe **est** un export (`CA-5`, `HRP-097`),
 * et un manager, qui n'exporte pas, reçoit le lien seul.
 */
export const FORMATS_RAPPORT_PLANIFIE = ['LIEN', 'CSV'] as const;
export type FormatRapportPlanifie = (typeof FORMATS_RAPPORT_PLANIFIE)[number];

/** Plafond de destinataires : au-delà, c'est une diffusion, pas un envoi. */
export const DESTINATAIRES_MAX = 50;

/**
 * Le dernier jour d'exécution d'un mois : le 28, que tous les mois ont. Un
 * « 31 » aurait sauté février sans le dire, ou glissé au 1er mars.
 */
export const JOUR_EXECUTION_MAX_MOIS = 28;

/** Une génération échouée se retente **une** fois (`CA-7`), une heure après. */
export const TENTATIVES_GENERATION_MAX = 2;
export const DELAI_NOUVELLE_TENTATIVE_MS = 60 * 60 * 1000;

export const REFUS_PLANIFICATION = {
  /** `CA-4` — une adresse n'est pas un compte. */
  DESTINATAIRE_EXTERNE: 'planification-destinataire-externe',
  /** Le jour d'une semaine va de 1 (lundi) à 7 (dimanche). */
  JOUR_HORS_SEMAINE: 'planification-jour-hors-semaine',
  /** Un compte inconnu, inactif, ou qui ne lit pas ce rapport. */
  DESTINATAIRE_NON_ELIGIBLE: 'planification-destinataire-non-eligible',
  DESTINATAIRES_EN_DOUBLE: 'planification-destinataires-en-double',
} as const;

// ---------------------------------------------------------------------------
// Les formes
// ---------------------------------------------------------------------------

/**
 * Un destinataire, tel qu'on le reçoit.
 *
 * **L'adresse a son propre refus** plutôt que celui d'un identifiant mal
 * formé : « ce n'est pas un UUID » ferait chercher une faute de frappe là où
 * la règle est qu'aucune adresse n'est admise (`CA-4`).
 */
const destinataireSchema = z.string().superRefine((valeur, contexte) => {
  if (valeur.includes('@')) {
    contexte.addIssue({
      code: 'custom',
      message: 'Seuls les utilisateurs de la plateforme peuvent recevoir un rapport.',
      params: { rule: REFUS_PLANIFICATION.DESTINATAIRE_EXTERNE },
    });
    return;
  }
  if (!z.uuid().safeParse(valeur).success) {
    contexte.addIssue({ code: 'custom', message: 'Identifiant de compte invalide.' });
  }
});

export const planificationRapportSchema = z
  .object({
    indicateur: codeIndicateurSchema,
    periodicite: z.enum(PERIODICITES_RAPPORT),
    jourExecution: z.number().int().min(1).max(JOUR_EXECUTION_MAX_MOIS),
    // Les filtres resserrent, ils n'élargissent jamais (`HRP-096`) : ils
    // découpent **dans** le périmètre de chaque destinataire.
    departementId: z.uuid().nullable().default(null),
    siteId: z.uuid().nullable().default(null),
    destinataires: z.array(destinataireSchema).min(1).max(DESTINATAIRES_MAX),
    format: z.enum(FORMATS_RAPPORT_PLANIFIE).default('LIEN'),
  })
  .strict()
  .superRefine((valeur, contexte) => {
    if (valeur.periodicite === 'HEBDOMADAIRE' && valeur.jourExecution > 7) {
      contexte.addIssue({
        code: 'custom',
        path: ['jourExecution'],
        message: 'Le jour d’une semaine va de 1 (lundi) à 7 (dimanche).',
        params: { rule: REFUS_PLANIFICATION.JOUR_HORS_SEMAINE },
      });
    }
    if (new Set(valeur.destinataires).size !== valeur.destinataires.length) {
      contexte.addIssue({
        code: 'custom',
        path: ['destinataires'],
        message: 'Un destinataire figure deux fois.',
        params: { rule: REFUS_PLANIFICATION.DESTINATAIRES_EN_DOUBLE },
      });
    }
  });

export type SaisiePlanificationRapport = z.infer<typeof planificationRapportSchema>;

/** Suspendre ou reprendre — le seul changement d'état qu'on demande. */
export const etatPlanificationSchema = z.object({ active: z.boolean() }).strict();

/** `CA-5` — la décision de l'entreprise, et elle seule. */
export const politiquePiecesJointesSchema = z.object({ autorisees: z.boolean() }).strict();
export type PolitiquePiecesJointes = z.infer<typeof politiquePiecesJointesSchema>;

// ---------------------------------------------------------------------------
// Qui reçoit quoi
// ---------------------------------------------------------------------------

/**
 * La porte par laquelle un destinataire lit le rapport (`HRP-095`).
 *
 * `RH` d'abord : qui détient les deux lit l'entreprise, comme à l'écran
 * (`DetailIndicateur` choisit dans le même ordre). Et la permission propre
 * de l'indicateur est exigée **par-dessus** — `distribution_scores` demande
 * `superviser`, et un destinataire qui ne l'a pas ne la reçoit pas par
 * courriel plus qu'il ne la lit à l'écran.
 */
export type PorteRapport = 'RH' | 'EQUIPE';

export const PERMISSION_DE_LA_PORTE: Readonly<Record<PorteRapport, Permission>> = {
  RH: PERMISSIONS.RAPPORTS_RH_CONSULTER,
  EQUIPE: PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER,
};

export function porteDuDestinataire(
  code: CodeIndicateur,
  detient: (permission: Permission) => boolean,
): PorteRapport | null {
  const propre = INDICATEURS[code].permission;
  if (propre && !detient(propre)) return null;
  if (detient(PERMISSIONS.RAPPORTS_RH_CONSULTER)) return 'RH';
  if (detient(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)) return 'EQUIPE';
  return null;
}

/**
 * La pièce jointe part-elle vers ce destinataire ? (`CA-5`)
 *
 * Trois conditions, toutes nécessaires : la planification la demande,
 * l'entreprise l'autorise, et le destinataire **exporte** — sans quoi le
 * courriel deviendrait le chemin par lequel on sort ce que `HRP-097` réserve
 * au droit d'exporter. La porte RH est impliquée : l'export n'existe que là.
 */
export function pieceJointePour(
  format: FormatRapportPlanifie,
  autorisees: boolean,
  porte: PorteRapport,
  detient: (permission: Permission) => boolean,
): boolean {
  return (
    format === 'CSV' && autorisees && porte === 'RH' && detient(PERMISSIONS.RAPPORTS_RH_EXPORTER)
  );
}

// ---------------------------------------------------------------------------
// Les échéances
// ---------------------------------------------------------------------------

export interface ReglePlanification {
  periodicite: PeriodiciteRapport;
  jourExecution: number;
}

/**
 * La dernière échéance atteinte au jour `aujourdhui` (inclus).
 *
 * **Atteinte, pas égale** (`HRP-046`) : la tâche demande « quelle est la
 * dernière échéance passée ? » et non « est-ce aujourd'hui ? », si bien
 * qu'un serveur arrêté trois jours rattrape l'envoi du 1er le 4 — **une**
 * fois, l'échéance étant la clé d'idempotence (`(planification, échéance)`).
 * Seule la dernière compte : rattraper trois mois d'un coup enverrait trois
 * courriels le même matin pour des périodes que personne n'attend plus.
 */
export function derniereEcheance(regle: ReglePlanification, aujourdhui: string): string {
  const jour = regle.jourExecution;
  switch (regle.periodicite) {
    case 'HEBDOMADAIRE': {
      const ecart = (jourIso(aujourdhui) - jour + 7) % 7;
      return decalerDeJours(aujourdhui, -ecart);
    }
    case 'MENSUELLE': {
      const ceMois = `${aujourdhui.slice(0, 8)}${deux(jour)}`;
      return ceMois <= aujourdhui ? ceMois : ajouterMois(ceMois, -1);
    }
    case 'TRIMESTRIELLE': {
      const annee = Number(aujourdhui.slice(0, 4));
      const mois = Number(aujourdhui.slice(5, 7));
      const debutTrimestre = Math.floor((mois - 1) / 3) * 3 + 1;
      const ceTrimestre = `${annee}-${deux(debutTrimestre)}-${deux(jour)}`;
      return ceTrimestre <= aujourdhui ? ceTrimestre : ajouterMois(ceTrimestre, -3);
    }
  }
}

/** La première échéance au jour `apres` ou après. */
export function prochaineEcheance(regle: ReglePlanification, apres: string): string {
  const derniere = derniereEcheance(regle, apres);
  if (derniere === apres) return derniere;
  switch (regle.periodicite) {
    case 'HEBDOMADAIRE':
      return decalerDeJours(derniere, 7);
    case 'MENSUELLE':
      return ajouterMois(derniere, 1);
    case 'TRIMESTRIELLE':
      return ajouterMois(derniere, 3);
  }
}

/**
 * La période que couvre l'envoi d'une échéance : la **précédente, complète**.
 *
 * Un rapport mensuel envoyé le 3 mars parle de février, et non du 1er au 3
 * mars — un mois commencé est un chiffre qui changera encore. La semaine est
 * la semaine ISO précédente (lundi → dimanche), le trimestre le trimestre
 * civil précédent. Les bornes sont **incluses** (`BORNES_PERIODE`).
 */
export function periodeCouverte(
  regle: ReglePlanification,
  echeance: string,
): { debut: string; fin: string } {
  switch (regle.periodicite) {
    case 'HEBDOMADAIRE': {
      const lundiCourant = decalerDeJours(echeance, -(jourIso(echeance) - 1));
      return { debut: decalerDeJours(lundiCourant, -7), fin: decalerDeJours(lundiCourant, -1) };
    }
    case 'MENSUELLE': {
      const premierCourant = `${echeance.slice(0, 8)}01`;
      return { debut: ajouterMois(premierCourant, -1), fin: decalerDeJours(premierCourant, -1) };
    }
    case 'TRIMESTRIELLE': {
      const annee = Number(echeance.slice(0, 4));
      const mois = Number(echeance.slice(5, 7));
      const premierCourant = `${annee}-${deux(Math.floor((mois - 1) / 3) * 3 + 1)}-01`;
      return { debut: ajouterMois(premierCourant, -3), fin: decalerDeJours(premierCourant, -1) };
    }
  }
}

/** 1 = lundi … 7 = dimanche. */
function jourIso(date: string): number {
  const jour = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return jour === 0 ? 7 : jour;
}

function deux(valeur: number): string {
  return String(valeur).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// Le contrat
// ---------------------------------------------------------------------------

/** Pourquoi un destinataire n'a rien reçu (`CA-3`). */
export const MOTIFS_ECART_ENVOI = ['PERMISSION', 'COMPTE_INACTIF'] as const;
export type MotifEcartEnvoi = (typeof MOTIFS_ECART_ENVOI)[number];

export const STATUTS_ENVOI_RAPPORT = ['ENVOYE', 'ECARTE', 'ECHEC'] as const;
export type StatutEnvoiRapport = (typeof STATUTS_ENVOI_RAPPORT)[number];

/** `CA-6` — la seule cause de suspension automatique. */
export const MOTIFS_SUSPENSION_PLANIFICATION = ['CREATEUR_PARTI'] as const;
export type MotifSuspensionPlanification = (typeof MOTIFS_SUSPENSION_PLANIFICATION)[number];

export interface CompteDesigne {
  userId: string;
  nom: string;
}

export interface DernierPassage {
  echeance: string;
  periode: { debut: string; fin: string };
  envoyes: number;
  ecartes: number;
  echecs: number;
}

export interface PlanificationRapportVue {
  id: string;
  indicateur: CodeIndicateur;
  libelle: string;
  periodicite: PeriodiciteRapport;
  jourExecution: number;
  departementId: string | null;
  siteId: string | null;
  format: FormatRapportPlanifie;
  destinataires: readonly CompteDesigne[];
  createur: CompteDesigne;
  active: boolean;
  /** Une suspension automatique (`CA-6`), distincte d'une pause voulue. */
  suspension: { le: string; motif: MotifSuspensionPlanification } | null;
  prochaineEcheance: string | null;
  dernierPassage: DernierPassage | null;
}

export interface PlanificationsRapport {
  planifications: readonly PlanificationRapportVue[];
  politique: PolitiquePiecesJointes;
}

/** Un compte proposable comme destinataire, avec la porte qu'il empruntera. */
export interface DestinataireEligible extends CompteDesigne {
  porte: PorteRapport;
}

/** Ce que le lien d'un courriel ouvre (`CA-8`) : un rapport, une période. */
export interface EnvoiRapportOuvert {
  indicateur: CodeIndicateur;
  debut: string;
  fin: string;
  departementId: string | null;
  siteId: string | null;
}

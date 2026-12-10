import { z } from 'zod';
import type { StatutRecommandationPrime } from './recommandation';

/**
 * Historique, export et versement des primes (HRP-125, `EXI-PRI-05`,
 * `RG-PRI-01`).
 *
 * **Pas de paie** (décision de cadrage) : la plateforme ne verse rien. Une
 * prime `AUTORISEE` est une décision, une prime `VERSEE` est un **fait
 * survenu ailleurs**, déclaré après coup par quelqu'un qui l'a constaté.
 * L'export est l'interface avec le système de paie, et le statut « versée »
 * la seule trace que ce système a fait son travail.
 */

/**
 * `CA-7` — ce qui sort dans un fichier de paie : les primes **décidées**.
 *
 * Une **liste déclarée** et non « tout sauf le circuit » (`HRP-080`,
 * `HRP-088`) : une négation aurait exporté d'office tout statut ajouté
 * demain, et une recommandation en cours de circuit envoyée à la paie est
 * exactement la prime qu'on verse avant de l'avoir accordée.
 */
export const STATUTS_EXPORTABLES = [
  'AUTORISEE',
  'VERSEE',
] as const satisfies readonly StatutRecommandationPrime[];

export type StatutExportable = (typeof STATUTS_EXPORTABLES)[number];

/**
 * `CA-4` — ce qu'un employé peut lire de ses primes : **ce qui est décidé**,
 * et rien de ce qui circule encore. La même liste que l'export, et ce n'est
 * pas une coïncidence : on ne montre à quelqu'un que ce qu'on pourrait
 * envoyer à la paie. Une recommandation encore refusable lui annoncerait un
 * montant que personne n'a accordé (`HRP-065`, même raison).
 */
export const STATUTS_VISIBLES_PAR_L_EMPLOYE = STATUTS_EXPORTABLES;

export const MOTIF_ANNULATION_VERSEMENT_MIN = 10;
export const MOTIF_ANNULATION_VERSEMENT_MAX = 1000;

export const REFUS_VERSEMENT_PRIME = {
  /** `CA-2` — seule une prime autorisée se constate versée. */
  NON_AUTORISEE: 'prime-versement-non-autorisee',
  /** `CA-8` — seule une prime versée voit sa confirmation annulée. */
  NON_VERSEE: 'prime-versement-non-versee',
  /** Un versement constaté n'a pas lieu demain. */
  DATE_FUTURE: 'prime-versement-date-future',
  /** Un versement ne précède pas l'autorisation qui le permet. */
  DATE_AVANT_AUTORISATION: 'prime-versement-date-avant-autorisation',
  /** `RG-PRI-03` — nul ne traite sa propre prime, versement compris. */
  PROPRE_DOSSIER: 'prime-versement-propre-dossier',
  /**
   * `CA-5` — son propre historique ne se lit pas par la fiche : il s'y
   * verrait des primes encore en circuit, que `CA-4` réserve à la politique
   * de l'entreprise. Mon espace est la porte (`/moi/primes`).
   */
  PROPRE_HISTORIQUE: 'prime-historique-propre-dossier',
} as const;

const dateCivile = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/** `CA-3` — la date de versement est **obligatoire** : c'est le fait déclaré. */
export const confirmerVersementSchema = z.object({ dateVersement: dateCivile }).strict();

export type ConfirmerVersementInput = z.infer<typeof confirmerVersementSchema>;

/** `CA-8` — défaire une confirmation se justifie toujours (`HRP-062`, `HRP-087`). */
export const annulerVersementSchema = z
  .object({
    motif: z
      .string()
      .trim()
      .min(MOTIF_ANNULATION_VERSEMENT_MIN)
      .max(MOTIF_ANNULATION_VERSEMENT_MAX),
  })
  .strict();

export type AnnulerVersementInput = z.infer<typeof annulerVersementSchema>;

/**
 * `CA-1` — le filtre d'un export. **Aucun sélecteur de statut hors de la
 * liste** : `.strict()` refuse ce qu'il ne connaît pas plutôt que de
 * l'ignorer (`HRP-072`, `HRP-081`), et l'énumération ne laisse passer que
 * les statuts exportables.
 */
export const exportPrimesSchema = z
  .object({
    exercice: z.coerce.number().int().min(2000).max(2100).optional(),
    statut: z.enum(STATUTS_EXPORTABLES).optional(),
  })
  .strict();

export type ExportPrimesInput = z.infer<typeof exportPrimesSchema>;

/** `CA-4` — la politique de visibilité de l'entreprise, fermée par défaut. */
export const visibilitePrimesSchema = z.object({ visibleParEmploye: z.boolean() }).strict();

export type VisibilitePrimes = z.infer<typeof visibilitePrimesSchema>;

/** `CA-5` — une prime de l'historique d'un dossier, tous exercices confondus. */
export interface PrimeHistorique {
  recommandationId: string;
  campagneId: string;
  campagneNom: string;
  exercice: number;
  departementNom: string;
  statut: StatutRecommandationPrime;
  montantCentimes: number | null;
  montantSuggereCentimes: number | null;
  scorePourCent: number | null;
  /** ISO. */
  autoriseeLe: string | null;
  /** Date civile `AAAA-MM-JJ` : le fait déclaré, pas l'heure de la saisie. */
  verseeLe: string | null;
}

export interface HistoriquePrimes {
  devise: string;
  /** Du plus récent exercice au plus ancien. */
  primes: readonly PrimeHistorique[];
}

/**
 * `CA-4` — une de mes primes.
 *
 * Le statut est **restreint par le type** à ce qui est décidé : il n'existe
 * aucune valeur par laquelle « recommandée » ou « validée RH » entrerait
 * dans la réponse (`HRP-072`, `HRP-090`, même technique). Ni score, ni
 * suggestion, ni justification : ce que l'employé lit est une décision, pas
 * l'instruction qui l'a précédée.
 */
export interface MaPrime {
  recommandationId: string;
  campagneNom: string;
  exercice: number;
  statut: StatutExportable;
  montantCentimes: number;
  autoriseeLe: string | null;
  verseeLe: string | null;
}

/**
 * `CA-4` — **une forme et non un filtre** (`HRP-090`) : une entreprise qui
 * ne publie pas les primes rend un autre type, sans aucun champ où un
 * montant entrerait.
 */
export type MesPrimes =
  { visible: false } | { visible: true; devise: string; primes: readonly MaPrime[] };

/** Le résultat d'une confirmation ou d'une annulation. */
export interface VersementPrime {
  recommandationId: string;
  statut: StatutExportable;
  verseeLe: string | null;
}

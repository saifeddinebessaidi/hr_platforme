import { z } from 'zod';

/**
 * Authentification unique par fournisseur d'entreprise (`HRP-133`,
 * `NFR-SEC-03`).
 *
 * La configuration est **par entreprise** : chaque tenant déclare son
 * fournisseur, et c'est le **point d'entrée** — sous-domaine ou identifiant
 * d'entreprise — qui désigne le tenant **avant** la redirection (`CA-7`).
 * Deux entreprises qui partagent un fournisseur n'ont donc rien en commun
 * dans la plateforme : la tentative porte son tenant, et le retour du
 * fournisseur n'a pas voix au chapitre sur ce point.
 */

export const PROTOCOLES_SSO = ['OIDC', 'SAML'] as const;
export type ProtocoleSso = (typeof PROTOCOLES_SSO)[number];

/** Domaines de messagerie autorisés, au plus (`CA-3`). */
export const DOMAINES_SSO_MAX = 20;
/** Comptes de secours désignés, au plus (`CA-4`). */
export const COMPTES_SECOURS_MAX = 10;
/** Durée de vie d'une tentative de connexion — le temps de passer chez le fournisseur. */
export const DUREE_TENTATIVE_SSO_MS = 10 * 60 * 1000;
/** Tolérance d'horloge sur les dates d'une assertion ou d'un jeton. */
export const TOLERANCE_HORLOGE_SSO_MS = 2 * 60 * 1000;
/** Certificat qui expire dans moins de trente jours : signalé, jamais bloqué. */
export const ALERTE_CERTIFICAT_JOURS = 30;

/**
 * Une adresse de fournisseur : `https`, sauf pour un fournisseur de test
 * joint sur le poste lui-même. Un point d'accès en clair ferait transiter le
 * jeton d'identité — ou le secret du client — sans protection.
 */
export function urlFournisseurValide(brute: string): boolean {
  let url: URL;
  try {
    url = new URL(brute);
  } catch {
    return false;
  }
  if (url.hostname === '' || url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

const urlFournisseur = z
  .string()
  .trim()
  .max(2048)
  .refine(urlFournisseurValide, { params: { rule: 'url-fournisseur' } });

/**
 * Un domaine de messagerie, en minuscules : `exemple.fr`, jamais une adresse
 * ni un motif. Un joker (`*.exemple.fr`) aurait laissé entrer un
 * sous-domaine que l'entreprise ne contrôle pas.
 */
export const DOMAINE_MESSAGERIE =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const domaine = z
  .string()
  .trim()
  .toLowerCase()
  .refine((valeur) => DOMAINE_MESSAGERIE.test(valeur), { params: { rule: 'domaine-messagerie' } });

/** Le domaine d'une adresse, ou `null` si l'adresse n'en a pas de lisible. */
export function domaineDeLAdresse(adresse: string): string | null {
  const arobase = adresse.lastIndexOf('@');
  if (arobase <= 0 || arobase === adresse.length - 1) return null;
  return adresse
    .slice(arobase + 1)
    .trim()
    .toLowerCase();
}

/** L'adresse appartient-elle à un des domaines déclarés ? Égalité stricte. */
export function domaineAutorise(adresse: string, domaines: readonly string[]): boolean {
  const d = domaineDeLAdresse(adresse);
  return d !== null && domaines.includes(d);
}

const commun = {
  domaines: z
    .array(domaine)
    .min(1)
    .max(DOMAINES_SSO_MAX)
    .refine((liste) => new Set(liste).size === liste.length, {
      params: { rule: 'domaines-en-double' },
    }),
  /**
   * `CA-3` — créer un compte à une identité inconnue du domaine. **Faux par
   * défaut** : sans lui, n'importe quel salarié du domaine entrerait dans la
   * plateforme.
   */
  approvisionnement: z.boolean(),
  /**
   * `CA-4` — les comptes qui gardent leur mot de passe. Désignés
   * **nommément** : « tout administrateur » aurait laissé un mot de passe à
   * des comptes dont personne ne se souvient, ce que le SSO existe pour
   * retirer.
   */
  comptesSecours: z.array(z.uuid()).max(COMPTES_SECOURS_MAX),
  active: z.boolean(),
};

/**
 * La configuration s'envoie **en entier** (`PUT`, jamais `PATCH` —
 * `HRP-024`, `HRP-098`). Seuls le secret du client et le certificat sont
 * facultatifs : absents, ceux qui sont enregistrés sont conservés — l'écran
 * ne les relit pas, il ne peut donc pas les renvoyer.
 */
export const configurationSsoSchema = z.discriminatedUnion('protocole', [
  z
    .object({
      protocole: z.literal('OIDC'),
      emetteur: urlFournisseur,
      clientId: z.string().trim().min(1).max(255),
      clientSecret: z.string().min(1).max(1024).optional(),
      pointAutorisation: urlFournisseur,
      pointJeton: urlFournisseur,
      pointCles: urlFournisseur,
      ...commun,
    })
    .strict(),
  z
    .object({
      protocole: z.literal('SAML'),
      /** Identifiant d'entité du fournisseur (`Issuer` attendu). */
      emetteur: z.string().trim().min(1).max(1024),
      pointConnexion: urlFournisseur,
      /**
       * Certificat de signature, PEM. Le seul qui fasse foi : `KeyInfo` est
       * ignoré. Absent : celui qui est enregistré est conservé, comme le
       * secret OIDC.
       */
      certificat: z.string().trim().min(1).max(16_384).optional(),
      /** Attribut qui porte l'adresse ; nul = `NameID` puis les noms usuels. */
      attributEmail: z.string().trim().min(1).max(255).nullable(),
      ...commun,
    })
    .strict(),
]);
export type ConfigurationSsoInput = z.infer<typeof configurationSsoSchema>;

/** Désactiver d'un geste — le cas de `CA-5`, depuis le compte de secours. */
export const activationSsoSchema = z.object({ active: z.boolean() }).strict();

/**
 * Refus de configuration — un code par règle (`HRP-061`), 422 : la saisie est
 * en cause.
 */
export const REFUS_CONFIGURATION_SSO = {
  /** `CA-4` — activer sans compte de secours. */
  SECOURS_REQUIS: 'sso-secours-requis',
  /** Un compte désigné ne peut pas servir de secours (motif dans `params`). */
  SECOURS_INELIGIBLE: 'sso-secours-ineligible',
  SECRET_REQUIS: 'sso-secret-requis',
  CERTIFICAT_REQUIS: 'sso-certificat-requis',
  CERTIFICAT_INVALIDE: 'sso-certificat-invalide',
  /** Activer avant d'avoir configuré quoi que ce soit. */
  NON_CONFIGURE: 'sso-non-configure',
} as const;

/**
 * Pourquoi un compte ne peut pas servir de secours. **Trois motifs**, parce
 * que trois corrections : réactiver, donner le droit, choisir un mot de passe.
 */
export const MOTIFS_SECOURS_INELIGIBLE = ['INACTIF', 'SANS_DROIT', 'SANS_MOT_DE_PASSE'] as const;
export type MotifSecoursIneligible = (typeof MOTIFS_SECOURS_INELIGIBLE)[number];

/**
 * Pourquoi une connexion par le fournisseur n'a pas abouti. Le motif voyage
 * jusqu'à l'écran de connexion (`?sso=…`) — **jamais** un détail technique :
 * « signature invalide » n'aide pas l'utilisateur et renseignerait un
 * attaquant ; le détail est au journal.
 */
export const MOTIFS_ECHEC_SSO = [
  /** Aucun fournisseur actif pour cette entreprise (ou entreprise inconnue). */
  'INDISPONIBLE',
  'ENTREPRISE_SUSPENDUE',
  /** Tentative inconnue, expirée, déjà servie, ou ouverte dans un autre navigateur. */
  'TENTATIVE_INVALIDE',
  'FOURNISSEUR_INJOIGNABLE',
  /** Réponse du fournisseur rejetée (signature, dates, audience…) — `CA-8`. */
  'REPONSE_INVALIDE',
  /** Le fournisseur ne garantit pas l'adresse. */
  'ADRESSE_NON_VERIFIEE',
  'DOMAINE_NON_AUTORISE',
  /** `CA-2` — aucun compte, et l'approvisionnement est fermé. */
  'COMPTE_INCONNU',
  /** `CA-9` — le compte existe mais l'accès a été coupé. */
  'COMPTE_DESACTIVE',
  /** Le compte est déjà rattaché à une autre identité du fournisseur. */
  'IDENTITE_DIFFERENTE',
] as const;
export type MotifEchecSso = (typeof MOTIFS_ECHEC_SSO)[number];

export function motifEchecSso(brut: string | null | undefined): MotifEchecSso | null {
  return (MOTIFS_ECHEC_SSO as readonly string[]).includes(brut ?? '')
    ? (brut as MotifEchecSso)
    : null;
}

/** Chemin public qui démarre la connexion — l'écran de connexion y pointe. */
export const SSO_DEMARRER_CHEMIN = '/auth/sso/demarrer';

/** Un compte de secours, tel que l'écran le montre. */
export interface CompteSecoursVue {
  userId: string;
  email: string;
  /** `null` : le compte peut servir de secours. */
  motif: MotifSecoursIneligible | null;
}

/** Ce que l'entreprise donne à son fournisseur pour déclarer la plateforme. */
export interface ParametresPlateformeSso {
  /** OIDC — adresse de retour à déclarer chez le fournisseur. */
  redirectUri: string;
  /** SAML — identifiant d'entité de la plateforme (audience attendue). */
  entityId: string;
  /** SAML — service consommateur d'assertions. */
  acsUrl: string;
}

export interface CertificatSsoVue {
  sujet: string;
  expireLe: string;
  /** Empreinte SHA-256, en hexadécimal séparé par `:`. */
  empreinte: string;
  /** Expire dans moins de `ALERTE_CERTIFICAT_JOURS` jours, ou a expiré. */
  bientotExpire: boolean;
}

export const AVERTISSEMENTS_SSO = [
  /** SSO actif sans compte de secours utilisable : une panne verrouillerait l'entreprise. */
  'SECOURS_INUTILISABLE',
  'CERTIFICAT_BIENTOT_EXPIRE',
] as const;
export type AvertissementSso = (typeof AVERTISSEMENTS_SSO)[number];

export type ConfigurationSsoVue =
  | { configuree: false; plateforme: ParametresPlateformeSso; modifiable: boolean }
  | {
      configuree: true;
      plateforme: ParametresPlateformeSso;
      modifiable: boolean;
      protocole: ProtocoleSso;
      emetteur: string;
      /** OIDC. */
      clientId: string | null;
      /** Le secret n'est **jamais** rendu : on dit seulement qu'il existe. */
      secretEnregistre: boolean;
      pointAutorisation: string | null;
      pointJeton: string | null;
      pointCles: string | null;
      /** SAML. */
      pointConnexion: string | null;
      certificat: CertificatSsoVue | null;
      attributEmail: string | null;
      domaines: readonly string[];
      approvisionnement: boolean;
      active: boolean;
      activeLe: string | null;
      comptesSecours: readonly CompteSecoursVue[];
      avertissements: readonly AvertissementSso[];
    };

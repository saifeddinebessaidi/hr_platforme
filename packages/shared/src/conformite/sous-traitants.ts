/**
 * Sous-traitants ultérieurs de la plateforme (`HRP-137`, `CA-6`, `NFR-CMP-01`).
 *
 * Trois décisions portent ce fichier.
 *
 * **L'entreprise cliente est responsable du traitement, l'éditeur est son
 * sous-traitant** : les fournisseurs recensés ici sont donc des sous-traitants
 * *ultérieurs*, ceux à qui l'éditeur confie une part de ce que le client lui a
 * confié. Le fournisseur d'identité d'une entreprise (`HRP-133`) et son outil
 * de paie (`HRP-134`) n'y figurent pas : c'est le client qui les choisit et
 * qui les fait entrer, la plateforme n'y envoie rien de sa propre initiative.
 *
 * **Le registre est une déclaration de code, et le document est rendu
 * depuis elle** (`docs/conformite/registre-traitements.md`, régénéré par
 * `pnpm conformite`). Un tableau tenu à la main se périme à la première
 * bascule ; c'est la même raison qui fait lire le catalogue de permissions
 * plutôt que son miroir en base (`HRP-098`).
 *
 * **Un fournisseur prévu peut être incomplet, un fournisseur en service non.**
 * Tant que tout tourne sur le poste, aucun contrat n'existe à documenter, et
 * rendre le contrôle rouge pour cela le ferait ignorer ; mais le jour où
 * `HRP-138` passe un fournisseur `EN_SERVICE`, son contrat, sa région et la
 * question du transfert deviennent exigibles — le report ne peut pas
 * s'oublier lui-même (`HRP-100`, même mécanique).
 */

export const CODES_SOUS_TRAITANT = [
  'hebergement_applicatif',
  'base_de_donnees',
  'stockage_fichiers',
  'courriel_transactionnel',
  'modele_ia',
] as const;

export type CodeSousTraitant = (typeof CODES_SOUS_TRAITANT)[number];

/**
 * `EN_SERVICE` : des données y transitent aujourd'hui. `PREVU` : le rôle
 * existe, le fournisseur n'est pas encore branché. `NON_RETENU` : le rôle est
 * tenu **dans** la plateforme, sans tiers — c'est une réponse, et elle se dit.
 */
export const STATUTS_SOUS_TRAITANT = ['EN_SERVICE', 'PREVU', 'NON_RETENU'] as const;

export type StatutSousTraitant = (typeof STATUTS_SOUS_TRAITANT)[number];

export interface ContratSousTraitance {
  /** Référence du contrat ou de l'accord de traitement (DPA). */
  reference: string;
  /** Date civile de signature, `AAAA-MM-JJ`. */
  signeLe: string;
}

export interface SousTraitant {
  code: CodeSousTraitant;
  role: string;
  /** Ce qui lui est confié — en catégories, jamais en champs. */
  donnees: string;
  statut: StatutSousTraitant;
  fournisseur: string | null;
  /** Région d'hébergement, telle que le contrat la fixe. */
  region: string | null;
  contrat: ContratSousTraitance | null;
  /**
   * Les données quittent-elles l'Espace économique européen ? `null` tant
   * qu'aucun contrat ne permet de répondre — et non `false` par défaut, qui
   * affirmerait ce que personne n'a vérifié.
   */
  transfertHorsEee: boolean | null;
  /** Le ticket qui branche ou décide ce fournisseur. */
  ticket: string;
  /** Ce qui tient le rôle aujourd'hui, sur le poste. */
  aujourdhui: string;
}

/** Le registre — **total**, une entrée par rôle (`HRP-095`, même technique). */
export const SOUS_TRAITANTS: Readonly<Record<CodeSousTraitant, SousTraitant>> = {
  hebergement_applicatif: {
    code: 'hebergement_applicatif',
    role: "Hébergement de l'API et de l'application web",
    donnees: "Toutes les données traitées par la plateforme, en transit et en mémoire d'exécution",
    statut: 'PREVU',
    fournisseur: null,
    region: null,
    contrat: null,
    transfertHorsEee: null,
    ticket: 'HRP-138',
    aujourdhui: 'Poste de développement, aucun hébergeur',
  },
  base_de_donnees: {
    code: 'base_de_donnees',
    role: 'Base PostgreSQL managée — base partagée et bases dédiées (`HRP-136`)',
    donnees: 'Toutes les données persistées, sauvegardes comprises',
    statut: 'PREVU',
    fournisseur: 'Neon',
    region: null,
    contrat: null,
    transfertHorsEee: null,
    ticket: 'HRP-138',
    aujourdhui: 'Instance PostgreSQL 16 du poste, port 5433',
  },
  stockage_fichiers: {
    code: 'stockage_fichiers',
    role: 'Stockage objet des fichiers chiffrés (`HRP-044`)',
    donnees: 'Documents des employés et pièces jointes, chiffrés AES-256-GCM avant envoi',
    statut: 'PREVU',
    fournisseur: null,
    region: null,
    contrat: null,
    transfertHorsEee: null,
    ticket: 'HRP-138',
    aujourdhui: 'Disque local derrière l’interface `StockageObjet`',
  },
  courriel_transactionnel: {
    code: 'courriel_transactionnel',
    role: 'Envoi des courriels transactionnels (`HRP-029`, `HRP-066`)',
    donnees:
      'Adresse du destinataire et gabarit unique sans donnée RH ; pièce jointe des rapports planifiés si l’entreprise l’autorise (`HRP-129`)',
    statut: 'PREVU',
    fournisseur: 'Brevo',
    region: null,
    contrat: null,
    transfertHorsEee: null,
    ticket: 'HRP-138',
    aujourdhui:
      'Transport `fournisseur` (API Brevo) branché, actif en production avec `MAIL_TRANSPORT=fournisseur` ; « fichier » imposé hors production. Passer `EN_SERVICE` avec la référence du DPA Brevo, la région et le transfert.',
  },
  modele_ia: {
    code: 'modele_ia',
    role: 'Assistance par modèle de langage (`HRP-130`, `HRP-131`)',
    donnees: 'Aucune : les deux fournisseurs livrés s’exécutent dans la plateforme',
    statut: 'NON_RETENU',
    fournisseur: null,
    region: null,
    contrat: null,
    transfertHorsEee: false,
    ticket: 'HRP-130',
    aujourdhui: 'Fournisseurs locaux `LOCAL_LEXICAL` et `LOCAL_GABARITS`',
  },
};

export const CHAMPS_DOCUMENTATION_SOUS_TRAITANT = [
  'fournisseur',
  'region',
  'contrat',
  'transfertHorsEee',
] as const;

export type ChampDocumentationSousTraitant = (typeof CHAMPS_DOCUMENTATION_SOUS_TRAITANT)[number];

/**
 * Ce qui manque pour que `CA-6` tienne sur ce fournisseur — liste vide quand
 * il est documenté ou sans objet.
 */
export function documentationManquante(
  sousTraitant: SousTraitant,
): ChampDocumentationSousTraitant[] {
  if (sousTraitant.statut === 'NON_RETENU') return [];
  return CHAMPS_DOCUMENTATION_SOUS_TRAITANT.filter((champ) => sousTraitant[champ] === null);
}

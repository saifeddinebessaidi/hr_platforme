/**
 * Import en masse des employés (HRP-047).
 *
 * L'exigence centrale est `TST-030` : **aucune importation partielle
 * silencieuse**. Le fichier est validé en entier avant qu'une ligne ne soit
 * écrite, et ce qui est refusé est nommé — numéro de ligne, colonne, nature.
 * L'utilisateur corrige son fichier et recommence ; il ne cherche pas ce qui
 * est passé et ce qui ne l'est pas.
 *
 * Tout ce fichier est **pur**. Un import se juge sur ses refus, et un refus
 * doit pouvoir s'éprouver sur une chaîne de caractères, sans base ni fichier.
 */

import { z } from 'zod';
import { CSV_BOM, ligneCsv } from '../export/csv';
import { creerEmployeSchema, type Genre } from './employe.schema';
import type { RegimeHoraire } from './rythme';

// ---------------------------------------------------------------------------
// Encodage — la première erreur d'un tableur français
// ---------------------------------------------------------------------------

export const ENCODAGES = ['utf-8', 'windows-1252'] as const;

export type Encodage = (typeof ENCODAGES)[number];

/**
 * Devine l'encodage d'un contenu texte.
 *
 * Deux cas, et seulement deux, parce que ce sont ceux qu'un tableur
 * francophone produit : UTF-8, et Windows-1252 quand « Enregistrer sous CSV »
 * a été cliqué sur un Excel d'avant 2016.
 *
 * La détection est **par l'échec** : si le contenu se décode en UTF-8 strict,
 * c'est de l'UTF-8 — la probabilité qu'un texte Windows-1252 forme par hasard
 * des séquences UTF-8 valides sur tout un fichier est négligeable. Sinon c'est
 * du Windows-1252, qui accepte n'importe quel octet et ne peut donc jamais
 * échouer : l'ordre des essais n'est pas interchangeable.
 */
export function detecterLEncodage(octets: Uint8Array): Encodage {
  // Marque d'ordre d'octets UTF-8 : la question ne se pose plus.
  if (octets.length >= 3 && octets[0] === 0xef && octets[1] === 0xbb && octets[2] === 0xbf) {
    return 'utf-8';
  }

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(octets);
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

/** Décode un contenu, marque d'ordre d'octets retirée. */
export function decoder(octets: Uint8Array, encodage: Encodage): string {
  const texte = new TextDecoder(encodage).decode(octets);
  return texte.charCodeAt(0) === 0xfeff ? texte.slice(1) : texte;
}

// ---------------------------------------------------------------------------
// Analyse CSV
// ---------------------------------------------------------------------------

/**
 * Séparateur du fichier, **deviné sur la ligne d'en-têtes**.
 *
 * Le point-virgule d'abord : c'est ce qu'un tableur francophone écrit, la
 * virgule étant chez lui un séparateur décimal. Départagés au nombre de
 * colonnes produites — un fichier à une seule colonne n'est pas un import.
 */
export function detecterLeSeparateur(premiereLigne: string): string {
  const candidats = [';', ',', '\t'];
  let meilleur = ';';
  let colonnes = 0;

  for (const candidat of candidats) {
    const compte = decouper(premiereLigne, candidat).length;
    if (compte > colonnes) {
      colonnes = compte;
      meilleur = candidat;
    }
  }
  return meilleur;
}

/** Découpe une ligne CSV en respectant les guillemets et les `""` échappés. */
function decouper(ligne: string, separateur: string): string[] {
  const cellules: string[] = [];
  let courante = '';
  let entreGuillemets = false;

  for (let index = 0; index < ligne.length; index += 1) {
    const caractere = ligne[index];

    if (entreGuillemets) {
      if (caractere === '"') {
        if (ligne[index + 1] === '"') {
          courante += '"';
          index += 1;
        } else {
          entreGuillemets = false;
        }
      } else {
        courante += caractere;
      }
      continue;
    }

    if (caractere === '"') entreGuillemets = true;
    else if (caractere === separateur) {
      cellules.push(courante);
      courante = '';
    } else courante += caractere;
  }

  cellules.push(courante);
  return cellules.map((cellule) => cellule.trim());
}

export interface FichierAnalyse {
  entetes: string[];
  /** Les lignes de données, sans l'en-tête ni les lignes vides. */
  lignes: string[][];
  /** Numéro de chaque ligne tel que le tableur l'affiche, lignes vides comptées. */
  numeros: number[];
  separateur: string;
}

/**
 * Analyse un CSV.
 *
 * Les lignes **vides sont ignorées** : un tableur en laisse souvent une à la
 * fin, et la signaler comme fautive ferait chercher une erreur qui n'existe
 * pas. Les sauts de ligne à l'intérieur d'une cellule entre guillemets ne sont
 * pas gérés — ils n'apparaissent pas dans un export d'employés, et les
 * accepter demanderait un analyseur par caractère sur tout le fichier.
 */
export function analyserCsv(texte: string): FichierAnalyse {
  const [entete, ...donnees] = texte
    .split(/\r?\n/)
    .map((brut, index) => ({ brut, numero: index + 1 }))
    .filter(({ brut }) => brut.trim().length > 0);
  if (entete === undefined) return { entetes: [], lignes: [], numeros: [], separateur: ';' };

  const separateur = detecterLeSeparateur(entete.brut);

  return {
    entetes: decouper(entete.brut, separateur),
    lignes: donnees.map(({ brut }) => decouper(brut, separateur)),
    numeros: donnees.map(({ numero }) => numero),
    separateur,
  };
}

// ---------------------------------------------------------------------------
// Correspondance des colonnes — CA-5
// ---------------------------------------------------------------------------

/** Champ importable, avec les en-têtes qu'on lui reconnaît. */
export interface ColonneImport {
  champ: string;
  obligatoire: boolean;
  /** En-têtes reconnus automatiquement, déjà normalisés. */
  alias: readonly string[];
}

/** Normalise un en-tête pour la comparaison : minuscules, sans accents ni ponctuation. */
export function normaliserEntete(entete: string): string {
  return entete
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Marque la ligne d'exemple du modèle à télécharger. L'import la saute : qui
 * remplit le modèle sans effacer l'exemple ne doit pas embaucher « Amira ».
 */
export const MATRICULE_EXEMPLE = 'EXEMPLE';

export const COLONNES_IMPORT: readonly ColonneImport[] = [
  // Vide : le matricule est attribué à l'écriture.
  { champ: 'matricule', obligatoire: false, alias: ['matricule', 'id', 'identifiant', 'numero'] },
  { champ: 'prenom', obligatoire: true, alias: ['prenom', 'firstname'] },
  { champ: 'nom', obligatoire: true, alias: ['nom', 'lastname', 'nomdefamille'] },
  {
    champ: 'emailPro',
    obligatoire: true,
    alias: ['emailpro', 'email', 'adresseprofessionnelle', 'mail', 'courriel'],
  },
  { champ: 'poste', obligatoire: true, alias: ['poste', 'intitule', 'fonction', 'jobtitle'] },
  { champ: 'departement', obligatoire: true, alias: ['departement', 'service', 'department'] },
  { champ: 'site', obligatoire: true, alias: ['site', 'etablissement', 'lieu', 'bureau'] },
  { champ: 'dateEmbauche', obligatoire: true, alias: ['dateembauche', 'embauche', 'datedentree'] },
  { champ: 'equipe', obligatoire: false, alias: ['equipe', 'team'] },
  { champ: 'genre', obligatoire: false, alias: ['genre', 'sexe', 'civilite', 'gender'] },
  {
    champ: 'dateNaissance',
    obligatoire: false,
    alias: ['datedenaissance', 'datenaissance', 'naissance', 'birthdate'],
  },
  { champ: 'regimeHeures', obligatoire: false, alias: ['regime', 'regimeheures', 'heures'] },
  { champ: 'grade', obligatoire: false, alias: ['grade', 'niveau', 'echelon'] },
  /**
   * Le manager, **désigné par matricule ou par adresse** — jamais par un
   * identifiant interne, que personne n'a dans son tableur.
   */
  { champ: 'manager', obligatoire: false, alias: ['manager', 'responsable', 'superieur', 'n1'] },
  { champ: 'telephone', obligatoire: false, alias: ['telephone', 'tel', 'phone'] },
];

/** En-têtes du modèle, dans l'ordre où l'on remplit une ligne. */
const ENTETES_MODELE: Readonly<Record<string, string>> = {
  matricule: 'Matricule',
  prenom: 'Prénom',
  nom: 'Nom',
  emailPro: 'Email',
  genre: 'Genre',
  dateNaissance: 'Date de naissance',
  departement: 'Département',
  equipe: 'Équipe',
  poste: 'Poste',
  grade: 'Grade',
  site: 'Site',
  manager: 'Manager',
  dateEmbauche: 'Date embauche',
  regimeHeures: 'Régime',
  telephone: 'Téléphone',
};

/** Valeurs de l'entreprise reprises dans la ligne d'exemple. */
export interface ReferencesModele {
  departement?: string | undefined;
  equipe?: string | undefined;
  poste?: string | undefined;
  grade?: string | undefined;
  site?: string | undefined;
}

/**
 * Le modèle à télécharger : une ligne d'en-têtes que l'import reconnaît sans
 * réglage, et une ligne d'exemple qu'il saute (`MATRICULE_EXEMPLE`).
 */
export function modeleImportCsv(references: ReferencesModele, dateEmbauche: string): string {
  const exemple: Readonly<Record<string, string>> = {
    matricule: MATRICULE_EXEMPLE,
    prenom: 'Amira',
    nom: 'Trabelsi',
    emailPro: 'amira.trabelsi@exemple.com',
    genre: 'Femme',
    dateNaissance: '15/04/1995',
    departement: references.departement ?? 'Tech',
    equipe: references.equipe ?? '',
    poste: references.poste ?? 'Développeur',
    grade: references.grade ?? '',
    site: references.site ?? 'Siège',
    manager: '',
    dateEmbauche: dateEmbauche.split('-').reverse().join('/'),
    regimeHeures: '40',
    telephone: '',
  };
  const champs = Object.keys(ENTETES_MODELE);
  return (
    CSV_BOM +
    ligneCsv(champs.map((champ) => ENTETES_MODELE[champ] ?? champ)) +
    ligneCsv(champs.map((champ) => exemple[champ] ?? ''))
  );
}

/** Correspondance choisie : champ → index de colonne dans le fichier. */
export type Correspondance = Readonly<Record<string, number>>;

/**
 * Associe automatiquement ce qui peut l'être (`CA-5`).
 *
 * Ce qui n'est pas reconnu reste à associer à la main — et c'est le cas
 * normal, pas l'exception : chaque entreprise nomme ses colonnes à sa façon.
 */
export function correspondanceAutomatique(entetes: readonly string[]): Correspondance {
  const normalises = entetes.map(normaliserEntete);
  const correspondance: Record<string, number> = {};

  for (const colonne of COLONNES_IMPORT) {
    const index = normalises.findIndex((entete) => colonne.alias.includes(entete));
    if (index >= 0) correspondance[colonne.champ] = index;
  }
  return correspondance;
}

/** Champs obligatoires qu'aucune colonne ne renseigne. */
export function champsManquants(correspondance: Correspondance): string[] {
  return COLONNES_IMPORT.filter(
    (colonne) => colonne.obligatoire && correspondance[colonne.champ] === undefined,
  ).map((colonne) => colonne.champ);
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

export const REFUS_IMPORT = {
  /** Le fichier ne porte pas toutes les colonnes obligatoires. */
  COLONNE_MANQUANTE: 'import-colonne-manquante',
  /** La cellule est vide alors que la colonne est obligatoire. */
  VALEUR_REQUISE: 'import-valeur-requise',
  /** La valeur ne passe pas le schéma du dossier (`HRP-036`). */
  VALEUR_INVALIDE: 'import-valeur-invalide',
  /** Le même matricule figure deux fois dans le fichier. */
  DOUBLON_DANS_LE_FICHIER: 'import-doublon-dans-le-fichier',
  /** Le matricule existe déjà dans l'entreprise (`CA-8`). */
  DEJA_PRESENT: 'import-deja-present',
  /** Le département, le site ou le grade cité n'existe pas (`CA-4`). */
  REFERENCE_INCONNUE: 'import-reference-inconnue',
  /** L'adresse figure deux fois dans le fichier. */
  EMAIL_EN_DOUBLE: 'import-email-en-double',
  /** L'adresse est déjà celle d'un autre employé de l'entreprise. */
  EMAIL_DEJA_PRESENT: 'import-email-deja-present',
  /** La date de naissance ne tient pas face à la date d'embauche. */
  NAISSANCE_INCOHERENTE: 'import-naissance-incoherente',
  /** L'offre ne couvre pas autant d'employés. */
  OFFRE_DEPASSEE: 'import-offre-depassee',
  /** Les liens manager du lot forment une boucle (`CA-3`). */
  BOUCLE_MANAGER: 'import-boucle-manager',
  /** Le fichier n'a pas de ligne de données. */
  FICHIER_VIDE: 'import-fichier-vide',
  /** Ni un CSV, ni un classeur `.xlsx` lisible : ancien `.xls`, fichier protégé ou abîmé. */
  FICHIER_ILLISIBLE: 'import-fichier-illisible',
} as const;

/**
 * Ce qui se signale **sans bloquer**. L'employé est importé ; seul son lien
 * manager attend, ou reste à faire sur sa fiche.
 */
export const AVERTISSEMENTS_IMPORT = {
  /** Pas encore dans l'entreprise : le lien se fera à son arrivée. */
  MANAGER_ATTENDU: 'import-manager-attendu',
  /** Ni une adresse ni un matricule : rien ne permettra de le reconnaître. */
  MANAGER_NON_RECONNU: 'import-manager-non-reconnu',
  /** Avec l'organisation en place, ce lien formerait une boucle. */
  MANAGER_EN_BOUCLE: 'import-manager-en-boucle',
} as const;

/** Un nom complet ne désigne personne avec certitude ; une adresse ou un matricule, si. */
export function managerAttendable(reference: string): boolean {
  return reference.length <= 254 && /^\S+$/.test(reference);
}

/** Une erreur, rattachée à **sa** ligne et **sa** colonne (`CA-1`). */
export interface ErreurLigne {
  /** Numéro dans le fichier, en-tête compris : la première donnée est la 2. */
  ligne: number;
  /** Champ visé. Vide quand l'erreur porte sur la ligne entière. */
  champ: string;
  regle: string;
  /** Valeur refusée, reprise telle quelle pour que l'utilisateur la retrouve. */
  valeur?: string;
  /** Lignes complices, pour une boucle ou un doublon. */
  lignesLiees?: number[];
}

/** Ligne acceptée, prête à écrire. */
export interface LigneImport {
  ligne: number;
  /** `null` : à attribuer. */
  matricule: string | null;
  prenom: string;
  nom: string;
  emailPro: string;
  poste: string;
  departement: string;
  equipe: string | null;
  site: string;
  grade: string | null;
  /** Matricule ou adresse du manager, tel que le fichier le désigne. */
  manager: string | null;
  dateEmbauche: string;
  telephone: string | null;
  genre: Genre | null;
  dateNaissance: string | null;
  regimeHeures: RegimeHoraire | null;
}

export interface RapportImport {
  /** Lignes de données lues. */
  lues: number;
  /** Lignes prêtes à être écrites. */
  valides: number;
  erreurs: readonly ErreurLigne[];
  /** Signalés, jamais bloquants. */
  avertissements: readonly ErreurLigne[];
  /** Matricules déjà présents dans l'entreprise (`CA-8`). */
  conflits: readonly string[];
  /** Départements, sites et grades cités mais inconnus (`CA-4`). */
  referencesInconnues: readonly string[];
}

export const ETATS_LIGNE = ['ERREUR', 'A_VERIFIER', 'PRETE'] as const;
export type EtatLigne = (typeof ETATS_LIGNE)[number];

/** Une ligne telle que l'étape de vérification la montre, fautive ou non. */
export interface LigneApercu {
  ligne: number;
  etat: EtatLigne;
  matricule: string;
  prenom: string;
  nom: string;
  emailPro: string;
  poste: string;
  departement: string;
  manager: string;
  dateEmbauche: string;
}

/** Lignes qu'une erreur concerne, complices d'une boucle ou d'un doublon comprises. */
export function lignesEnErreur(erreurs: readonly ErreurLigne[]): Set<number> {
  return new Set(erreurs.flatMap((erreur) => [erreur.ligne, ...(erreur.lignesLiees ?? [])]));
}

/** Rien ne s'écrit tant qu'une seule erreur subsiste (`TST-030`). */
export function importable(rapport: RapportImport): boolean {
  return rapport.erreurs.length === 0 && rapport.lues > 0;
}

// ---------------------------------------------------------------------------
// Anti-boucle sur le lot — CA-3
// ---------------------------------------------------------------------------

/**
 * Boucles de managers **à l'intérieur du lot** (`CA-3`).
 *
 * Elles ne se voient pas ligne par ligne : trois lignes individuellement
 * valides peuvent se désigner en rond. La détection se fait donc sur le lot
 * entier, **avant toute écriture** — refuser au moment d'écrire laisserait la
 * transaction décider, et l'utilisateur sans explication.
 *
 * Rend une erreur par cycle, portant **toutes** les lignes qui le composent :
 * nommer une seule des trois ferait corriger au hasard.
 */
export function detecterLesBoucles(lignes: readonly LigneImport[]): ErreurLigne[] {
  /** Matricule → ligne, pour résoudre les renvois internes au fichier. */
  const parMatricule = new Map<string, LigneImport>();
  const parEmail = new Map<string, LigneImport>();
  for (const ligne of lignes) {
    if (ligne.matricule) parMatricule.set(ligne.matricule.toUpperCase(), ligne);
    parEmail.set(ligne.emailPro.toLowerCase(), ligne);
  }

  const managerDe = (ligne: LigneImport): LigneImport | undefined => {
    if (ligne.manager === null) return undefined;
    const cle = ligne.manager.trim();
    return parMatricule.get(cle.toUpperCase()) ?? parEmail.get(cle.toLowerCase());
  };

  const erreurs: ErreurLigne[] = [];
  const vus = new Set<number>();

  for (const depart of lignes) {
    if (vus.has(depart.ligne)) continue;

    const chemin: LigneImport[] = [];
    const dansLeChemin = new Map<number, number>();
    let courante: LigneImport | undefined = depart;

    while (courante && !vus.has(courante.ligne)) {
      const deja = dansLeChemin.get(courante.ligne);
      if (deja !== undefined) {
        const cycle = chemin.slice(deja);
        erreurs.push({
          ligne: cycle[0]?.ligne ?? courante.ligne,
          champ: 'manager',
          regle: REFUS_IMPORT.BOUCLE_MANAGER,
          lignesLiees: cycle.map((membre) => membre.ligne),
        });
        break;
      }

      dansLeChemin.set(courante.ligne, chemin.length);
      chemin.push(courante);
      courante = managerDe(courante);
    }

    for (const membre of chemin) vus.add(membre.ligne);
  }

  return erreurs;
}

// ---------------------------------------------------------------------------
// Rapport téléchargeable
// ---------------------------------------------------------------------------

/** Schéma de ligne, dérivé de celui du dossier : une seule définition. */
export const ligneImportSchema = creerEmployeSchema.pick({
  matricule: true,
  prenom: true,
  nom: true,
  emailPro: true,
  poste: true,
  dateEmbauche: true,
  genre: true,
  dateNaissance: true,
  regimeHeures: true,
});

export const importOptionsSchema = z.object({
  /** `CA-7` — inviter chaque employé importé. */
  inviter: z.boolean().default(false),
  /** `CA-8` — que faire d'un matricule déjà présent. */
  surConflit: z.enum(['IGNORER', 'METTRE_A_JOUR']).default('IGNORER'),
  /** `CA-4` — créer les départements, sites et grades cités mais absents. */
  creerLesReferences: z.boolean().default(false),
});

export type ImportOptions = z.infer<typeof importOptionsSchema>;

/**
 * Le rapport d'erreurs, **en CSV** (DoD).
 *
 * Téléchargeable parce qu'un import de mille lignes peut en refuser deux
 * cents : les lire à l'écran, les unes après les autres, n'est pas un travail
 * qu'on demande à quelqu'un. Le fichier se trie, se filtre et se met à côté de
 * l'original dans le tableur qui l'a produit.
 *
 * Même encodage et même séparateur que l'export de l'annuaire (`HRP-042`) —
 * un seul dialecte CSV dans la plateforme.
 */
export function rapportCsv(erreurs: readonly ErreurLigne[]): string {
  const entetes = ligneCsv(['Ligne', 'Colonne', 'Erreur', 'Valeur', 'Lignes liées']);

  const corps = erreurs
    .map((erreur) =>
      ligneCsv([
        erreur.ligne,
        erreur.champ,
        erreur.regle,
        erreur.valeur ?? '',
        (erreur.lignesLiees ?? []).join(' '),
      ]),
    )
    .join('');

  return CSV_BOM + entetes + corps;
}

/** Corps d'une analyse ou d'un import : le fichier et sa correspondance. */
export const analyseImportSchema = z.object({
  nomFichier: z.string().trim().min(1).max(255),
  contenuBase64: z.string().min(1),
  /** Champ → index de colonne. Absent : la correspondance est devinée. */
  correspondance: z.record(z.string(), z.int().min(0)).optional(),
});

export type AnalyseImportInput = z.infer<typeof analyseImportSchema>;

export const lancerImportSchema = analyseImportSchema.extend({
  options: importOptionsSchema.default({
    inviter: false,
    surConflit: 'IGNORER',
    creerLesReferences: false,
  }),
});

export type LancerImportInput = z.infer<typeof lancerImportSchema>;

/** Correspondance enregistrée pour un prochain import (`CA-5`). */
export interface CorrespondanceEnregistree {
  correspondance: Correspondance;
  enregistreeLe: string | null;
}

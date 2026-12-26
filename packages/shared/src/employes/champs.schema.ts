/**
 * Champs personnalisés et champs modifiables par l'employé (HRP-035).
 *
 * Deux fonctions liées par une même question : **qu'est-ce qu'un employé a le
 * droit d'écrire sur son propre dossier ?** La réponse par défaut est *rien*,
 * et elle ne s'élargit que par une configuration explicite de l'entreprise.
 *
 * Tout ce fichier est **pur** : aucune base, aucun contexte de requête. C'est
 * voulu — la liste blanche est une règle de sécurité (`RG-EMP-04`, `TST-002`),
 * et une règle de sécurité qui ne s'éprouve qu'avec une base en marche ne
 * s'éprouve pas assez souvent. L'API s'en sert dans sa garde, le web dans son
 * formulaire, et les deux disent alors la même chose sans se recopier.
 *
 * Trois couches, et il faut les trois :
 *
 *  • la **liste noire absolue** (`CHAMPS_RESERVES_RH`) : poste, manager,
 *    salaire, statut… n'entrent jamais dans la liste blanche, pas même par
 *    une erreur de configuration (`CA-3`) ;
 *  • la **liste blanche de l'entreprise** : ce qu'elle a explicitement ouvert,
 *    vide au départ (`CA-1`) ;
 *  • la **validation de la valeur**, construite depuis la configuration
 *    (`CA-4`) — une liste à choix refuse ce qui n'y figure pas.
 *
 * Refuser un champ et refuser une valeur ne sont pas le même refus : le
 * premier est un **403** (ce champ ne vous appartient pas), le second un
 * **422** (ce champ est à vous, mais cette valeur n'en est pas une). Les
 * confondre ferait du formulaire un détecteur de configuration.
 */

import { z } from 'zod';
import { codeStructureSchema, nomStructureSchema } from '../organisation/structure.schema';

// ---------------------------------------------------------------------------
// Champs standard du dossier employé
// ---------------------------------------------------------------------------

/**
 * Champs du dossier qu'une entreprise **peut** ouvrir à l'employé.
 *
 * Vocabulaire fermé, et c'est le point : la liste blanche n'est pas « une
 * chaîne quelconque que l'administrateur tape ». Un nom de champ libre
 * laisserait entrer une faute de frappe qui n'ouvre rien — ou, le jour où le
 * dossier gagne une colonne, un champ que personne n'a décidé d'ouvrir.
 *
 * La table `employee` n'existe qu'avec `HRP-036` : ces clés la **décrivent
 * avant qu'elle existe**, comme `SourcesCitantes` décrit déjà ses colonnes
 * de rattachement (`HRP-033`). `HRP-070`, qui construira l'écran de
 * modification, n'aura pas à rouvrir ce choix.
 */
export const CHAMPS_EMPLOYE_OUVRABLES = [
  'telephone',
  'telephonePersonnel',
  'emailPersonnel',
  'adresse',
  'codePostal',
  'ville',
  'pays',
  'contactUrgenceNom',
  'contactUrgenceLien',
  'contactUrgenceTelephone',
] as const;

export type ChampEmployeOuvrable = (typeof CHAMPS_EMPLOYE_OUVRABLES)[number];

/**
 * Liste noire **absolue** (`RG-EMP-04`, `CA-3`).
 *
 * Ces champs décrivent la place de l'employé dans l'entreprise, pas sa vie
 * courante : les ouvrir reviendrait à le laisser se promouvoir, changer de
 * manager ou se déclarer encore en poste. Ils ne figurent pas dans
 * `CHAMPS_EMPLOYE_OUVRABLES` — ils sont donc déjà hors d'atteinte — et sont
 * **nommés ici en plus**, pour deux raisons : dire *pourquoi* le refus
 * (« réservé aux RH » et non « champ inconnu »), et rester un refus même si
 * quelqu'un ajoutait un jour l'un d'eux aux ouvrables par distraction.
 *
 * Les variantes de nom y figurent aussi : une garde qui ne connaîtrait que
 * `managerId` laisserait passer `manager`.
 */
export const CHAMPS_RESERVES_RH = [
  'poste',
  'posteId',
  'manager',
  'managerId',
  'salaire',
  'salaireBrut',
  'statut',
  'departement',
  'departementId',
  'equipe',
  'equipeId',
  'role',
  'roleId',
  'grade',
  'gradeId',
  'site',
  'siteId',
  'dateEmbauche',
  'dateSortie',
  'matricule',
  'genre',
  'dateNaissance',
  'regimeHeures',
] as const;

export type ChampReserveRh = (typeof CHAMPS_RESERVES_RH)[number];

/**
 * Les mêmes champs, **sans les variantes de nom**, pour l'affichage.
 *
 * L'écran dit *pourquoi* une case est absente — « poste, manager, salaire et
 * statut sont réservés aux RH » (`RG-EMP-04`) — et il n'a aucune raison
 * d'énumérer `posteId` à côté de `poste` : c'est la garde qui a besoin des
 * deux, pas le lecteur.
 */
export const CHAMPS_RESERVES_RH_AFFICHES = [
  'poste',
  'manager',
  'salaire',
  'statut',
  'departement',
  'grade',
  'site',
  'dateEmbauche',
] as const;

const OUVRABLES: ReadonlySet<string> = new Set<string>(CHAMPS_EMPLOYE_OUVRABLES);
const RESERVES: ReadonlySet<string> = new Set<string>(CHAMPS_RESERVES_RH);

/** Le champ est-il réservé aux RH, quoi qu'en dise la configuration ? */
export function estChampReserveRh(cle: string): boolean {
  return RESERVES.has(cle);
}

/** Le champ peut-il figurer dans la liste blanche d'une entreprise ? */
export function estChampOuvrable(cle: string): boolean {
  return OUVRABLES.has(cle) && !RESERVES.has(cle);
}

// ---------------------------------------------------------------------------
// Champs personnalisés
// ---------------------------------------------------------------------------

/**
 * Types d'un champ personnalisé. Miroir de l'énumération PostgreSQL — les
 * valeurs sont en anglais comme le reste du schéma, les libellés affichés
 * sont traduits côté web.
 */
export const CHAMP_TYPES = ['TEXT', 'NUMBER', 'DATE', 'LIST', 'BOOLEAN'] as const;

export type ChampType = (typeof CHAMP_TYPES)[number];

export const champTypeSchema = z.enum(CHAMP_TYPES);

export const LIBELLE_CHAMP_MAX = 120;
export const VALEUR_LISTE_MAX = 80;
export const VALEURS_LISTE_MAX = 50;
export const TEXTE_CHAMP_MAX = 500;
export const ORDRE_CHAMP_MAX = 999;

/** Valeur portée par un champ personnalisé sur un dossier. */
export type ValeurChamp = string | number | boolean | null;

const valeurListeSchema = z.string().trim().min(1).max(VALEUR_LISTE_MAX);

/**
 * Champs communs à la déclaration et à la modification, **sans valeur par
 * défaut**.
 *
 * La nuance n'est pas cosmétique : une valeur par défaut survit à `.partial()`
 * et transforme une modification partielle en réécriture complète — envoyer
 * `{ sensible: true }` refermerait au passage `modifiableParEmploye`, qui
 * n'était pas dans la requête. Les défauts sont donc posés uniquement sur le
 * schéma de création, où ils ont un sens.
 */
const champsCommuns = {
  libelle: nomStructureSchema,
  /** Saisie exigée sur le dossier. Sans effet sur le droit de la modifier. */
  obligatoire: z.boolean(),
  /**
   * Champ confidentiel (`CA-5`).
   *
   * Lu par les seuls détenteurs de `employes.champ_sensible.consulter`, et
   * **absent** de la réponse pour les autres — masqué, il dirait déjà qu'il
   * existe et qu'il est rempli.
   */
  sensible: z.boolean(),
  /**
   * Ouvert à l'employé sur son propre dossier.
   *
   * Un champ personnalisé n'a pas d'équivalent dans la liste noire : il est
   * créé par l'entreprise, qui décide en le créant. Un champ **sensible** ne
   * s'ouvre pas pour autant à l'écriture — on ne confie pas à l'employé un
   * champ qu'il n'a pas le droit de relire.
   */
  modifiableParEmploye: z.boolean(),
  /** Valeurs admises. Exigées par le type `LIST`, interdites ailleurs. */
  valeursPossibles: z.array(valeurListeSchema).max(VALEURS_LISTE_MAX).optional(),
  /** Rang d'affichage sur le dossier. */
  ordre: z.int().min(0).max(ORDRE_CHAMP_MAX),
};

/** Codes de refus, portés par `details[].rule` (`HRP-007`). */
export const REFUS_CHAMPS = {
  /** Le champ est réservé aux RH et ne s'ouvre jamais (`CA-3`). */
  CHAMP_RESERVE_RH: 'champ-reserve-rh',
  /** Le champ n'existe pas au catalogue du dossier. */
  CHAMP_INCONNU: 'champ-inconnu',
  /** Le champ existe, mais l'entreprise ne l'a pas ouvert à l'employé (`CA-1`). */
  CHAMP_NON_MODIFIABLE: 'champ-non-modifiable',
  /** Un champ de type liste doit énumérer ses valeurs. */
  VALEURS_LISTE_REQUISES: 'valeurs-liste-requises',
  /** Les autres types n'en portent pas. */
  VALEURS_LISTE_INTERDITES: 'valeurs-liste-interdites',
  /** Un champ sensible ne s'ouvre pas à l'écriture de l'employé. */
  SENSIBLE_NON_MODIFIABLE: 'champ-sensible-non-modifiable',
  /** Le code est déjà porté par un autre champ de l'entreprise. */
  CODE_EN_DOUBLE: 'champ-code-en-double',
  /**
   * Un champ déclaré obligatoire n'est pas renseigné sur le dossier
   * (`HRP-039`, CA-5).
   *
   * Nommé plutôt que laissé au `invalid_type` de Zod : l'écran doit pointer
   * **le champ**, et « attendu string, reçu undefined » ne se montre pas à un
   * gestionnaire RH.
   */
  VALEUR_OBLIGATOIRE: 'champ-valeur-obligatoire',
} as const;

/**
 * Signale un refus métier en le **nommant**.
 *
 * `params.rule` plutôt que le seul message : la convention d'API (`HRP-007`)
 * veut que les règles se disent par un code stable, le message technique
 * n'étant destiné qu'aux journaux. Sans cela, l'écran devrait analyser une
 * phrase française pour savoir quoi afficher.
 */
function refuser(ctx: z.RefinementCtx, chemin: (string | number)[], regle: string): void {
  ctx.addIssue({ code: 'custom', path: chemin, params: { rule: regle }, message: regle });
}

/**
 * Cohérence entre le type et les valeurs possibles (`CA-4`).
 *
 * Posée sur le schéma de création **et** sur celui de modification : un champ
 * `LIST` sans valeurs n'offrirait aucun choix, et des valeurs sur un champ
 * `TEXT` donneraient à l'écran une liste que le serveur ne vérifierait pas.
 */
function verifierValeursPossibles(
  valeur: { type?: ChampType | undefined; valeursPossibles?: readonly string[] | undefined },
  ctx: z.RefinementCtx,
): void {
  if (valeur.type === undefined) return;

  const liste = valeur.valeursPossibles;
  if (valeur.type === 'LIST') {
    if (!liste || liste.length === 0) {
      refuser(ctx, ['valeursPossibles'], REFUS_CHAMPS.VALEURS_LISTE_REQUISES);
      return;
    }
    if (new Set(liste).size !== liste.length) {
      ctx.addIssue({ code: 'custom', path: ['valeursPossibles'], message: 'valeurs en double' });
    }
    return;
  }

  if (liste !== undefined && liste.length > 0) {
    refuser(ctx, ['valeursPossibles'], REFUS_CHAMPS.VALEURS_LISTE_INTERDITES);
  }
}

/** Un champ sensible reste en lecture : voir `champsCommuns.modifiableParEmploye`. */
function verifierSensibleNonModifiable(
  valeur: { sensible?: boolean | undefined; modifiableParEmploye?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (valeur.sensible === true && valeur.modifiableParEmploye === true) {
    refuser(ctx, ['modifiableParEmploye'], REFUS_CHAMPS.SENSIBLE_NON_MODIFIABLE);
  }
}

export const creerChampPersonnaliseSchema = z
  .object({
    ...champsCommuns,
    /** Code stable du champ, normalisé en majuscules comme ceux de la structure. */
    code: codeStructureSchema,
    type: champTypeSchema,
    obligatoire: champsCommuns.obligatoire.default(false),
    sensible: champsCommuns.sensible.default(false),
    modifiableParEmploye: champsCommuns.modifiableParEmploye.default(false),
    ordre: champsCommuns.ordre.default(0),
  })
  .superRefine((valeur, ctx) => {
    verifierValeursPossibles(valeur, ctx);
    verifierSensibleNonModifiable(valeur, ctx);
  });

export type CreerChampPersonnaliseInput = z.infer<typeof creerChampPersonnaliseSchema>;

/**
 * Modification partielle.
 *
 * Le **code n'y figure pas**, ni le **type** : le premier est la référence
 * stable que citeront les dossiers et l'import CSV (`HRP-047`), le second
 * décide de la forme des valeurs déjà enregistrées. Changer un `TEXT` en
 * `NUMBER` laisserait en base des valeurs que plus rien ne valide — supprimer
 * le champ et en créer un autre est le geste honnête.
 *
 * Aucun défaut n'y survit : ce qui n'est pas envoyé n'est pas touché.
 */
export const modifierChampPersonnaliseSchema = z
  .object(champsCommuns)
  .partial()
  .superRefine(verifierSensibleNonModifiable);

export type ModifierChampPersonnaliseInput = z.infer<typeof modifierChampPersonnaliseSchema>;

export interface ChampPersonnaliseFiche {
  id: string;
  code: string;
  libelle: string;
  type: ChampType;
  obligatoire: boolean;
  sensible: boolean;
  modifiableParEmploye: boolean;
  /** Toujours un tableau, vide hors du type `LIST` : l'écran n'a rien à tester. */
  valeursPossibles: string[];
  ordre: number;
  statut: 'ACTIVE' | 'ARCHIVED';
}

// ---------------------------------------------------------------------------
// Liste blanche de l'entreprise
// ---------------------------------------------------------------------------

/**
 * Liste blanche des champs standard ouverts à l'employé.
 *
 * Envoyée **en entier**, jamais par delta : un ajout et un retrait partent du
 * même écran, et un delta perdu en route fermerait ou ouvrirait un champ sans
 * que personne l'ait demandé. Même raisonnement que le jeu de rôles de
 * `HRP-024`.
 *
 * Un champ réservé aux RH reçoit son propre message : « réservé aux RH » et
 * « champ inconnu » n'appellent pas la même correction.
 */
export const champsModifiablesEmployeSchema = z.object({
  champs: z
    .array(z.string().trim().min(1).max(64))
    .max(CHAMPS_EMPLOYE_OUVRABLES.length)
    .superRefine((champs, ctx) => {
      champs.forEach((cle, index) => {
        if (estChampReserveRh(cle)) {
          refuser(ctx, [index], REFUS_CHAMPS.CHAMP_RESERVE_RH);
          return;
        }
        if (!estChampOuvrable(cle)) {
          refuser(ctx, [index], REFUS_CHAMPS.CHAMP_INCONNU);
        }
      });
    })
    // Dédoublonnage après vérification : deux fois le même champ n'est pas une
    // erreur de l'administrateur, c'est une case cochée deux fois.
    .transform((champs) => [...new Set(champs)].sort()),
});

export type ChampsModifiablesEmployeInput = z.infer<typeof champsModifiablesEmployeSchema>;

/** Ce que l'écran de configuration lit : l'ouvert, et tout ce qui est ouvrable. */
export interface ConfigurationChampsEmploye {
  /** Champs standard actuellement ouverts. Vide par défaut (`CA-1`). */
  champsModifiables: string[];
  /** Catalogue des champs qu'une entreprise peut ouvrir. */
  ouvrables: readonly string[];
  /**
   * Champs que la documentation réserve aux RH, pour les afficher refusés.
   * Les variantes de nom n'y figurent pas : elles servent à la garde, pas à
   * l'écran.
   */
  reservesRh: readonly string[];
}

// ---------------------------------------------------------------------------
// Application de la liste blanche — CA-1, CA-2
// ---------------------------------------------------------------------------

/** Ce qu'une entreprise a ouvert, tel que la garde le lit. */
export interface PerimetreModifiableEmploye {
  /** Champs standard ouverts. */
  champsStandard: readonly string[];
  /** Champs personnalisés actifs et ouverts à l'employé, par code. */
  champsPersonnalises: readonly string[];
}

export interface ChampRefuse {
  champ: string;
  /** Code de `REFUS_CHAMPS`, pour que l'écran dise *pourquoi*. */
  motif: string;
}

/**
 * Champs d'une requête qu'un employé n'a pas le droit d'écrire (`CA-1`, `CA-2`).
 *
 * **Le défaut est le refus** : un périmètre vide refuse tout. Et un champ
 * réservé aux RH est refusé avant même d'être cherché dans le périmètre —
 * c'est ce qui rend la liste noire non contournable par configuration
 * (`CA-3`), y compris si une ligne erronée dormait déjà en base.
 *
 * Le résultat est une **liste**, pas un booléen : le journal d'audit doit
 * pouvoir nommer ce qui a été tenté, et un refus qui ne dit que « non » rend
 * l'incident illisible six mois plus tard (`HRP-026`).
 */
export function champsRefusesPourEmploye(
  cles: readonly string[],
  perimetre: PerimetreModifiableEmploye,
): ChampRefuse[] {
  const standard = new Set(perimetre.champsStandard);
  const personnalises = new Set(perimetre.champsPersonnalises);

  const refuses: ChampRefuse[] = [];
  for (const cle of cles) {
    if (estChampReserveRh(cle)) {
      refuses.push({ champ: cle, motif: REFUS_CHAMPS.CHAMP_RESERVE_RH });
      continue;
    }
    if (standard.has(cle) || personnalises.has(cle)) continue;
    refuses.push({
      champ: cle,
      motif: estChampOuvrable(cle) ? REFUS_CHAMPS.CHAMP_NON_MODIFIABLE : REFUS_CHAMPS.CHAMP_INCONNU,
    });
  }
  return refuses;
}

/**
 * Périmètre effectif d'une entreprise, liste noire déjà retirée.
 *
 * Appliquée **à la lecture de la configuration** et non à son écriture : une
 * ligne entrée par un autre chemin que l'écran — import, migration, main sur
 * la base — ne doit pas ouvrir ce que la documentation ferme.
 */
export function perimetreEffectif(
  champsModifiables: readonly string[],
  champsPersonnalises: readonly ChampPersonnaliseFiche[],
): PerimetreModifiableEmploye {
  return {
    champsStandard: champsModifiables.filter(estChampOuvrable),
    champsPersonnalises: champsPersonnalises
      .filter(
        (champ) =>
          champ.statut === 'ACTIVE' && champ.modifiableParEmploye && champ.sensible === false,
      )
      .map((champ) => champ.code),
  };
}

// ---------------------------------------------------------------------------
// Validation des valeurs — CA-4
// ---------------------------------------------------------------------------

function schemaPourType(champ: ChampPersonnaliseFiche): z.ZodType<ValeurChamp> {
  switch (champ.type) {
    case 'NUMBER':
      return z.number().finite() as z.ZodType<ValeurChamp>;
    case 'BOOLEAN':
      return z.boolean() as z.ZodType<ValeurChamp>;
    case 'DATE':
      // Date civile, pas un horodatage : une date de naissance n'a pas de
      // fuseau, et la stocker avec une heure la décale d'un jour au premier
      // voyage. Même convention que partout ailleurs (`HRP-006`).
      return z.iso.date() as z.ZodType<ValeurChamp>;
    case 'LIST':
      // `CA-4` : hors de la liste, refusé. L'écran propose un menu, le
      // serveur ne le croit pas sur parole.
      return z.enum(champ.valeursPossibles as [string, ...string[]]) as z.ZodType<ValeurChamp>;
    case 'TEXT':
    default:
      return z.string().trim().max(TEXTE_CHAMP_MAX) as z.ZodType<ValeurChamp>;
  }
}

/**
 * Fusionne une saisie partielle avec ce que le dossier porte déjà.
 *
 * `undefined` ne touche à rien, `null` efface. La nuance est ce qui protège
 * un **champ sensible** : l'écran d'un gestionnaire qui n'a pas le droit de
 * le lire ne l'affiche pas (`CA-5` de `HRP-035`), ne le renvoie donc pas, et
 * une réécriture en bloc l'effacerait à chaque enregistrement — une donnée
 * perdue par quelqu'un qui ne l'a jamais vue.
 */
function fusionner(
  existantes: Readonly<Record<string, ValeurChamp>>,
  saisie: Readonly<Record<string, ValeurChamp | undefined>>,
): Record<string, ValeurChamp> {
  const valeurs: Record<string, ValeurChamp> = { ...existantes };
  for (const [cle, valeur] of Object.entries(saisie)) {
    if (valeur === undefined) continue;
    if (valeur === null) delete valeurs[cle];
    else valeurs[cle] = valeur;
  }
  return valeurs;
}

/**
 * Schéma des valeurs de champs personnalisés, **construit depuis la
 * configuration** (`CA-4`) et appliqué à une saisie partielle.
 *
 * Un champ obligatoire est exigé **sur le dossier fusionné** et non sur la
 * requête : exiger qu'une modification de poste renvoie tous les champs
 * obligatoires ferait d'un formulaire sectionné un formulaire tout-ou-rien, et
 * figerait les dossiers existants le jour où un champ devient obligatoire.
 *
 * Un champ inconnu est refusé plutôt qu'ignoré : accepter en silence une clé
 * qui ne sera jamais enregistrée ferait croire à une saisie prise en compte.
 *
 * Les champs archivés n'entrent pas dans le schéma — ils ne se saisissent
 * plus — mais les valeurs déjà portées leur survivent : elles passent par
 * `existantes`, que la fusion recopie sans les relire.
 */
export function schemaValeursChamps(
  champs: readonly ChampPersonnaliseFiche[],
  existantes: Readonly<Record<string, ValeurChamp>> = {},
): z.ZodType<Record<string, ValeurChamp>> {
  const formes: Record<string, z.ZodType<ValeurChamp | undefined>> = {};
  const actifs = champs.filter((champ) => champ.statut === 'ACTIVE');

  for (const champ of actifs) {
    formes[champ.code] = schemaPourType(champ).nullish() as z.ZodType<ValeurChamp | undefined>;
  }

  return z
    .object(formes)
    .strict()
    .superRefine((saisie, ctx) => {
      const dossier = fusionner(existantes, saisie as Record<string, ValeurChamp | undefined>);
      for (const champ of actifs) {
        if (!champ.obligatoire) continue;
        const valeur = dossier[champ.code];
        if (valeur === undefined || valeur === null || valeur === '') {
          refuser(ctx, [champ.code], REFUS_CHAMPS.VALEUR_OBLIGATOIRE);
        }
      }
    })
    .transform((saisie) =>
      fusionner(existantes, saisie as Record<string, ValeurChamp | undefined>),
    ) as unknown as z.ZodType<Record<string, ValeurChamp>>;
}

// ---------------------------------------------------------------------------
// Lecture d'un champ sensible — CA-5
// ---------------------------------------------------------------------------

/**
 * Retire les champs sensibles pour qui n'a pas le droit de les lire (`CA-5`).
 *
 * **Retirés, pas masqués** — à l'inverse du journal d'audit (`HRP-026`), où la
 * clé reste visible parce que « le salaire a changé ce jour-là » est une
 * information légitime. Ici il n'y a rien d'équivalent : un champ libellé
 * « Dossier médical » rendu avec `•••` apprend déjà qu'il existe, qu'il est
 * rempli, et pour qui. Le critère d'acceptation le dit en toutes lettres : ni
 * dans l'interface, ni dans la réponse de l'API.
 */
export function champsLisibles(
  champs: readonly ChampPersonnaliseFiche[],
  peutLireSensible: boolean,
): ChampPersonnaliseFiche[] {
  return champs.filter((champ) => peutLireSensible || !champ.sensible);
}

/** Même règle, appliquée aux valeurs portées par un dossier (`CA-5`). */
export function valeursLisibles(
  valeurs: Readonly<Record<string, ValeurChamp>>,
  champs: readonly ChampPersonnaliseFiche[],
  peutLireSensible: boolean,
): Record<string, ValeurChamp> {
  if (peutLireSensible) return { ...valeurs };

  const sensibles = new Set(champs.filter((champ) => champ.sensible).map((champ) => champ.code));
  const retenues: Record<string, ValeurChamp> = {};
  for (const [cle, valeur] of Object.entries(valeurs)) {
    if (!sensibles.has(cle)) retenues[cle] = valeur;
  }
  return retenues;
}

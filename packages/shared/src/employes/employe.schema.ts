/**
 * L'entité Employé : statut, rattachements, machine à états (HRP-036).
 *
 * Entité centrale du produit — congés, évaluations, primes et organigramme
 * s'y adossent tous. Ce qui est décidé ici ne se renégocie pas module par
 * module, et c'est la raison d'être du ticket : **une définition unique**.
 *
 * `RG-EMP-01` tient en trois contraintes, et les trois sont portées par la
 * base autant que par ce fichier : un employé appartient à **une seule**
 * entreprise, porte **un seul** statut courant, et a **au plus un** manager
 * direct.
 *
 * Le salaire n'y figure pas. Il vit dans sa propre table, derrière
 * `employes.salaire.consulter` : un champ confidentiel rangé à côté du nom et
 * du poste finit tôt ou tard dans un `SELECT *` écrit pour autre chose.
 */

import { z } from 'zod';
import { regimeHoraireSchema, rythmeTravailSchema, type RegimeHoraire } from './rythme';
import { CHAMPS_EMPLOYE_OUVRABLES } from './champs.schema';
import { codeStructureSchema } from '../organisation/structure.schema';
import { deviseSchema, paysSchema } from '../console/creation.schema';

// ---------------------------------------------------------------------------
// Statut — RG-EMP-01, transitions-etats
// ---------------------------------------------------------------------------

/**
 * Statuts, **dans l'ordre du cycle de vie**.
 *
 * L'ordre n'est pas décoratif : c'est lui qui définit les transitions
 * autorisées (`transitionAutorisee`). Une table de transitions écrite à la
 * main dirait la même chose en laissant la possibilité de se contredire.
 *
 * Miroir de l'énumération PostgreSQL ; les libellés français sont traduits
 * côté web.
 */
export const EMPLOYE_STATUTS = ['PRE_ONBOARDING', 'ACTIVE', 'NOTICE', 'LEFT'] as const;

export type EmployeStatut = (typeof EMPLOYE_STATUTS)[number];

export const employeStatutSchema = z.enum(EMPLOYE_STATUTS);

/** Statut d'un employé qui vient d'être créé : il n'a pas encore pris son poste. */
export const STATUT_INITIAL: EmployeStatut = 'PRE_ONBOARDING';

/** Statut terminal. On n'en revient pas — on réembauche (`reembaucheDeId`). */
export const STATUT_TERMINAL: EmployeStatut = 'LEFT';

const RANG: Readonly<Record<EmployeStatut, number>> = {
  PRE_ONBOARDING: 0,
  ACTIVE: 1,
  NOTICE: 2,
  LEFT: 3,
};

/**
 * Une transition est autorisée si elle **avance** dans le cycle (`CA-2`).
 *
 * Exprimé comme un ordre plutôt que comme une table de couples, pour deux
 * raisons. D'abord parce que c'est ce que dit la documentation — « Pré-
 * intégration → Actif → En préavis → Parti » est une chaîne, pas un graphe.
 * Ensuite parce qu'un ordre refuse **tout** retour en arrière sans qu'on ait
 * à y penser : `parti → actif` est refusé (`CA-2`), mais `préavis → actif` et
 * `actif → pré-intégration` le sont aussi, et il aurait fallu se souvenir de
 * chacun dans une table.
 *
 * Les sauts en avant restent possibles, et c'est voulu : une recrue qui ne se
 * présente pas le premier jour passe de `pré-intégration` à `parti` sans
 * avoir jamais été active, et un licenciement pour faute grave ne passe pas
 * par le préavis. Les refuser obligerait à inventer des passages fictifs,
 * qui iraient au journal d'audit comme des faits.
 *
 * Rester sur place n'est pas une transition : la demande est sans objet, et
 * la refuser évite une entrée d'audit qui ne raconte rien.
 */
export function transitionAutorisee(depuis: EmployeStatut, vers: EmployeStatut): boolean {
  return RANG[vers] > RANG[depuis];
}

/** Statuts atteignables depuis un statut donné. L'écran n'en propose pas d'autres. */
export function transitionsDepuis(depuis: EmployeStatut): EmployeStatut[] {
  return EMPLOYE_STATUTS.filter((statut) => transitionAutorisee(depuis, statut));
}

/**
 * L'employé compte-t-il dans l'effectif ?
 *
 * Un parti ne compte pas — ni au plafond de l'offre (`HRP-021`), ni dans
 * l'annuaire par défaut (`CA-3`). Un pré-intégration, si : il a un contrat,
 * il occupe un poste, et le découvrir le jour de son arrivée serait tard.
 */
export function compteDansLEffectif(statut: EmployeStatut): boolean {
  return statut !== STATUT_TERMINAL;
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/** Codes portés par `details[].rule`, pour que l'écran dise *pourquoi*. */
export const REFUS_EMPLOYE = {
  /** La transition demandée remonte le cycle de vie (`CA-2`). */
  TRANSITION_REFUSEE: 'employe-transition-refusee',
  /** Un départ se date (`transitions-etats`). */
  DATE_SORTIE_REQUISE: 'employe-date-sortie-requise',
  /** Les autres statuts n'en portent pas. */
  DATE_SORTIE_INATTENDUE: 'employe-date-sortie-inattendue',
  /** Le rattachement vise une entité de référence archivée (`CA-5`). */
  RATTACHEMENT_ARCHIVE: 'employe-rattachement-archive',
  /** Le matricule est déjà porté dans cette entreprise (`CA-4`). */
  MATRICULE_EN_DOUBLE: 'employe-matricule-en-double',
  /** L'adresse professionnelle est déjà portée dans cette entreprise. */
  EMAIL_PRO_EN_DOUBLE: 'employe-email-pro-en-double',
  /** Le compte est déjà rattaché à un autre dossier (`RG-EMP-03`). */
  COMPTE_DEJA_LIE: 'employe-compte-deja-lie',
  /** Une embauche se saisit au plus tard à la fin de l'année suivante. */
  DATE_EMBAUCHE_HORS_BORNES: 'employe-date-embauche-hors-bornes',
  /** La date de naissance ne laisse pas l'âge minimal à l'embauche. */
  DATE_NAISSANCE_INCOHERENTE: 'employe-date-naissance-incoherente',
  /** L'équipe ne relève pas du département du dossier. */
  EQUIPE_HORS_DEPARTEMENT: 'employe-equipe-hors-departement',
  /** Le rôle ne relève pas de l'équipe du dossier. */
  ROLE_HORS_EQUIPE: 'employe-role-hors-equipe',
  /** Un employé ne peut pas être son propre manager (`RG-EMP-02`, CA-3). */
  MANAGER_SOI_MEME: 'employe-manager-soi-meme',
  /**
   * Le rattachement refermerait la hiérarchie sur elle-même (`RG-EMP-02`,
   * `CA-ORG-03`). `params.chemin` nomme la boucle, pour que l'écran dise
   * *laquelle* plutôt que « relation circulaire détectée ».
   */
  BOUCLE_MANAGER: 'employe-boucle-manager',
  /**
   * La chaîne de management dépasse la profondeur admise : donnée anormale.
   *
   * Refusée **comme une boucle** et non ignorée : on a cessé de chercher, on
   * ne peut donc pas conclure qu'il n'y en a pas.
   */
  HIERARCHIE_ANORMALE: 'employe-hierarchie-anormale',
} as const;

// ---------------------------------------------------------------------------
// Identité et rattachements
// ---------------------------------------------------------------------------

export const MATRICULE_MAX = 32;
export const NOM_PERSONNE_MAX = 80;
export const POSTE_MAX = 120;

/**
 * Matricule, **unique dans l'entreprise** et non sur la plateforme (`CA-4`).
 *
 * Normalisé en majuscules, pour la raison qui vaut déjà pour les codes de
 * structure (`HRP-033`) : `e-001` et `E-001` désignent la même personne, et
 * laisser les deux entrer donnerait deux dossiers là où l'unicité
 * `(tenant_id, matricule)` croit n'en garder qu'un.
 */
export const matriculeSchema = codeStructureSchema.pipe(z.string().max(MATRICULE_MAX));

export const nomPersonneSchema = z.string().trim().min(1).max(NOM_PERSONNE_MAX);

const identifiantSchema = z.uuid();

/** Date civile (`2026-03-01`). Jamais un horodatage : une embauche n'a pas d'heure. */
export const dateCivileSchema = z.iso.date();

/** Identifiant d'un dossier, tel que les URL le portent (`HRP-039`). */
export const idEmployeSchema = identifiantSchema;

/**
 * Coordonnées personnelles.
 *
 * Les clés sont **exactement** celles que `HRP-035` déclare ouvrables à
 * l'employé (`CHAMPS_EMPLOYE_OUVRABLES`) : la liste blanche désigne des
 * champs de ce dossier, et deux vocabulaires différents feraient d'une case
 * cochée une case sans effet. Le test `employe.schema.test.ts` tient les deux
 * listes face à face.
 */
export const coordonneesPersonnellesSchema = z.object({
  telephone: z.string().trim().max(32).nullish(),
  telephonePersonnel: z.string().trim().max(32).nullish(),
  emailPersonnel: z.email().max(254).nullish(),
  adresse: z.string().trim().max(200).nullish(),
  codePostal: z.string().trim().max(16).nullish(),
  ville: z.string().trim().max(120).nullish(),
  pays: paysSchema.nullish(),
  contactUrgenceNom: z.string().trim().max(NOM_PERSONNE_MAX).nullish(),
  contactUrgenceLien: z.string().trim().max(64).nullish(),
  contactUrgenceTelephone: z.string().trim().max(32).nullish(),
});

export type CoordonneesPersonnelles = z.infer<typeof coordonneesPersonnellesSchema>;

export const GENRES = ['FEMALE', 'MALE'] as const;

export type Genre = (typeof GENRES)[number];

/**
 * Clés d'état civil. Elles suivent le sort des coordonnées personnelles à la
 * lecture — mêmes droits, même absence de la réponse — sans jamais être
 * ouvrables à la saisie de l'employé.
 */
export const CLES_ETAT_CIVIL = ['genre', 'dateNaissance'] as const;

/**
 * Création d'un dossier.
 *
 * `userId` n'y figure pas : le lien au compte est `HRP-038`, et il passe par
 * l'invitation (`HRP-023`), jamais par un identifiant posé à la main dans un
 * formulaire. `statut` non plus — un dossier naît en pré-intégration, et en
 * sortir est une transition tracée, pas un état de départ qu'on choisit.
 */
export const creerEmployeSchema = coordonneesPersonnellesSchema.extend({
  /** Absent : le serveur attribue le prochain matricule de l'entreprise. */
  matricule: matriculeSchema.optional(),
  prenom: nomPersonneSchema,
  nom: nomPersonneSchema,
  /** Adresse professionnelle. Unique dans l'entreprise : elle identifie aussi. */
  emailPro: z.email().max(254),
  poste: z.string().trim().min(1).max(POSTE_MAX),
  departementId: identifiantSchema,
  /** Équipe du département. `null` la retire, et le rôle avec elle. */
  equipeId: identifiantSchema.nullish(),
  /**
   * Rôle RH de l'équipe. Il **donne son intitulé au poste** : `poste` est
   * alors celui du rôle, quoi que dise la requête.
   */
  roleId: identifiantSchema.nullish(),
  siteId: identifiantSchema,
  gradeId: identifiantSchema.nullish(),
  /** Manager direct. **Au plus un** (`RG-EMP-01`) ; la boucle est `HRP-037`. */
  managerId: identifiantSchema.nullish(),
  dateEmbauche: dateCivileSchema,
  /**
   * Rythme de travail : demi-journées travaillées du lundi au dimanche
   * (`HRP-059`). Absent du corps → le dossier garde le sien, et un dossier
   * qui naît prend la semaine de cinq jours pleins.
   *
   * **Jamais ouvert à la saisie de l'employé** : il n'est pas dans
   * `CHAMPS_EMPLOYE_OUVRABLES`, dont le périmètre est vide par défaut
   * (`HRP-035`). Un mi-temps se négocie, il ne se déclare pas.
   */
  rythmeTravail: rythmeTravailSchema.optional(),
  /** Régime horaire hebdomadaire : 40 ou 48 heures. */
  regimeHeures: regimeHoraireSchema.nullish(),
  genre: z.enum(GENRES).nullish(),
  dateNaissance: dateCivileSchema.nullish(),
  /** Dossier précédent, en cas de réembauche (`CA-2`). */
  reembaucheDeId: identifiantSchema.nullish(),
  /** Valeurs des champs personnalisés déclarés par l'entreprise (`HRP-035`). */
  champsPersonnalises: z.record(z.string(), z.unknown()).optional(),
  /**
   * La demande de poste dont ce dossier est le recrutement (`HRP-115`,
   * `CA-3`), ou rien.
   *
   * **Sur la création et non sur un endpoint à part** : le rattachement
   * s'écrit dans la transaction du dossier, et un appel séparé aurait laissé
   * exister un dossier créé et non rattaché — l'état qu'on ne rattrape qu'à
   * la main. Il est **omis par la modification** (`modifierEmployeSchema`
   * l'exclut) : un poste recrute une fois, et le déplacer après coup
   * réécrirait un délai de recrutement déjà publié (`HRP-109`).
   */
  demandePosteId: identifiantSchema.nullish(),
});

export type CreerEmployeInput = z.infer<typeof creerEmployeSchema>;

/**
 * Modification.
 *
 * Ni le **matricule** — référence stable que citent les imports et les
 * dossiers —, ni le **statut**, qui a son propre point d'entrée parce qu'il a
 * ses propres règles et sa propre entrée d'audit. Confondre « corriger un
 * libellé de poste » et « déclarer un départ » rendrait le journal illisible.
 */
export const modifierEmployeSchema = creerEmployeSchema
  .omit({
    matricule: true,
    reembaucheDeId: true,
    dateEmbauche: true,
    // `HRP-115` — un poste recrute une fois : le rattachement se pose à la
    // création et ne se déplace plus (`CA-3`, déclencheur à l'appui).
    demandePosteId: true,
  })
  .partial();

export type ModifierEmployeInput = z.infer<typeof modifierEmployeSchema>;

/**
 * Statuts qui admettent une date de départ.
 *
 * `LEFT` l'exige — un parti est parti un jour précis. `NOTICE` l'admet, et
 * c'est tout l'objet d'un préavis : la date est connue, le départ n'a pas
 * encore eu lieu, et c'est elle que la tâche quotidienne de `HRP-038` compare
 * au jour courant pour couper les accès le moment venu. Un employé en
 * pré-intégration ou simplement actif n'en porte pas : s'il part, il passe
 * d'abord en préavis.
 */
export const STATUTS_AVEC_DATE_SORTIE: readonly EmployeStatut[] = ['NOTICE', 'LEFT'];

/** Changement de statut, avec sa date de départ prévue ou effective. */
export const changerStatutEmployeSchema = z
  .object({
    statut: employeStatutSchema,
    /** Date de départ. Exigée par `LEFT`, admise par `NOTICE`, refusée ailleurs. */
    dateSortie: dateCivileSchema.nullish(),
    motif: z.string().trim().max(500).nullish(),
  })
  .superRefine((valeur, ctx) => {
    if (valeur.statut === STATUT_TERMINAL && valeur.dateSortie == null) {
      ctx.addIssue({
        code: 'custom',
        path: ['dateSortie'],
        params: { rule: REFUS_EMPLOYE.DATE_SORTIE_REQUISE },
        message: REFUS_EMPLOYE.DATE_SORTIE_REQUISE,
      });
    }
    if (!STATUTS_AVEC_DATE_SORTIE.includes(valeur.statut) && valeur.dateSortie != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['dateSortie'],
        params: { rule: REFUS_EMPLOYE.DATE_SORTIE_INATTENDUE },
        message: REFUS_EMPLOYE.DATE_SORTIE_INATTENDUE,
      });
    }
  });

export type ChangerStatutEmployeInput = z.infer<typeof changerStatutEmployeSchema>;

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

/**
 * Filtre d'annuaire.
 *
 * Les partis sont **masqués par défaut** (`CA-3`) et retrouvés sur demande :
 * un annuaire qui propose des personnes sorties fait écrire des courriels à
 * des adresses fermées. Même raisonnement que les entités archivées de
 * `HRP-033`.
 */
export const employeQuerySchema = z.object({
  inclurePartis: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform((valeur) => valeur === true || valeur === 'true')
    .optional(),
  departementId: identifiantSchema.optional(),
  siteId: identifiantSchema.optional(),
  managerId: identifiantSchema.optional(),
});

export type EmployeQuery = z.infer<typeof employeQuerySchema>;

export interface EmployeFiche extends CoordonneesPersonnelles {
  id: string;
  matricule: string;
  prenom: string;
  nom: string;
  emailPro: string;
  poste: string;
  departementId: string;
  equipeId: string | null;
  roleId: string | null;
  siteId: string;
  gradeId: string | null;
  managerId: string | null;
  /** Compte applicatif rattaché. `null` tant que `HRP-038` ne l'a pas lié. */
  userId: string | null;
  statut: EmployeStatut;
  dateEmbauche: string;
  dateSortie: string | null;
  reembaucheDeId: string | null;
  champsPersonnalises: Record<string, unknown>;
  /**
   * Les coordonnées personnelles figurent-elles dans cette réponse
   * (`HRP-040`, CA-3) ?
   *
   * Nécessaire parce que `null` et « absent » ne veulent pas dire la même
   * chose : un dossier sans numéro de téléphone porte `telephone: null`, un
   * appelant sans `employes.coordonnees.consulter` ne reçoit pas la clé du
   * tout. Sans ce drapeau, l'écran ne pourrait pas distinguer les deux — et
   * renverrait des `null` qui effaceraient des données jamais affichées.
   */
  coordonneesLisibles: boolean;
  /** Demi-journées travaillées, du lundi au dimanche (`HRP-059`). */
  rythmeTravail: number[];
  regimeHeures: RegimeHoraire | null;
  /** Absents sans `employes.coordonnees.consulter`, comme les coordonnées. */
  genre?: Genre | null;
  dateNaissance?: string | null;
}

/**
 * Compte applicatif rattaché à un dossier (`HRP-038`, CA-1).
 *
 * Rendu **à part** de `EmployeFiche` plutôt que fondu dedans : la fiche se
 * lit partout — annuaire, organigramme, liste de rattachement — et y faire
 * voyager l'état d'un compte obligerait chaque lecture à une jointure dont
 * presque aucune n'a besoin.
 */
export interface CompteLie {
  id: string;
  email: string;
  /** Miroir de `UserStatus` : `INVITED`, `ACTIVE`, `LOCKED`, `DISABLED`. */
  statut: string;
}

/** Fiche et compte lié, pour l'écran de dossier (`HRP-040`). */
export interface EmployeAvecCompte {
  employe: EmployeFiche;
  /** `null` quand aucun compte n'est rattaché : c'est un cas normal. */
  compte: CompteLie | null;
}

/**
 * Collaborateur laissé sans manager par un départ (`HRP-038`, CA-5).
 *
 * **Dérivé, jamais stocké** — comme l'organigramme. Un rapport d'anomalies
 * enregistré se périmerait dès la première réaffectation, et il faudrait
 * alors penser à l'effacer ; recalculé, il est juste par construction.
 */
export interface CollaborateurSansManager {
  employeId: string;
  matricule: string;
  nom: string;
  prenom: string;
  /** Manager parti, s'il y en avait un. `null` : le dossier n'en a jamais eu. */
  ancienManagerId: string | null;
}

/** Salaire, rendu à part et sous permission (`employes.salaire.consulter`). */
export interface SalaireFiche {
  employeId: string;
  /** Montant décimal transporté en chaîne. Jamais un nombre JavaScript. */
  montant: string;
  devise: string;
  effetAu: string;
}

/**
 * Montant d'un salaire, **en chaîne décimale** (`HRP-039`).
 *
 * Jamais un `number` : un flottant binaire ne représente pas exactement
 * `1234.35`, et la somme de douze mensualités arrondies finirait par ne plus
 * tomber juste sur un bulletin. La colonne est un `numeric` PostgreSQL ; la
 * chaîne traverse le contrat sans jamais passer par un flottant.
 *
 * Deux décimales au plus, et strictement positif — la contrainte
 * `employee_salary_amount_positive` dit la même chose en base, parce que
 * l'écran n'est pas le seul chemin d'écriture.
 */
export const montantSalaireSchema = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,2})?$/, { message: 'montant décimal attendu' })
  .refine((valeur) => Number(valeur) > 0, { message: 'montant strictement positif attendu' });

/**
 * Pose du salaire courant.
 *
 * `effetAu` est porté par la saisie et non déduit du jour : une augmentation
 * se décide en mars pour avril, et dater l'enregistrement plutôt que l'effet
 * rendrait la question « quel était son salaire en mai ? » insoluble.
 */
export const definirSalaireSchema = z.object({
  montant: montantSalaireSchema,
  devise: deviseSchema,
  effetAu: dateCivileSchema,
});

export type DefinirSalaireInput = z.infer<typeof definirSalaireSchema>;

/**
 * Réponse de lecture du salaire.
 *
 * Enveloppée plutôt que nulle : « ce dossier ne porte aucun salaire » est une
 * réponse, et un corps vide la rendrait indiscernable d'une réponse perdue.
 */
export interface ReponseSalaire {
  salaire: SalaireFiche | null;
}

/**
 * Les clés de coordonnées personnelles et la liste blanche de `HRP-035`
 * décrivent **le même dossier**. Exporté pour que le test le vérifie plutôt
 * que de le supposer.
 */
export const CLES_COORDONNEES: readonly string[] = Object.keys(coordonneesPersonnellesSchema.shape);

export { CHAMPS_EMPLOYE_OUVRABLES };

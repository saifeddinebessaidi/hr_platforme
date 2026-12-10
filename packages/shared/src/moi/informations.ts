/**
 * Mes informations — écran `EMP-ESP-002` (HRP-070, `EXI-ESP-02`, `RG-EMP-04`).
 *
 * Tout ce fichier est **pur** : le formulaire se construit à partir de la
 * configuration, sans base et sans requête. C'est la même décision que
 * `HRP-035`, et pour la même raison — l'API s'en sert pour décrire l'écran,
 * l'écran pour le peindre, et les deux disent alors la même chose sans se
 * recopier.
 *
 * Trois décisions le portent.
 *
 * **Le serveur décrit le formulaire, l'écran le peint.** Ce qui est
 * modifiable n'est pas deviné par le navigateur à partir d'une liste qu'il
 * aurait recopiée : il reçoit, champ par champ, `modifiable` et le **motif**
 * quand il ne l'est pas. Une seconde règle écrite à l'écran aurait été la
 * première lue par l'utilisateur et la seconde à décider — exactement ce que
 * `HRP-069` a refusé pour les actions.
 *
 * **Un champ fermé dit pourquoi** (`CA-3`). Grisé sans explication, il se lit
 * comme une panne ; et les deux motifs n'appellent pas la même suite —
 * `RESERVE_RH` ne s'ouvrira jamais (`RG-EMP-04`), `NON_OUVERT` dépend d'une
 * configuration que l'entreprise peut changer. Les confondre ferait écrire
 * aux RH pour demander l'impossible.
 *
 * **Ce formulaire ne protège rien, et ne prétend pas le faire.** Le refus est
 * posé par la garde de `HRP-035`, côté serveur, sur la requête elle-même
 * (`TST-002`). Ce que décrit ce fichier est une **courtoisie d'affichage** :
 * elle évite de proposer ce qui sera refusé, elle n'est pas ce qui refuse.
 */

import { z } from 'zod';
import { coordonneesPersonnellesSchema } from '../employes/employe.schema';
import {
  estChampOuvrable,
  estChampReserveRh,
  type ChampPersonnaliseFiche,
  type ChampType,
  type PerimetreModifiableEmploye,
} from '../employes/champs.schema';

// ---------------------------------------------------------------------------
// Motifs de lecture seule — CA-3
// ---------------------------------------------------------------------------

/**
 * Pourquoi un champ n'est pas modifiable par son titulaire.
 *
 * Deux motifs et non un seul : l'un est définitif, l'autre est une
 * configuration. Le message de l'un renvoie aux RH comme à la seule porte,
 * celui de l'autre comme à une porte qu'on peut demander à ouvrir.
 */
export const MOTIFS_LECTURE_SEULE = {
  /** Réservé aux RH par la documentation produit (`RG-EMP-04`). Jamais ouvert. */
  RESERVE_RH: 'reserve-rh',
  /** Ouvrable, mais l'entreprise ne l'a pas ouvert (`HRP-035`, CA-1). */
  NON_OUVERT: 'non-ouvert',
} as const;

export type MotifLectureSeule = (typeof MOTIFS_LECTURE_SEULE)[keyof typeof MOTIFS_LECTURE_SEULE];

// ---------------------------------------------------------------------------
// Les sections de l'écran
// ---------------------------------------------------------------------------

/**
 * Les champs standard affichés, **groupés et dans l'ordre**.
 *
 * `EXI-ESP-02` demande que l'employé voie *l'ensemble* de ses informations,
 * pas seulement ce qu'il peut changer : la section « organisation » est en
 * lecture seule de bout en bout et figure quand même, parce que c'est là
 * qu'il lit son poste et son rattachement.
 *
 * L'ordre va du plus stable au plus courant — identité, place dans
 * l'entreprise, puis ce qui bouge dans une vie : un déménagement, un numéro,
 * une personne à prévenir.
 */
export const SECTIONS_MES_INFORMATIONS: readonly { id: string; champs: readonly string[] }[] = [
  { id: 'identite', champs: ['matricule', 'prenom', 'nom', 'emailPro', 'dateEmbauche'] },
  {
    id: 'organisation',
    champs: ['poste', 'departement', 'site', 'grade', 'manager', 'statut'],
  },
  {
    id: 'coordonnees',
    champs: [
      'telephone',
      'telephonePersonnel',
      'emailPersonnel',
      'adresse',
      'codePostal',
      'ville',
      'pays',
    ],
  },
  {
    id: 'urgence',
    champs: ['contactUrgenceNom', 'contactUrgenceLien', 'contactUrgenceTelephone'],
  },
];

/** Section des champs déclarés par l'entreprise. Absente quand il n'y en a pas. */
export const SECTION_CHAMPS_PERSONNALISES = 'personnalises';

// ---------------------------------------------------------------------------
// Le formulaire
// ---------------------------------------------------------------------------

export interface ChampMesInformations {
  /** Clé du champ — du dossier, ou code du champ personnalisé. */
  cle: string;
  /** L'employé peut-il l'écrire ? La garde tranchera de même (`HRP-035`). */
  modifiable: boolean;
  /** Pourquoi il ne le peut pas. `null` quand il le peut (`CA-3`). */
  motif: MotifLectureSeule | null;
  /** Nature de la valeur, pour choisir le contrôle de saisie. */
  type: ChampType;
  /** Saisie exigée par l'entreprise (champs personnalisés seulement). */
  obligatoire: boolean;
  /** Valeurs admises, vides hors du type `LIST` (`CA-5`). */
  valeursPossibles: readonly string[];
  /**
   * Libellé déclaré par l'entreprise.
   *
   * `null` pour un champ standard : le sien est **traduit à l'écran**, un
   * libellé français voyageant depuis l'API serait intraduisible le jour où
   * l'interface parlera une autre langue (`HRP-006`).
   */
  libelle: string | null;
}

export interface SectionMesInformations {
  id: string;
  champs: readonly ChampMesInformations[];
}

/**
 * Rattachements, **en libellés** (`EXI-ESP-02`).
 *
 * Le dossier ne porte que des identifiants ; un écran qui afficherait
 * `departementId` à son titulaire ne lui apprendrait rien. Les libellés sont
 * résolus au serveur plutôt que par quatre lectures de la structure côté
 * navigateur, qu'une portée d'autorisation lui refuserait de toute façon.
 *
 * `null` partout où le rattachement n'existe pas — un dossier sans grade ni
 * manager est un cas ordinaire.
 */
export interface RattachementsAffiches {
  departement: string | null;
  site: string | null;
  grade: string | null;
  manager: string | null;
}

/** Ce que `GET /moi/informations` rend : le dossier, et comment le saisir. */
export interface MesInformations<TFiche> {
  employe: TFiche;
  rattachements: RattachementsAffiches;
  sections: readonly SectionMesInformations[];
}

/**
 * Construit le formulaire depuis la configuration (`CA-1`, `CA-3`, `CA-5`).
 *
 * Le périmètre reçu est celui que la garde lira — liste noire déjà retirée
 * par `perimetreEffectif`. En dériver l'affichage plutôt que de redire la
 * règle est ce qui garantit qu'une case ouverte à l'écran est une case que le
 * serveur acceptera, et réciproquement.
 *
 * Les champs personnalisés passés ici sont **ceux que l'appelant a le droit
 * de lire** : un champ sensible a déjà été retiré en amont (`HRP-035`, CA-5),
 * et le faire figurer en lecture seule aurait appris qu'il existe.
 */
export function formulaireMesInformations(
  perimetre: PerimetreModifiableEmploye,
  champsPersonnalises: readonly ChampPersonnaliseFiche[],
): readonly SectionMesInformations[] {
  const ouverts = new Set(perimetre.champsStandard);
  const ouvertsPersonnalises = new Set(perimetre.champsPersonnalises);

  const sections: SectionMesInformations[] = SECTIONS_MES_INFORMATIONS.map((section) => ({
    id: section.id,
    champs: section.champs.map((cle) => champStandard(cle, ouverts)),
  }));

  const actifs = champsPersonnalises.filter((champ) => champ.statut === 'ACTIVE');
  if (actifs.length > 0) {
    sections.push({
      id: SECTION_CHAMPS_PERSONNALISES,
      champs: [...actifs]
        .sort((a, b) => a.ordre - b.ordre || a.code.localeCompare(b.code))
        .map((champ) => champPersonnalise(champ, ouvertsPersonnalises)),
    });
  }

  return sections;
}

function champStandard(cle: string, ouverts: ReadonlySet<string>): ChampMesInformations {
  const modifiable = ouverts.has(cle);

  return {
    cle,
    modifiable,
    /*
     * Un champ hors des **ouvrables** est traité comme réservé aux RH, et pas
     * comme « inconnu » : du point de vue de l'employé, le nom de famille, le
     * matricule et le poste relèvent tous les trois du même interlocuteur.
     * Le vocabulaire fin — `champ-inconnu` — appartient au refus de la garde,
     * qui parle à un développeur ; celui-ci parle à un salarié.
     */
    motif: modifiable
      ? null
      : estChampOuvrable(cle) && !estChampReserveRh(cle)
        ? MOTIFS_LECTURE_SEULE.NON_OUVERT
        : MOTIFS_LECTURE_SEULE.RESERVE_RH,
    type: 'TEXT',
    obligatoire: false,
    valeursPossibles: [],
    libelle: null,
  };
}

function champPersonnalise(
  champ: ChampPersonnaliseFiche,
  ouverts: ReadonlySet<string>,
): ChampMesInformations {
  const modifiable = ouverts.has(champ.code);

  return {
    cle: champ.code,
    modifiable,
    // Un champ personnalisé n'a pas de liste noire : s'il n'est pas ouvert,
    // c'est que l'entreprise ne l'a pas voulu — jamais que la documentation
    // l'interdit.
    motif: modifiable ? null : MOTIFS_LECTURE_SEULE.NON_OUVERT,
    type: champ.type,
    obligatoire: champ.obligatoire,
    valeursPossibles: champ.valeursPossibles,
    libelle: champ.libelle,
  };
}

// ---------------------------------------------------------------------------
// Écriture — PATCH /moi/informations
// ---------------------------------------------------------------------------

/**
 * Ce qu'un employé envoie sur son propre dossier.
 *
 * **Le schéma n'est pas la protection** — la garde de `HRP-035` l'est, et
 * elle tranche avant lui : `TST-002` envoie `poste`, et la réponse est un
 * **403** assorti d'une entrée d'audit, jamais un 422. La nuance compte,
 * « ce champ ne vous appartient pas » et « cette valeur est mal formée »
 * n'appellent pas la même correction.
 *
 * Ce que le schéma ajoute est un **refus de forme** (`.strict()`), posé pour
 * le jour où une clé entrerait dans le corps sans entrer dans le périmètre.
 * Les deux disent la même chose ; ils ne la disent pas au même moment, et
 * c'est ce qui fait qu'aucun des deux n'est de trop.
 *
 * Les clés sont **exactement** celles de `coordonneesPersonnellesSchema`,
 * c'est-à-dire celles que `HRP-035` déclare ouvrables : un troisième
 * vocabulaire aurait fait d'une case cochée une case sans effet.
 */
export const modifierMesInformationsSchema = coordonneesPersonnellesSchema
  .extend({
    /** Valeurs des champs déclarés par l'entreprise. Validées par le service (`CA-5`). */
    champsPersonnalises: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type ModifierMesInformationsInput = z.infer<typeof modifierMesInformationsSchema>;

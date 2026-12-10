import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';
import {
  CODES_INDICATEUR,
  INDICATEURS,
  codeIndicateurSchema,
  periodeEstOrdonnee,
  periodeRefus,
  type CodeIndicateur,
  type Indicateur,
  type LigneIndicateur,
  type MotifMasquage,
  type Periode,
  type PeriodeAppliquee,
  type ReferenceIndicateur,
} from './indicateurs';
import type { CompteDesigne, PorteRapport } from './planification';

/**
 * Générateur de rapports configurable (`HRP-132`, `EXI-REP-04`).
 *
 * Six décisions portent ce fichier.
 *
 * **On compose des indicateurs, on n'écrit jamais de requête** (`CA-7`).
 * Une définition est une liste de **codes du registre** (`HRP-095`), de
 * **dimensions déclarées** et de **filtres nommés** : il n'existe aucun champ
 * où une expression, une colonne ou un fragment de SQL pourrait entrer, et
 * le schéma est `.strict()` à chaque niveau — une clé inconnue est refusée,
 * pas ignorée (`HRP-072`, `HRP-081`). Ce n'est pas une règle d'écran : c'est
 * la forme du contrat (`HRP-090`, `HRP-131`, même technique).
 *
 * **Une cellule est un appel du tableau de bord.** Découper par département
 * ne réécrit pas le turnover : la cellule « Ventes × T1 » est le turnover du
 * registre, calculé par le même moteur, sur la période T1 et le resserrement
 * « département = Ventes » — exactement ce que le tableau de bord rend avec
 * ces filtres-là. `CA-2` est donc une construction et non une vérification :
 * il n'existe pas de seconde formule qui pourrait diverger (`RG-REP-01`).
 *
 * **La compatibilité est une table totale, à côté du registre** et non un
 * champ sur l'indicateur (`HRP-096`, même partage que les sections) : le
 * domaine décrit un rangement du générateur, l'indicateur décrit une mesure.
 * Le `Record<CodeIndicateur, …>` fait d'un indicateur ajouté sans décision de
 * rangement une **erreur de compilation**. La dimension `PERIODE` n'y est
 * **pas déclarée, elle se déduit** de la temporalité : un indicateur
 * d'instant (`HRP-096`) n'a aucune période à découper, et deux sources pour
 * le même fait auraient fini par se contredire.
 *
 * **Le périmètre n'est jamais dans la définition** (`CA-3`). Elle porte des
 * filtres qui **resserrent** (`HRP-096`), jamais une population : celle-ci
 * vient de la porte empruntée par celui qui ouvre le rapport, et le même
 * rapport partagé rend l'entreprise aux RH et son équipe à un manager.
 *
 * **Le coût s'estime avant de calculer** (`CA-6`) par une fonction pure que
 * l'écran et le serveur partagent (`HRP-076`, même engagement) : un
 * avertissement calculé au navigateur et un refus calculé au serveur
 * auraient fini par ne pas tomber au même seuil.
 *
 * **Deux domaines sont déclarés sans indicateur** — postes et primes. Le
 * registre n'en porte aucun, et en écrire un ici aurait été une seconde
 * définition hors du registre ; un domaine vide n'est **pas proposé**
 * (`CA-1`), et il le sera le jour où le registre décidera d'y ranger
 * quelque chose, sans qu'une ligne de ce fichier change.
 */

// ---------------------------------------------------------------------------
// Les listes déclarées
// ---------------------------------------------------------------------------

export const DOMAINES_RAPPORT = ['EMPLOYES', 'CONGES', 'EVALUATIONS', 'POSTES', 'PRIMES'] as const;
export type DomaineRapport = (typeof DOMAINES_RAPPORT)[number];

/**
 * Les axes de découpage. Trois sont des **attributs du dossier** — ils
 * resserrent la population comme le filtre du tableau de bord —, le
 * quatrième découpe la **période**.
 */
export const DIMENSIONS_RAPPORT = ['DEPARTEMENT', 'SITE', 'GRADE', 'PERIODE'] as const;
export type DimensionRapport = (typeof DIMENSIONS_RAPPORT)[number];

export const DIMENSIONS_DOSSIER = ['DEPARTEMENT', 'SITE', 'GRADE'] as const;
export type DimensionDossier = (typeof DIMENSIONS_DOSSIER)[number];

/** Les libellés d'axe pour le fichier exporté ; l'écran a les siens (`HRP-006`). */
export const LIBELLES_DIMENSION: Readonly<Record<DimensionRapport, string>> = {
  DEPARTEMENT: 'Département',
  SITE: 'Site',
  GRADE: 'Grade',
  PERIODE: 'Période',
};

export const GRANULARITES_PERIODE = ['MOIS', 'TRIMESTRE', 'ANNEE'] as const;
export type GranularitePeriode = (typeof GRANULARITES_PERIODE)[number];

export const VISUALISATIONS_RAPPORT = ['TABLEAU', 'BARRES', 'COURBE'] as const;
export type VisualisationRapport = (typeof VISUALISATIONS_RAPPORT)[number];

/** Au-delà de deux axes, un tableau ne se lit plus : c'est un cube. */
export const DIMENSIONS_PAR_RAPPORT_MAX = 2;
export const INDICATEURS_PAR_RAPPORT_MAX = 6;
/** Trois ans de mois : au-delà, la granularité est mal choisie. */
export const SOUS_PERIODES_MAX = 36;
export const NOM_RAPPORT_MAX = 120;
export const PARTAGES_MAX = 50;

/**
 * Les seuils de coût (`CA-6`), en **calculs** — une cellule fois ses
 * indicateurs, plus le comptage de sa population.
 *
 * Des constantes et non un réglage (`HRP-046`, `HRP-066`) : aucun critère ne
 * demande à une entreprise de les déplacer, et une table sans écran est une
 * promesse vide. Mesurés sur le jeu de deux mille dossiers de `HRP-053` :
 * un calcul coûte quelques millisecondes, cent restent sous la seconde.
 */
export const SEUIL_AVERTISSEMENT_CALCULS = 100;
export const SEUIL_TACHE_DE_FOND_CALCULS = 600;
/** Au-delà, on ne calcule pas : le rapport est à reformuler. */
export const PLAFOND_CALCULS = 6000;

/** Le résultat d'une exécution différée se relit pendant un jour, puis s'efface. */
export const DUREE_CONSERVATION_EXECUTION_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// La compatibilité (`CA-1`)
// ---------------------------------------------------------------------------

export interface CompatibiliteIndicateur {
  domaine: DomaineRapport;
  /**
   * Les dimensions de dossier **refusées** — une exclusion nommée plutôt
   * qu'une liste d'acceptations : les trois attributs filtrent n'importe quel
   * indicateur ancré sur le dossier (`HRP-095`), et seul un découpage
   * redondant n'a pas de sens.
   */
  dimensionsExclues: readonly DimensionDossier[];
}

export const COMPATIBILITE_INDICATEURS: Readonly<Record<CodeIndicateur, CompatibiliteIndicateur>> =
  {
    effectif: { domaine: 'EMPLOYES', dimensionsExclues: [] },
    entrees: { domaine: 'EMPLOYES', dimensionsExclues: [] },
    sorties: { domaine: 'EMPLOYES', dimensionsExclues: [] },
    turnover: { domaine: 'EMPLOYES', dimensionsExclues: [] },
    // Une répartition par département, découpée par département, rendrait
    // une diagonale : chaque cellule ne contiendrait que sa propre ligne.
    repartition_departement: { domaine: 'EMPLOYES', dimensionsExclues: ['DEPARTEMENT'] },
    documents_expirant: { domaine: 'EMPLOYES', dimensionsExclues: [] },
    absence_jours: { domaine: 'CONGES', dimensionsExclues: [] },
    solde_moyen: { domaine: 'CONGES', dimensionsExclues: [] },
    absents_aujourdhui: { domaine: 'CONGES', dimensionsExclues: [] },
    absences_a_venir: { domaine: 'CONGES', dimensionsExclues: [] },
    demandes_en_attente: { domaine: 'CONGES', dimensionsExclues: [] },
    completion_evaluations: { domaine: 'EVALUATIONS', dimensionsExclues: [] },
    distribution_scores: { domaine: 'EVALUATIONS', dimensionsExclues: [] },
    evaluations_en_retard: { domaine: 'EVALUATIONS', dimensionsExclues: [] },
  };

/** Les dimensions d'un indicateur — `PERIODE` déduite de sa temporalité. */
export function dimensionsDe(code: CodeIndicateur): readonly DimensionRapport[] {
  const exclues = COMPATIBILITE_INDICATEURS[code].dimensionsExclues;
  const dossier = DIMENSIONS_DOSSIER.filter((d) => !exclues.includes(d));
  return INDICATEURS[code].temporalite === 'PERIODE' ? [...dossier, 'PERIODE'] : dossier;
}

/** Les dimensions communes à tous les indicateurs retenus. */
export function dimensionsCompatibles(
  codes: readonly CodeIndicateur[],
): readonly DimensionRapport[] {
  return DIMENSIONS_RAPPORT.filter((dimension) =>
    codes.every((code) => dimensionsDe(code).includes(dimension)),
  );
}

/**
 * Les indicateurs proposables dans un domaine, pour des dimensions déjà
 * choisies, **filtrés par les droits** — la permission supplémentaire d'un
 * indicateur s'applique ici comme au tableau de bord (`HRP-095`).
 */
export function indicateursCompatibles(
  domaine: DomaineRapport,
  dimensions: readonly DimensionRapport[],
  detient: (permission: Permission) => boolean,
): readonly Indicateur[] {
  return CODES_INDICATEUR.filter(
    (code) =>
      COMPATIBILITE_INDICATEURS[code].domaine === domaine &&
      dimensions.every((d) => dimensionsDe(code).includes(d)),
  )
    .map((code) => INDICATEURS[code])
    .filter((i) => i.permission === null || detient(i.permission));
}

export interface DomaineCatalogue {
  code: DomaineRapport;
  indicateurs: readonly (Indicateur & { dimensions: readonly DimensionRapport[] })[];
}

/**
 * Le catalogue du générateur : les domaines **qui ont quelque chose à
 * proposer** à cet appelant (`CA-1`). Un domaine vide n'apparaît pas — un
 * choix qui ne mène à rien se lit comme une panne (`HRP-096`, `CA-3`).
 */
export function catalogueGenerateur(
  detient: (permission: Permission) => boolean,
): readonly DomaineCatalogue[] {
  return DOMAINES_RAPPORT.map((domaine) => ({
    code: domaine,
    indicateurs: indicateursCompatibles(domaine, [], detient).map((i) => ({
      ...i,
      dimensions: dimensionsDe(i.code),
    })),
  })).filter((d) => d.indicateurs.length > 0);
}

/**
 * Les visualisations d'une combinaison : une courbe suit le temps, des barres
 * demandent un axe, et une répartition (`SERIE`) ne se lit qu'en tableau —
 * dessiner une série par cellule ferait cent petits diagrammes illisibles.
 */
export function visualisationsCompatibles(
  codes: readonly CodeIndicateur[],
  dimensions: readonly DimensionRapport[],
): readonly VisualisationRapport[] {
  const serie = codes.some((code) => INDICATEURS[code].forme === 'SERIE');
  if (serie || dimensions.length === 0) return ['TABLEAU'];
  return dimensions.includes('PERIODE') ? ['TABLEAU', 'BARRES', 'COURBE'] : ['TABLEAU', 'BARRES'];
}

/**
 * La porte par laquelle un compte ouvre un rapport composé (`CA-3`).
 *
 * `RH` d'abord, comme le tableau de bord et les planifications
 * (`porteDuDestinataire`, `HRP-129`) ; et il lui faut **au moins un**
 * indicateur lisible — un rapport partagé qui ne s'ouvre sur rien n'est pas
 * un partage.
 */
export function porteDuLecteur(
  codes: readonly CodeIndicateur[],
  detient: (permission: Permission) => boolean,
): PorteRapport | null {
  const unLisible = codes.some((code) => {
    const permission = INDICATEURS[code].permission;
    return permission === null || detient(permission);
  });
  if (!unLisible) return null;
  if (detient(PERMISSIONS.RAPPORTS_RH_CONSULTER)) return 'RH';
  if (detient(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)) return 'EQUIPE';
  return null;
}

// ---------------------------------------------------------------------------
// La période découpée
// ---------------------------------------------------------------------------

/** Une sous-période, avec la clé qui la désigne dans un axe. */
export interface SousPeriode extends Periode {
  cle: string;
}

/**
 * Découpe une période en mois, trimestres ou années civils, **rognés aux
 * bornes** : un rapport du 15 janvier au 14 mars rend « janvier » du 15 au
 * 31. Toutes dates civiles, en UTC — un changement d'heure ne déplace pas un
 * mois (`HRP-055`, même précaution).
 */
export function decouperPeriode(
  periode: Periode,
  granularite: GranularitePeriode,
): readonly SousPeriode[] {
  const pas = granularite === 'MOIS' ? 1 : granularite === 'TRIMESTRE' ? 3 : 12;
  const debut = new Date(`${periode.debut}T00:00:00.000Z`);
  const moisDebut =
    granularite === 'MOIS'
      ? debut.getUTCMonth()
      : granularite === 'TRIMESTRE'
        ? debut.getUTCMonth() - (debut.getUTCMonth() % 3)
        : 0;

  const resultat: SousPeriode[] = [];
  let courant = new Date(Date.UTC(debut.getUTCFullYear(), moisDebut, 1));
  // La borne garde la boucle finie même sur une entrée que le schéma aurait
  // dû refuser : on s'arrête un cran après le plafond, et l'appelant refuse.
  while (dateCivile(courant) <= periode.fin && resultat.length <= SOUS_PERIODES_MAX) {
    const suivant = new Date(Date.UTC(courant.getUTCFullYear(), courant.getUTCMonth() + pas, 1));
    const dernier = new Date(suivant.getTime() - 24 * 60 * 60 * 1000);
    const annee = courant.getUTCFullYear();
    const mois = courant.getUTCMonth();
    resultat.push({
      cle:
        granularite === 'MOIS'
          ? `${String(annee)}-${String(mois + 1).padStart(2, '0')}`
          : granularite === 'TRIMESTRE'
            ? `${String(annee)}-T${String(mois / 3 + 1)}`
            : String(annee),
      debut: maxDate(dateCivile(courant), periode.debut),
      fin: minDate(dateCivile(dernier), periode.fin),
    });
    courant = suivant;
  }
  return resultat;
}

function dateCivile(date: Date): string {
  return date.toISOString().slice(0, 10);
}
function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}
function minDate(a: string, b: string): string {
  return a < b ? a : b;
}

// ---------------------------------------------------------------------------
// La définition (`RapportCompose.definition`)
// ---------------------------------------------------------------------------

export const REFUS_GENERATEUR = {
  INDICATEUR_HORS_DOMAINE: 'rapport-indicateur-hors-domaine',
  INDICATEURS_EN_DOUBLE: 'rapport-indicateurs-en-double',
  DIMENSIONS_EN_DOUBLE: 'rapport-dimensions-en-double',
  DIMENSION_INCOMPATIBLE: 'rapport-dimension-incompatible',
  GRANULARITE_REQUISE: 'rapport-granularite-requise',
  GRANULARITE_SANS_PERIODE: 'rapport-granularite-sans-periode',
  FILTRE_ET_DIMENSION: 'rapport-filtre-et-dimension',
  TROP_DE_SOUS_PERIODES: 'rapport-trop-de-sous-periodes',
  VISUALISATION_INCOMPATIBLE: 'rapport-visualisation-incompatible',
  /** `CA-6` — au-delà du plafond, on ne calcule pas. */
  TROP_COUTEUX: 'rapport-trop-couteux',
  /** `CA-6` — l'avertissement précède l'exécution, et il est exigé au serveur. */
  CONFIRMATION_REQUISE: 'rapport-confirmation-requise',
  /** Un rapport partagé dont aucun indicateur n'est lisible par qui l'ouvre. */
  AUCUN_INDICATEUR_LISIBLE: 'rapport-aucun-indicateur-lisible',
  /** `CA-5` — trop coûteux pour un export immédiat : il part de l'exécution différée. */
  EXPORT_DIFFERE: 'rapport-export-differe',
  EXECUTION_NON_TERMINEE: 'rapport-execution-non-terminee',
  /** Une exécution calculée sous une portée que l'export ne couvre pas exactement. */
  EXPORT_PORTEE_DIFFERENTE: 'rapport-export-portee-differente',
  ARCHIVE: 'rapport-archive',
  REPRISE_SANS_OBJET: 'rapport-reprise-sans-objet',
  PARTAGE_NON_ELIGIBLE: 'rapport-partage-non-eligible',
  PARTAGES_EN_DOUBLE: 'rapport-partages-en-double',
  /** Modifier, partager, archiver : l'auteur seul (`CA-8` : sinon, reprendre). */
  RESERVE_A_L_AUTEUR: 'rapport-reserve-a-l-auteur',
  /** Une définition enregistrée que le schéma d'aujourd'hui refuse. */
  DEFINITION_PERIMEE: 'rapport-definition-perimee',
} as const;

export type RefusGenerateur = (typeof REFUS_GENERATEUR)[keyof typeof REFUS_GENERATEUR];

/**
 * Les filtres : des identifiants, et rien d'autre (`CA-7`). `gradeId: null`
 * désigne « sans grade » — le seul attribut de dossier facultatif
 * (`HRP-036`).
 */
export const filtresRapportSchema = z
  .object({
    departementId: z.uuid().optional(),
    siteId: z.uuid().optional(),
    gradeId: z.uuid().nullable().optional(),
  })
  .strict();

export type FiltresRapport = z.infer<typeof filtresRapportSchema>;

const definitionObjet = z
  .object({
    /** La forme versionnée : une définition enregistrée doit se relire demain. */
    version: z.literal(1),
    domaine: z.enum(DOMAINES_RAPPORT),
    indicateurs: z.array(codeIndicateurSchema).min(1).max(INDICATEURS_PAR_RAPPORT_MAX),
    dimensions: z.array(z.enum(DIMENSIONS_RAPPORT)).max(DIMENSIONS_PAR_RAPPORT_MAX),
    granularite: z.enum(GRANULARITES_PERIODE).nullable(),
    periode: z.object({ debut: z.iso.date(), fin: z.iso.date() }).strict(),
    filtres: filtresRapportSchema,
    visualisation: z.enum(VISUALISATIONS_RAPPORT),
  })
  .strict();

export type DefinitionRapport = z.infer<typeof definitionObjet>;

export interface RefusDefinition {
  field: string;
  rule: RefusGenerateur;
  params?: Record<string, string | number>;
}

/**
 * Tous les refus d'une définition, **en une passe** — la fonction que
 * l'écran appelle à chaque choix et que le schéma applique (`HRP-076`).
 */
export function verifierDefinition(definition: DefinitionRapport): readonly RefusDefinition[] {
  const refus: RefusDefinition[] = [];
  const { indicateurs, dimensions } = definition;

  // L'ordre des bornes est refusé par le schéma, avec le message partagé de
  // `periodeRefus` : le redire ici aurait fait deux refus pour une faute.
  if (new Set(indicateurs).size !== indicateurs.length) {
    refus.push({ field: 'indicateurs', rule: REFUS_GENERATEUR.INDICATEURS_EN_DOUBLE });
  }
  if (new Set(dimensions).size !== dimensions.length) {
    refus.push({ field: 'dimensions', rule: REFUS_GENERATEUR.DIMENSIONS_EN_DOUBLE });
  }

  for (const code of indicateurs) {
    if (COMPATIBILITE_INDICATEURS[code].domaine !== definition.domaine) {
      refus.push({
        field: 'indicateurs',
        rule: REFUS_GENERATEUR.INDICATEUR_HORS_DOMAINE,
        params: { indicateur: code, domaine: definition.domaine },
      });
    }
    for (const dimension of dimensions) {
      if (!dimensionsDe(code).includes(dimension)) {
        refus.push({
          field: 'dimensions',
          rule: REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE,
          params: { indicateur: code, dimension },
        });
      }
    }
  }

  const parPeriode = dimensions.includes('PERIODE');
  if (parPeriode && definition.granularite === null) {
    refus.push({ field: 'granularite', rule: REFUS_GENERATEUR.GRANULARITE_REQUISE });
  }
  if (!parPeriode && definition.granularite !== null) {
    refus.push({ field: 'granularite', rule: REFUS_GENERATEUR.GRANULARITE_SANS_PERIODE });
  }
  if (parPeriode && definition.granularite !== null && periodeEstOrdonnee(definition.periode)) {
    const nombre = decouperPeriode(definition.periode, definition.granularite).length;
    if (nombre > SOUS_PERIODES_MAX) {
      refus.push({
        field: 'granularite',
        rule: REFUS_GENERATEUR.TROP_DE_SOUS_PERIODES,
        params: { nombre, maximum: SOUS_PERIODES_MAX },
      });
    }
  }

  /*
   * Filtrer et découper sur le même axe ne laisserait qu'une ligne : « par
   * département, pour le département Ventes ». C'est presque toujours une
   * erreur de saisie, et la refuser dit laquelle des deux on voulait.
   */
  const filtreSur: Readonly<Record<DimensionDossier, boolean>> = {
    DEPARTEMENT: definition.filtres.departementId !== undefined,
    SITE: definition.filtres.siteId !== undefined,
    GRADE: definition.filtres.gradeId !== undefined,
  };
  for (const dimension of DIMENSIONS_DOSSIER) {
    if (filtreSur[dimension] && dimensions.includes(dimension)) {
      refus.push({
        field: 'filtres',
        rule: REFUS_GENERATEUR.FILTRE_ET_DIMENSION,
        params: { dimension },
      });
    }
  }

  if (!visualisationsCompatibles(indicateurs, dimensions).includes(definition.visualisation)) {
    refus.push({
      field: 'visualisation',
      rule: REFUS_GENERATEUR.VISUALISATION_INCOMPATIBLE,
      params: { visualisation: definition.visualisation },
    });
  }

  return refus;
}

export const definitionRapportSchema = definitionObjet
  .refine((d) => periodeEstOrdonnee(d.periode), {
    ...periodeRefus,
    path: ['periode', 'fin'],
  })
  .superRefine((definition, contexte) => {
    if (!periodeEstOrdonnee(definition.periode)) return;
    for (const refus of verifierDefinition(definition)) {
      contexte.addIssue({
        code: 'custom',
        message: refus.rule,
        path: refus.field.split('.'),
        params: { rule: refus.rule, ...(refus.params ?? {}) },
      });
    }
  });

/** Le calcul d'une définition, et la confirmation d'un coût annoncé (`CA-6`). */
export const calculRapportSchema = z
  .object({
    definition: definitionRapportSchema,
    confirmation: z.boolean().optional(),
  })
  .strict();
export type CalculRapport = z.infer<typeof calculRapportSchema>;

export const estimationRapportSchema = z.object({ definition: definitionRapportSchema }).strict();

export const calculRapportEnregistreSchema = z
  .object({ confirmation: z.boolean().optional() })
  .strict();

export const rapportComposeSchema = z
  .object({
    nom: z.string().trim().min(1).max(NOM_RAPPORT_MAX),
    definition: definitionRapportSchema,
  })
  .strict();
export type SaisieRapportCompose = z.infer<typeof rapportComposeSchema>;

/**
 * Les partages : des **comptes**, jamais des adresses (`HRP-129`, même
 * règle), et le jeu s'envoie **en entier** (`HRP-024`, `HRP-098`).
 */
export const partagesRapportSchema = z
  .object({ destinataires: z.array(z.uuid()).max(PARTAGES_MAX) })
  .strict();
export type PartagesRapport = z.infer<typeof partagesRapportSchema>;

// ---------------------------------------------------------------------------
// Le coût (`CA-6`)
// ---------------------------------------------------------------------------

export const NIVEAUX_COUT = ['IMMEDIAT', 'AVERTISSEMENT', 'TACHE_DE_FOND', 'REFUSE'] as const;
export type NiveauCout = (typeof NIVEAUX_COUT)[number];

export interface EstimationCout {
  /** Le nombre de valeurs par axe, dans l'ordre des dimensions. */
  cardinalites: readonly number[];
  cellules: number;
  calculs: number;
  niveau: NiveauCout;
}

/**
 * L'estimation d'une combinaison, avant toute exécution.
 *
 * La ligne des totaux compte comme une cellule de plus : elle est calculée
 * aussi, et c'est elle qui se compare au tableau de bord (`CA-2`).
 */
export function estimerCout(indicateurs: number, cardinalites: readonly number[]): EstimationCout {
  const cellules = cardinalites.reduce((produit, n) => produit * n, 1);
  const calculs = (cellules + (cardinalites.length > 0 ? 1 : 0)) * (indicateurs + 1);
  const niveau: NiveauCout =
    calculs > PLAFOND_CALCULS
      ? 'REFUSE'
      : calculs > SEUIL_TACHE_DE_FOND_CALCULS
        ? 'TACHE_DE_FOND'
        : calculs > SEUIL_AVERTISSEMENT_CALCULS
          ? 'AVERTISSEMENT'
          : 'IMMEDIAT';
  return { cardinalites, cellules, calculs, niveau };
}

/** Un coût qui demande d'être confirmé avant de partir. */
export function confirmationRequise(niveau: NiveauCout): boolean {
  return niveau === 'AVERTISSEMENT' || niveau === 'TACHE_DE_FOND';
}

// ---------------------------------------------------------------------------
// Le résultat
// ---------------------------------------------------------------------------

/** Une valeur d'axe. `cle: null` désigne « sans grade ». */
export interface ValeurDimension {
  dimension: DimensionRapport;
  cle: string | null;
  libelle: string;
}

export interface AxeRapport {
  dimension: DimensionRapport;
  valeurs: readonly ValeurDimension[];
}

/**
 * Le chiffre d'un indicateur dans une cellule.
 *
 * **Pas la déclaration** : définition, formule et unité voyagent **une fois**
 * dans `RapportCalcule.indicateurs` (`CA-9`) — les répéter dans trois cents
 * cellules aurait multiplié la réponse sans rien apprendre de plus.
 */
export interface ValeurComposee {
  code: CodeIndicateur;
  reference: ReferenceIndicateur;
  population: number;
  valeur: number | null;
  masque: boolean;
  motifMasquage: MotifMasquage | null;
  series: readonly LigneIndicateur[];
}

export interface CelluleRapport {
  /** Une valeur par axe, dans l'ordre des dimensions. */
  coordonnees: readonly ValeurDimension[];
  population: number;
  valeurs: readonly ValeurComposee[];
}

export interface RapportCalcule {
  definition: DefinitionRapport;
  /** La porte empruntée, c'est-à-dire le périmètre (`CA-3`). */
  porte: PorteRapport;
  periode: PeriodeAppliquee;
  instant: string;
  /** Les personnes du périmètre et des filtres sur la période. */
  population: number;
  /** `CA-9` — la définition de chaque indicateur calculé, consultable. */
  indicateurs: readonly Indicateur[];
  /**
   * Les indicateurs de la définition que l'appelant ne lit pas (`HRP-095`) :
   * écartés et **dits**, plutôt que de refuser tout le rapport (`HRP-069`).
   */
  indicateursFermes: readonly CodeIndicateur[];
  axes: readonly AxeRapport[];
  /** Sans découpage : exactement ce que le tableau de bord rend (`CA-2`). */
  totaux: readonly ValeurComposee[];
  cellules: readonly CelluleRapport[];
  cout: EstimationCout;
}

export interface EstimationRapport {
  axes: readonly { dimension: DimensionRapport; valeurs: number }[];
  cout: EstimationCout;
  indicateursFermes: readonly CodeIndicateur[];
}

export const STATUTS_EXECUTION_RAPPORT = ['EN_ATTENTE', 'EN_COURS', 'TERMINEE', 'ECHEC'] as const;
export type StatutExecutionRapport = (typeof STATUTS_EXECUTION_RAPPORT)[number];

export interface ExecutionRapportVue {
  id: string;
  rapportId: string | null;
  nom: string | null;
  porte: PorteRapport;
  statut: StatutExecutionRapport;
  demandeeLe: string;
  termineeLe: string | null;
  expireLe: string | null;
  cout: EstimationCout;
  /** Présent seulement quand l'exécution est terminée. */
  rapport: RapportCalcule | null;
}

/** La réponse d'un calcul : le rapport, ou l'exécution différée (`CA-6`). */
export type ReponseCalculRapport =
  | { statut: 'CALCULE'; rapport: RapportCalcule }
  | { statut: 'DIFFERE'; execution: ExecutionRapportVue };

// ---------------------------------------------------------------------------
// Le rapport enregistré
// ---------------------------------------------------------------------------

export interface RapportComposeVue {
  id: string;
  nom: string;
  definition: DefinitionRapport;
  createur: CompteDesigne;
  /** `CA-8` — un créateur parti ne retire rien à ceux qui ont reçu le rapport. */
  createurActif: boolean;
  partages: readonly CompteDesigne[];
  creeLe: string;
  modifieLe: string;
  archive: boolean;
  /** Ce que l'appelant peut faire, dit par le serveur (`HRP-069`). */
  actions: {
    modifier: boolean;
    partager: boolean;
    archiver: boolean;
    reprendre: boolean;
    exporter: boolean;
  };
}

export interface RapportsComposes {
  rapports: readonly RapportComposeVue[];
  /** Les exécutions différées de l'appelant, encore lisibles. */
  executions: readonly ExecutionRapportVue[];
}

/** Les comptes à qui partager, avec la porte par laquelle ils liront. */
export interface DestinatairePartage extends CompteDesigne {
  porte: PorteRapport;
}

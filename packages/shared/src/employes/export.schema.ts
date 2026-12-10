/**
 * Colonnes de l'export de l'annuaire (HRP-042, CA-3).
 *
 * La règle du ticket tient en une phrase : **on n'exporte que ce que
 * l'utilisateur peut déjà voir**. Elle est écrite ici comme une fonction
 * pure, pour qu'elle s'éprouve droit par droit sans base ni requête — et
 * parce que c'est elle, et non le contrôleur, qui décide de ce qui sort de la
 * plateforme.
 */

import { annuaireQuerySchema } from './annuaire.schema';

/** Ce que l'appelant a le droit de lire, tel que la garde l'a établi. */
export interface DroitsExport {
  /** `employes.fiche.consulter` — matricule et ligne hiérarchique. */
  fiche: boolean;
  /** `employes.coordonnees.consulter` — adresse, téléphones, contact d'urgence. */
  coordonnees: boolean;
  /** `employes.salaire.consulter`. */
  salaire: boolean;
}

/** Une colonne : sa clé stable, et l'en-tête français écrit dans le fichier. */
export interface ColonneExport {
  cle: string;
  entete: string;
}

/**
 * Colonnes vues par tout détenteur de l'export.
 *
 * Exactement la projection de l'annuaire (`HRP-041`), aux noms près :
 * département et site sortent en **libellés** et non en identifiants — un
 * tableur ne sert à rien s'il faut une table de correspondance pour le lire.
 */
const COLONNES_ANNUAIRE: readonly ColonneExport[] = [
  { cle: 'nom', entete: 'Nom' },
  { cle: 'prenom', entete: 'Prénom' },
  { cle: 'poste', entete: 'Poste' },
  { cle: 'emailPro', entete: 'Adresse professionnelle' },
  { cle: 'departement', entete: 'Département' },
  { cle: 'site', entete: 'Site' },
];

const COLONNES_FICHE: readonly ColonneExport[] = [
  { cle: 'matricule', entete: 'Matricule' },
  { cle: 'manager', entete: 'Manager' },
  { cle: 'dateEmbauche', entete: 'Date d’embauche' },
];

const COLONNES_COORDONNEES: readonly ColonneExport[] = [
  { cle: 'telephone', entete: 'Téléphone professionnel' },
  { cle: 'telephonePersonnel', entete: 'Téléphone personnel' },
  { cle: 'emailPersonnel', entete: 'Adresse personnelle' },
  { cle: 'adresse', entete: 'Adresse' },
  { cle: 'codePostal', entete: 'Code postal' },
  { cle: 'ville', entete: 'Ville' },
  { cle: 'pays', entete: 'Pays' },
];

const COLONNES_SALAIRE: readonly ColonneExport[] = [
  { cle: 'salaire', entete: 'Salaire' },
  { cle: 'devise', entete: 'Devise' },
  { cle: 'salaireEffetAu', entete: 'Salaire — date d’effet' },
];

/**
 * Colonnes du fichier, selon les droits (`CA-3`).
 *
 * L'ordre est stable et va du plus large au plus confidentiel : un fichier
 * dont les colonnes changeraient de place d'un export à l'autre casserait
 * toute reprise automatique en aval.
 */
export function colonnesExport(droits: DroitsExport): ColonneExport[] {
  return [
    ...COLONNES_ANNUAIRE,
    ...(droits.fiche ? COLONNES_FICHE : []),
    ...(droits.coordonnees ? COLONNES_COORDONNEES : []),
    ...(droits.salaire ? COLONNES_SALAIRE : []),
  ];
}

/**
 * Filtres de l'export : **ceux de l'annuaire, sans la pagination**.
 *
 * `CA-2` exige que le fichier contienne les lignes affichées, dans le même
 * ordre — mais toutes, pas la page en cours. L'écran envoie donc son URL
 * telle quelle ; `page` et `pageSize` y figurent et sont ignorés.
 */
export const exportAnnuaireQuerySchema = annuaireQuerySchema.omit({
  page: true,
  pageSize: true,
});

export type ExportAnnuaireQuery = typeof exportAnnuaireQuerySchema._zod.output;

/** Nom du fichier proposé au téléchargement. */
export const NOM_FICHIER_EXPORT = 'annuaire.csv';

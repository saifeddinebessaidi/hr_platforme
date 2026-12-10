import { arrondirDivision } from '../calculs/arrondi';
import { motifMasquage, type MotifMasquage } from '../rapports/indicateurs';
import { MOTIFS_PRIME_ECARTEE, type MotifPrimeEcartee, type ResultatPrime } from './calcul';

/**
 * Simulation d'une politique de primes (HRP-118, `EXI-PRI-01`).
 *
 * « Une politique de primes engage un budget conséquent ; la voir avant de
 * la publier évite une mauvaise surprise » — c'est l'écran entier, et la
 * simulation est ce qui le rend utile.
 *
 * **Le seuil de ré-identification porte aussi sur le total, et pas seulement
 * sur les lignes** (`HRP-095`, `CA-5`, seuil posé une fois). Un rapport
 * regarde une population que l'entreprise s'est donnée ; ici la population
 * est **choisie par celui qui simule**, champ par champ, si bien qu'un
 * département, un grade et une ancienneté suffisent à la réduire à une
 * personne — et le coût total serait alors sa prime, dont son salaire se
 * déduit en deux divisions. Masquer les colonnes sans masquer le total
 * aurait laissé la sonde ouverte sous la protection.
 *
 * **Les effectifs, eux, ne sont pas masqués** : compter des gens ne dit rien
 * de leur rémunération, et `CA-6` demande précisément ce compteur en direct.
 */

/**
 * `CA-7` — la simulation demande des scores finalisés.
 *
 * Un **code** et non une phrase (`HRP-007`, `HRP-097`) : l'écran le traduit,
 * et le rendre ici aurait mis du français dans une réponse d'API. Un refus
 * et non un coût de zéro — « aucune campagne finalisée » et « cette
 * politique ne coûte rien » sont deux situations qu'un chiffre nul aurait
 * confondues (`HRP-083`, `HRP-092`).
 */
export const REFUS_SIMULATION_PRIME = {
  AUCUNE_CAMPAGNE_FINALISEE: 'prime-simulation-sans-campagne',
} as const;

export type RefusSimulationPrime =
  (typeof REFUS_SIMULATION_PRIME)[keyof typeof REFUS_SIMULATION_PRIME];

/** La campagne dont les scores servent de base — jamais choisie, déduite. */
export interface CampagneSimulee {
  id: string;
  nom: string;
  /** Période évaluée, telle que la campagne la porte. */
  periodeDebut: string;
  periodeFin: string;
  /** Combien de ses évaluations sont finalisées. */
  evaluationsFinalisees: number;
}

/** Un dossier passé au calcul, réduit à ce que l'agrégation regarde. */
export interface DossierSimule {
  departementId: string;
  resultat: ResultatPrime;
}

/** `CA-1` — la répartition par département. */
export interface LigneDepartementSimulation {
  departementId: string;
  departement: string;
  /** Dossiers retenus, c'est-à-dire ceux dont la prime se calcule. */
  effectif: number;
  totalCentimes: number | null;
  moyenneCentimes: number | null;
  motifMasquage: MotifMasquage | null;
}

/** Les écartés, par motif — jamais fondus dans un zéro (`HRP-083`). */
export interface EcartSimulation {
  motif: MotifPrimeEcartee;
  effectif: number;
}

export interface SimulationPrime {
  campagne: CampagneSimulee;
  /** ISO 4217, reprise de l'entreprise : un montant sans devise ne se lit pas. */
  devise: string;
  /** Dossiers que la population couvre. */
  eligibles: number;
  /** Parmi eux, ceux dont la prime se calcule. */
  retenus: number;
  ecartes: readonly EcartSimulation[];
  /** Combien atteignent le plafond : c'est lui qu'on vient régler. */
  plafonnes: number;
  totalCentimes: number | null;
  moyenneCentimes: number | null;
  motifMasquage: MotifMasquage | null;
  parDepartement: readonly LigneDepartementSimulation[];
}

/**
 * `CA-1` — compose la simulation depuis les calculs, en **fonction pure**.
 *
 * L'agrégation vit ici et non dans le service pour la raison de `HRP-092` :
 * le détour par la base aurait rendu des moyennes en `double precision` là
 * où tout vit en centimes entiers, et surtout « combien ça coûte » doit
 * s'éprouver sur un tableau de cas, sans campagne ni dossier.
 */
export function composerSimulation(
  campagne: CampagneSimulee,
  devise: string,
  dossiers: readonly DossierSimule[],
  libelles: ReadonlyMap<string, string>,
): SimulationPrime {
  const retenus = dossiers.filter(
    (dossier): dossier is DossierSimule & { resultat: { calculable: true } } =>
      dossier.resultat.calculable,
  );

  const totalCentimes = retenus.reduce(
    (somme, dossier) => somme + dossier.resultat.montantCentimes,
    0,
  );

  // Les motifs suivent l'**ordre déclaré** et non celui des rencontres
  // (`HRP-079`, `HRP-093`) : un ordre d'apparition aurait changé de place
  // d'une simulation à l'autre, sous des chiffres qu'on compare.
  const ecartes = MOTIFS_PRIME_ECARTEE.map((motif) => ({
    motif,
    effectif: dossiers.filter(
      (dossier) => !dossier.resultat.calculable && dossier.resultat.motif === motif,
    ).length,
  })).filter((ecart) => ecart.effectif > 0);

  const parDepartement = [...grouperParDepartement(retenus).entries()]
    .map(([departementId, lignes]) =>
      ligneDepartement(departementId, libelles.get(departementId) ?? '', lignes),
    )
    .sort((a, b) => a.departement.localeCompare(b.departement, 'fr'));

  const masquage = motifMasquage(retenus.length);

  return {
    campagne,
    devise,
    eligibles: dossiers.length,
    retenus: retenus.length,
    ecartes,
    plafonnes: retenus.filter((dossier) => dossier.resultat.plafonne).length,
    totalCentimes: masquage === null ? totalCentimes : null,
    moyenneCentimes: masquage === null ? moyenne(totalCentimes, retenus.length) : null,
    motifMasquage: masquage,
    parDepartement,
  };
}

function grouperParDepartement(
  retenus: readonly (DossierSimule & { resultat: { calculable: true } })[],
): Map<string, (DossierSimule & { resultat: { calculable: true } })[]> {
  const groupes = new Map<string, (DossierSimule & { resultat: { calculable: true } })[]>();
  for (const dossier of retenus) {
    const existant = groupes.get(dossier.departementId);
    if (existant) existant.push(dossier);
    else groupes.set(dossier.departementId, [dossier]);
  }
  return groupes;
}

function ligneDepartement(
  departementId: string,
  departement: string,
  lignes: readonly (DossierSimule & { resultat: { calculable: true } })[],
): LigneDepartementSimulation {
  const total = lignes.reduce((somme, ligne) => somme + ligne.resultat.montantCentimes, 0);
  const masquage = motifMasquage(lignes.length);

  return {
    departementId,
    departement,
    effectif: lignes.length,
    totalCentimes: masquage === null ? total : null,
    moyenneCentimes: masquage === null ? moyenne(total, lignes.length) : null,
    motifMasquage: masquage,
  };
}

/**
 * **Rien de retenu n'est pas zéro** (`HRP-083`, `HRP-092`, `HRP-109`) : sans
 * aucun dossier retenu la moyenne vaut `null` et s'affiche « — » ; zéro
 * ferait d'une politique que personne ne touche la moins chère du catalogue.
 */
function moyenne(totalCentimes: number, effectif: number): number | null {
  return effectif === 0 ? null : arrondirDivision(totalCentimes, effectif);
}

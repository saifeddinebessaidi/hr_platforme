import { motifsPortes, type Exemption, type MotifInterdit } from './perimetre';

export {
  fautifs,
  formesDuNom,
  lireSource,
  nomsDeclaresPrisma,
  segmentsDeRoutesWeb,
  type MotifInterdit,
} from './perimetre';

/**
 * Le filet de non-régression du cadrage produit (HRP-085, `CA-4`, `CA-6`).
 *
 * Le cadrage dit ce qui **n'existe pas** : ni auto-évaluation, ni feedback
 * entre pairs, ni ascendant, ni 360°, ni anonymat. Une décision de cette
 * nature ne se vérifie pas en relisant la documentation six mois plus tard —
 * elle s'écrit une fois, en test, et c'est lui qui la tient.
 *
 * **Le mécanisme est commun à `HRP-116`** et vit dans `perimetre.ts` : ce
 * qui change d'un filet de cadrage à l'autre est la liste des motifs, jamais
 * la façon de lire un nom.
 *
 * **Le filet regarde des noms déclarés, jamais de la prose.** Chemins de
 * routes, noms de handlers, codes de permission, entrées de navigation, noms
 * de modèles, de champs et de colonnes, segments d'URL du web. Scanner les
 * commentaires aurait fait échouer la suite sur les phrases qui **expliquent**
 * la décision — à commencer par celle-ci —, et la seule correction possible
 * aurait été d'effacer l'explication.
 *
 * **Le filet se vérifie lui-même** (`HRP-074`, même exigence) : il est passé
 * sur des noms fautifs fabriqués autant que sur les noms réels. Un contrôle
 * qui ne trouve jamais rien laisse passer les écrans fautifs aussi.
 */

/**
 * Les cinq formes proscrites par le cadrage.
 *
 * Elles sont éprouvées sur **deux formes** d'un même nom — mots séparés et
 * mots collés — si bien que `self_review`, `selfReview` et `selfreview` sont
 * attrapés par la même ligne. Écrire une variante par graphie aurait garanti
 * l'oubli de la sixième.
 */
export const MOTIFS_INTERDITS: readonly MotifInterdit[] = [
  {
    code: 'AUTO_EVALUATION',
    libelle: 'auto-évaluation',
    expression: / (auto|self) ?(eval|evaluation|evaluer|notation|review|assessment|rating)/,
  },
  {
    code: 'PAIR',
    libelle: 'évaluation entre pairs',
    expression:
      / peers? | pairs | peer ?(review|feedback|evaluation)| pair ?(review|feedback|evaluation)/,
  },
  { code: 'TROIS_CENT_SOIXANTE', libelle: 'évaluation 360°', expression: / 360/ },
  {
    code: 'ASCENDANT',
    libelle: 'feedback ascendant',
    expression: / ascendante?s? | upward ?(review|feedback)?/,
  },
  { code: 'ANONYMAT', libelle: 'anonymat', expression: / anonym/ },
];

/**
 * Les noms que le filet laisse passer **nommément** (`HRP-099`).
 *
 * La racine `anonym` est volontairement large : le cadrage proscrit l'anonymat
 * d'un évaluateur, et une expression étroite aurait laissé passer la sixième
 * graphie. Mais l'anonymisation d'un dossier au titre de la protection des
 * données personnelles porte la même racine sans rien avoir à faire avec la
 * notation : c'est l'inverse d'une fonctionnalité d'évaluation anonyme — on y
 * **retire** un nom d'un dossier parti, on n'y cache pas l'auteur d'un
 * jugement.
 *
 * Une **liste nommée et non une racine restreinte** : un filtre dit ce qui
 * n'existe pas, une liste dit ce qui existe (`HRP-085`, même arbitrage). Tout
 * nouveau nom portant la racine échoue donc toujours, et demande une décision
 * écrite ici — là où desserrer l'expression l'aurait accordée d'office à tout
 * ce qui viendrait ensuite.
 */
export const NOMS_HORS_PERIMETRE: readonly Exemption[] = [
  {
    nom: '/employes/:employeId/donnees/anonymisation',
    raison: 'HRP-099 — anonymisation d’un dossier parti (RGPD), hors évaluation',
  },
  {
    nom: 'DonneesEmployeController.anonymiser',
    raison: 'HRP-099 — anonymisation d’un dossier parti (RGPD), hors évaluation',
  },
  {
    nom: 'employes.donnees.anonymiser',
    raison: 'HRP-099 — permission d’anonymisation d’un dossier, hors évaluation',
  },
  { nom: 'anonymizedAt', raison: 'HRP-099 — date d’anonymisation du dossier' },
  { nom: 'anonymized_at', raison: 'HRP-099 — colonne de la date d’anonymisation' },
];

const HORS_PERIMETRE: ReadonlySet<string> = new Set(
  NOMS_HORS_PERIMETRE.map((entree) => entree.nom),
);

/**
 * Les motifs proscrits qu'un nom déclaré porte.
 *
 * La lecture du nom appartient à `perimetre.ts` : ce filet ne porte que sa
 * liste de motifs et ses exemptions.
 */
export function motifsInterdits(nom: string): MotifInterdit[] {
  return motifsPortes(nom, MOTIFS_INTERDITS, HORS_PERIMETRE);
}

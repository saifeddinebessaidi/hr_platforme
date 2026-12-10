import { motifsPortes, type Exemption, type MotifInterdit } from './perimetre';

export {
  fautifs,
  lireSource,
  nomsDeclaresPrisma,
  segmentsDeRoutesWeb,
  type MotifInterdit,
} from './perimetre';

/**
 * Le filet de non-régression du périmètre de recrutement (HRP-116,
 * `RG-POS-04`, `CA-POS-02`, `TST-021`).
 *
 * `TST-021` demande une vérification inhabituelle : **prouver qu'une
 * fonctionnalité n'existe pas**. « Quand on cherche des données de candidats
 * externes — écran, API, base —, alors aucune n'existe. »
 *
 * L'exclusion n'est pas une économie de développement, c'est une décision de
 * **nature** : stocker le CV d'une personne qui n'est pas salariée change les
 * obligations de la plateforme — base légale du traitement, durée de
 * conservation propre, droit à l'effacement d'un tiers qui n'a aucun compte
 * pour le demander (`HRP-099`, qui a dû construire tout cela pour les seuls
 * salariés). Le poste est créé ici ; candidatures, CV et entretiens externes
 * vivent sur une plateforme tierce.
 *
 * Une décision de cette nature ne se vérifie pas en relisant la documentation
 * six mois plus tard — elle s'écrit une fois, en test, et c'est lui qui la
 * tient (`HRP-085`, même forme, dont ce filet reprend le mécanisme).
 */

/** Ce que le message d'échec rappelle (`CA-6`). */
export const MESSAGE_CADRAGE =
  'Décision de cadrage (RG-POS-04, section « perimetre-produit » de index.html) : ' +
  'aucune donnée de candidat externe n’est conservée par la plateforme. ' +
  'Le poste est créé ici ; candidatures, CV et entretiens externes vivent sur ' +
  'une plateforme tierce. Si cette décision change, c’est la documentation ' +
  'produit qui est à reprendre en premier, pas ce filet.';

/**
 * Les quatre formes proscrites.
 *
 * **Chaque motif est aussi étroit que sa langue l'exige**, et c'est ce qui
 * fait la différence avec `HRP-085`, dont les racines pouvaient rester
 * larges :
 *
 *  • `candidat` est le mot du métier et il est **légitime en interne** — une
 *    candidature interne est celle d'un salarié de la maison. Le motif ne
 *    porte donc que sur le **candidat** lui-même, jamais sur la
 *    *candidature*, et les noms internes sont exemptés nommément (`CA-7`).
 *  • `entretien` est le mot de `HRP-091`, où il désigne l'entretien annuel
 *    d'un salarié. Le proscrire aurait fait échouer la suite sur une
 *    fonctionnalité livrée : seul l'**entretien externe** et le mot anglais
 *    `interview`, que le produit n'emploie nulle part, sont retenus.
 *  • `resume` est un **faux ami assumé** : en anglais c'est un CV, en
 *    français c'est un verbe et un nom courants. Il est retenu quand même,
 *    parce que c'est précisément sous ce nom qu'un CV entrerait dans le
 *    schéma sans jamais porter le mot « candidat » — et un `resumeDeLOffre`
 *    légitime demandera donc une exemption nommée plutôt qu'un motif
 *    desserré (`HRP-099`, même arbitrage). `cv` n'est retenu que **comme mot
 *    entier**, sans quoi toute colonne contenant ces deux lettres serait
 *    signalée.
 *
 * Un motif qui refuse le mot juste finit désactivé (`HRP-090`, même
 * précaution sur « désaccord »).
 */
export const MOTIFS_RECRUTEMENT_EXTERNE: readonly MotifInterdit[] = [
  {
    code: 'CANDIDAT',
    libelle: 'candidat externe',
    expression: / candidats? | candidates? | applicants? | postulants? /,
  },
  {
    code: 'CV',
    libelle: 'CV ou curriculum',
    expression: / cv | cvs | curriculum | resumes? /,
  },
  {
    code: 'ENTRETIEN_EXTERNE',
    libelle: 'entretien de recrutement externe',
    expression: / interviews? | entretien ?(externe|recrutement|embauche) /,
  },
  {
    code: 'OFFRE_RECUE',
    libelle: 'offre ou candidature reçue de l’extérieur',
    expression: / (offre|candidature|application) ?(emploi)? ?(recue|received|entrante|inbound) /,
  },
];

/**
 * Ce que le filet laisse passer **nommément** (`CA-7`).
 *
 * **Une liste et non un motif desserré** : un filtre dit ce qui n'existe
 * pas, une liste dit ce qui existe (`HRP-085`, même arbitrage). Exclure
 * « tout nom contenant *interne* » aurait accordé l'exemption d'office à
 * `candidatExterneInterne` comme à tout ce qui viendrait ensuite ; ici, un
 * nom proche mais non listé échoue toujours, et demande une décision écrite
 * ici.
 *
 * Toutes ces entrées désignent des **salariés de la maison** : `RG-POS-04`
 * parle des candidats **externes**, et la mobilité interne est précisément ce
 * que `EXI-POS-05` demande de construire.
 */
export const NOMS_CANDIDATURE_INTERNE: readonly Exemption[] = [
  {
    nom: '/postes/demandes/previsualiser-candidats',
    raison:
      'HRP-107 — aperçu chiffré des salariés **internes** dont les compétences ' +
      'couvrent un poste ; il n’en sort que deux compteurs, aucune ligne nominative',
  },
  {
    nom: 'DemandesPosteController.previsualiserCandidats',
    raison: 'HRP-107 — le handler de ce compteur, sur des dossiers employés existants',
  },
  {
    nom: 'previsualiserCandidats',
    raison: 'HRP-107 — le même geste, nommé dans le contrat partagé',
  },
  {
    nom: 'CandidatsInternesService',
    raison: 'HRP-107 — le service du compteur, dont le nom dit déjà « internes »',
  },
];

const EXEMPTES: ReadonlySet<string> = new Set(NOMS_CANDIDATURE_INTERNE.map((e) => e.nom));

/** Les motifs de recrutement externe qu'un nom déclaré porte. */
export function motifsRecrutementExterne(nom: string): MotifInterdit[] {
  return motifsPortes(nom, MOTIFS_RECRUTEMENT_EXTERNE, EXEMPTES);
}

import { EXTRAIT_MAX, type DescripteurFournisseurExtraction } from '@hrp/shared';

/**
 * Le fournisseur d'extraction, **derrière une interface** (`HRP-130`,
 * `CA-5`) — comme le stockage de fichiers (`HRP-044`).
 *
 * Le service ne sait pas qui analyse : il prépare un texte minimisé et une
 * liste de termes, et reçoit des détections. Brancher demain un modèle de
 * langage hébergé ne change que la classe fournie sous ce jeton — mais le
 * ticket l'exige avant : **son fournisseur, sa région et sa politique de
 * conservation explicités et validés**, et ce que le descripteur déclare est
 * ce que l'administrateur lit au moment d'accepter.
 */
export const FOURNISSEUR_EXTRACTION = Symbol('FOURNISSEUR_EXTRACTION');

export interface DemandeExtraction {
  /** Le texte **déjà minimisé** (`CA-8`). Le fournisseur ne voit jamais le brut. */
  texte: string;
  /** Les libellés actifs du référentiel de l'entreprise. */
  referentiel: readonly string[];
}

export interface Detection {
  libelle: string;
  /** Le passage qui justifie la détection, pris dans le texte minimisé. */
  extrait: string;
  /** En pour cent, entier. */
  confiance: number;
}

export interface FournisseurExtraction {
  readonly descripteur: DescripteurFournisseurExtraction;
  extraire(demande: DemandeExtraction): Promise<Detection[]>;
}

// ---------------------------------------------------------------------------
// Fournisseur local
// ---------------------------------------------------------------------------

/**
 * Le seul fournisseur en service : une **analyse lexicale locale**.
 *
 * Pas de modèle de langage, et c'est une décision de cadrage du poste, pas
 * un pis-aller : aucune donnée du projet ne sort du poste, aucune API tierce
 * n'est appelée, aucune bibliothèque n'est installable hors ligne. Il cherche
 * dans le texte les libellés du référentiel et un lexique de compétences
 * courantes avec leurs variantes, ce qui suffit à éprouver tout le circuit —
 * proposition, rapprochement, validation humaine, information de l'employé —
 * et à rendre service sur un CV rédigé.
 */
export const DESCRIPTEUR_LOCAL: DescripteurFournisseurExtraction = {
  code: 'LOCAL_LEXICAL',
  nom: 'Analyse lexicale locale',
  hebergement: 'Serveur de la plateforme — aucun service extérieur n’est appelé',
  region: 'Celle de l’hébergement de la plateforme',
  conservation:
    'Aucune : le texte est analysé en mémoire puis oublié. Seul un court extrait justificatif est gardé sur chaque proposition, et il est effacé dès qu’elle est tranchée ou après 30 jours.',
  transmissionExterne: false,
  modele: null,
};

/** Combien de détections au plus : au-delà, la relecture cesse d'être une relecture. */
const DETECTIONS_MAX = 40;

/** Une entrée du lexique : le libellé proposé et les formes qui le désignent. */
interface EntreeLexique {
  libelle: string;
  variantes: readonly string[];
  /** Une forme courte ou un mot courant : la confiance part plus bas. */
  ambigu?: boolean;
}

/**
 * Le lexique de départ. **Des libellés proposés, jamais créés** : un terme
 * absent du référentiel arrive avec son rapprochement (`CA-2`), et créer
 * reste une décision.
 */
const LEXIQUE: readonly EntreeLexique[] = [
  { libelle: 'JavaScript', variantes: ['javascript', 'ecmascript', 'js'] },
  { libelle: 'TypeScript', variantes: ['typescript'] },
  { libelle: 'Python', variantes: ['python'] },
  { libelle: 'Java', variantes: ['java', 'j2ee', 'jakarta ee'] },
  { libelle: 'C#', variantes: ['c#', 'csharp', '.net', 'dotnet'] },
  { libelle: 'C++', variantes: ['c++'] },
  { libelle: 'PHP', variantes: ['php', 'symfony', 'laravel'] },
  { libelle: 'Go', variantes: ['golang'] },
  { libelle: 'SQL', variantes: ['sql', 'postgresql', 'postgres', 'mysql', 'oracle sql'] },
  { libelle: 'React', variantes: ['react', 'reactjs', 'react.js'] },
  { libelle: 'Angular', variantes: ['angular'] },
  { libelle: 'Vue.js', variantes: ['vue.js', 'vuejs'] },
  { libelle: 'Node.js', variantes: ['node.js', 'nodejs'] },
  { libelle: 'Docker', variantes: ['docker'] },
  { libelle: 'Kubernetes', variantes: ['kubernetes', 'k8s'] },
  { libelle: 'Git', variantes: ['git', 'github', 'gitlab'] },
  { libelle: 'Linux', variantes: ['linux', 'unix'] },
  { libelle: 'Cloud', variantes: ['aws', 'azure', 'google cloud', 'cloud computing'] },
  { libelle: 'Cybersécurité', variantes: ['cybersecurite', 'securite informatique', 'iso 27001'] },
  { libelle: 'Réseaux informatiques', variantes: ['reseaux informatiques', 'tcp/ip', 'cisco'] },
  {
    libelle: 'Analyse de données',
    variantes: ['analyse de donnees', 'data analysis', 'data analyst'],
  },
  { libelle: 'Machine learning', variantes: ['machine learning', 'apprentissage automatique'] },
  { libelle: 'Statistiques', variantes: ['statistiques', 'statistics'] },
  { libelle: 'Power BI', variantes: ['power bi', 'powerbi'] },
  { libelle: 'Excel', variantes: ['excel', 'tableur'] },
  { libelle: 'PowerPoint', variantes: ['powerpoint'] },
  { libelle: 'SAP', variantes: ['sap'] },
  { libelle: 'Salesforce', variantes: ['salesforce'] },
  {
    libelle: 'Gestion de projet',
    variantes: ['gestion de projet', 'project management', 'chef de projet', 'pmp', 'prince2'],
  },
  { libelle: 'Méthodes agiles', variantes: ['agile', 'agilite', 'scrum', 'kanban', 'safe'] },
  {
    libelle: 'Management d’équipe',
    variantes: ['management d equipe', 'encadrement', 'team management', 'manager une equipe'],
  },
  { libelle: 'Conduite du changement', variantes: ['conduite du changement', 'change management'] },
  { libelle: 'Négociation', variantes: ['negociation', 'negotiation'] },
  {
    libelle: 'Relation client',
    variantes: ['relation client', 'service client', 'customer service', 'satisfaction client'],
  },
  {
    libelle: 'Prospection commerciale',
    variantes: ['prospection', 'developpement commercial', 'business development'],
  },
  { libelle: 'Vente', variantes: ['vente', 'ventes', 'sales'], ambigu: true },
  {
    libelle: 'Marketing digital',
    variantes: ['marketing digital', 'webmarketing', 'digital marketing', 'seo', 'sea'],
  },
  { libelle: 'Communication', variantes: ['communication'], ambigu: true },
  { libelle: 'Rédaction', variantes: ['redaction', 'copywriting', 'redactionnel'] },
  { libelle: 'Prise de parole en public', variantes: ['prise de parole', 'public speaking'] },
  { libelle: 'Comptabilité', variantes: ['comptabilite', 'accounting', 'comptable'] },
  { libelle: 'Contrôle de gestion', variantes: ['controle de gestion', 'controlling'] },
  { libelle: 'Fiscalité', variantes: ['fiscalite', 'tax'] },
  { libelle: 'Trésorerie', variantes: ['tresorerie', 'cash management'] },
  { libelle: 'Audit', variantes: ['audit', 'audit interne'] },
  { libelle: 'Gestion de la paie', variantes: ['gestion de la paie', 'payroll'] },
  { libelle: 'Droit du travail', variantes: ['droit du travail', 'droit social'] },
  { libelle: 'Recrutement', variantes: ['recrutement', 'talent acquisition', 'sourcing'] },
  {
    libelle: 'Formation',
    variantes: ['ingenierie de formation', 'formateur', 'animation de formation'],
  },
  { libelle: 'Logistique', variantes: ['logistique', 'supply chain', 'gestion des stocks'] },
  { libelle: 'Achats', variantes: ['achats', 'procurement', 'sourcing fournisseurs'] },
  { libelle: 'Qualité', variantes: ['iso 9001', 'assurance qualite', 'demarche qualite'] },
  { libelle: 'Lean', variantes: ['lean', 'lean management', 'six sigma'] },
  { libelle: 'ITIL', variantes: ['itil'] },
  { libelle: 'UX design', variantes: ['ux design', 'ux', 'ui design', 'experience utilisateur'] },
  { libelle: 'Figma', variantes: ['figma'] },
  { libelle: 'Photoshop', variantes: ['photoshop', 'adobe photoshop'] },
  { libelle: 'AutoCAD', variantes: ['autocad'] },
  { libelle: 'Anglais', variantes: ['anglais', 'english', 'toeic', 'toefl', 'ielts'] },
  { libelle: 'Français', variantes: ['francais', 'french', 'delf', 'dalf'] },
  { libelle: 'Arabe', variantes: ['arabe', 'arabic'] },
  { libelle: 'Espagnol', variantes: ['espagnol', 'spanish'] },
  { libelle: 'Allemand', variantes: ['allemand', 'german'] },
  { libelle: 'Italien', variantes: ['italien', 'italian'] },
  { libelle: 'Chinois', variantes: ['chinois', 'mandarin'] },
];

/** Les intitulés de section qui annoncent une liste de compétences. */
const SECTIONS =
  /(^|\n)\s*(comp[ée]tences|skills|savoir-faire|outils|logiciels|langues|langages|technologies|expertises?)\b/giu;

/**
 * Normalisation **de recherche dans un texte**, pas de libellé.
 *
 * Ce n'est pas la normalisation du référentiel — celle-là a un seul auteur,
 * la base (`HRP-105`), et c'est elle qui fait le rapprochement. Celle-ci ne
 * sert qu'à trouver un mot dans une page, et garde la table de
 * correspondance vers le texte d'origine pour en citer l'extrait.
 */
function normaliserAvecPositions(texte: string): { normalise: string; origine: number[] } {
  let normalise = '';
  const origine: number[] = [];
  for (let i = 0; i < texte.length; i += 1) {
    const brut = (texte[i] as string)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace('œ', 'oe')
      .replace('æ', 'ae');
    for (const c of brut) {
      if (/[\p{L}\p{N}+#./]/u.test(c)) {
        normalise += c;
        origine.push(i);
      } else if (!normalise.endsWith(' ')) {
        normalise += ' ';
        origine.push(i);
      }
    }
  }
  return { normalise, origine };
}

function normaliserTerme(terme: string): string {
  return normaliserAvecPositions(terme).normalise.trim();
}

const CARACTERE_DE_MOT = /[\p{L}\p{N}+#]/u;

/**
 * Le caractère voisin ferme-t-il le mot ? Un point ne le ferme que s'il
 * n'est pas collé à un autre mot : « Excel. » trouve Excel, « node.js » ne
 * trouve ni « node » ni « js ».
 */
function bordDeMot(texte: string, position: number, sens: 1 | -1): boolean {
  const voisin = texte[position];
  if (voisin === undefined) return true;
  if (voisin === '.') return !CARACTERE_DE_MOT.test(texte[position + sens] ?? '');
  return !CARACTERE_DE_MOT.test(voisin);
}

function occurrences(texte: string, terme: string): number[] {
  const positions: number[] = [];
  if (terme.length < 2) return positions;
  let depuis = 0;
  for (;;) {
    const trouve = texte.indexOf(terme, depuis);
    if (trouve < 0) break;
    if (bordDeMot(texte, trouve - 1, -1) && bordDeMot(texte, trouve + terme.length, 1)) {
      positions.push(trouve);
    }
    depuis = trouve + terme.length;
  }
  return positions;
}

function extraitAutour(texte: string, debut: number, fin: number): string {
  const marge = Math.floor((EXTRAIT_MAX - (fin - debut)) / 2);
  const a = Math.max(0, debut - Math.max(20, marge));
  const b = Math.min(texte.length, fin + Math.max(20, marge));
  const morceau = texte.slice(a, b).replace(/\s+/g, ' ').trim();
  const borne = morceau.length > EXTRAIT_MAX - 2 ? morceau.slice(0, EXTRAIT_MAX - 2) : morceau;
  return `${a > 0 ? '…' : ''}${borne}${b < texte.length ? '…' : ''}`;
}

export class FournisseurLexicalLocal implements FournisseurExtraction {
  readonly descripteur = DESCRIPTEUR_LOCAL;

  async extraire(demande: DemandeExtraction): Promise<Detection[]> {
    const { normalise, origine } = normaliserAvecPositions(demande.texte);
    // Les intitulés se cherchent dans le texte **d'origine** : la
    // normalisation change chaque saut de ligne en espace, si bien que
    // `(^|\n)` n'y trouvait plus que la toute première ligne du document.
    const sections = [...demande.texte.matchAll(SECTIONS)].map((m) => m.index);

    // Le référentiel d'abord : un libellé de l'entreprise l'emporte sur
    // l'entrée du lexique qui dirait la même chose.
    const entrees: (EntreeLexique & { referentiel: boolean })[] = [
      ...demande.referentiel.map((libelle) => ({
        libelle,
        variantes: [libelle],
        referentiel: true,
      })),
      ...LEXIQUE.map((entree) => ({ ...entree, referentiel: false })),
    ];

    const vues = new Set<string>();
    const detections: Detection[] = [];

    for (const entree of entrees) {
      const cle = normaliserTerme(entree.libelle);
      if (vues.has(cle)) continue;

      let premiere: { debut: number; fin: number } | null = null;
      let nombre = 0;
      let dansUneSection = false;
      for (const variante of entree.variantes) {
        const terme = normaliserTerme(variante);
        for (const position of occurrences(normalise, terme)) {
          nombre += 1;
          if (premiere === null || position < premiere.debut) {
            premiere = { debut: position, fin: position + terme.length };
          }
          const dansLOrigine = origine[position] as number;
          if (sections.some((s) => dansLOrigine > s && dansLOrigine - s < 1500)) {
            dansUneSection = true;
          }
        }
      }
      if (premiere === null) continue;
      vues.add(cle);

      const base = entree.referentiel ? 70 : entree.ambigu === true ? 35 : 55;
      const confiance = Math.min(
        95,
        base + Math.min(16, (nombre - 1) * 8) + (dansUneSection ? 10 : 0),
      );

      const debut = origine[premiere.debut] ?? 0;
      const fin = (origine[premiere.fin - 1] ?? debut) + 1;
      detections.push({
        libelle: entree.libelle,
        extrait: extraitAutour(demande.texte, debut, fin),
        confiance,
      });
    }

    return detections
      .sort((a, b) => b.confiance - a.confiance || a.libelle.localeCompare(b.libelle, 'fr'))
      .slice(0, DETECTIONS_MAX);
  }
}

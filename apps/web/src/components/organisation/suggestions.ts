/**
 * Ce que les listes proposent avant qu'une entreprise ait rien créé.
 *
 * Des **propositions** : rien n'est enregistré tant qu'on ne les ajoute pas,
 * et chacune se remplace par un libellé à soi.
 */
export const GRADES_PROPOSES: readonly string[] = [
  'Stagiaire',
  'Agent',
  'Junior',
  'Confirmé',
  'Senior',
  'Team Lead',
  'Manager',
  'Responsable',
  'Directeur',
  'Direction générale',
];

/**
 * Département → équipes → rôles RH : l'organisation type fournie par le métier
 * en décembre 2026, traduite. Les intitulés que le français emploie tels quels
 * restent en anglais. Chaque rôle vit dans une équipe, d'où un département
 * « Direction générale » pour le directeur général.
 */
export const MODELE: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'Direction générale': {
    Direction: ['Directeur général (CEO)'],
  },
  'Technologie & IT': {
    'Développement back-end': [
      'Développeur back-end',
      'Développeur API',
      'Lead développeur back-end',
      'Architecte logiciel',
    ],
    'Développement front-end': [
      'Développeur front-end',
      'Développeur React',
      'Ingénieur UI',
      'Lead développeur front-end',
    ],
    'Développement mobile': ['Développeur iOS', 'Développeur Android', 'Lead développeur mobile'],
    'DevOps & infrastructure': ['Ingénieur DevOps', 'Ingénieur cloud', 'Administrateur systèmes'],
    'Qualité & tests': ['Ingénieur QA', 'Testeur automatisation', 'Lead QA'],
  },
  Produit: {
    'Gestion de produit': ['Product Manager', 'Product Owner', 'Business Analyst'],
    'Design UI/UX': ['Designer UI', 'Designer UX', 'Product Designer'],
    'Recherche produit': ['Chercheur UX', 'Chargé d’études de marché', 'Analyste produit'],
  },
  Marketing: {
    'Marketing digital': [
      'Responsable marketing digital',
      'Chargé de marketing digital',
      'Spécialiste marketing',
    ],
    'Contenu & réseaux sociaux': [
      'Créateur de contenu',
      'Concepteur-rédacteur',
      'Responsable réseaux sociaux',
      'Community Manager',
    ],
    'SEO & publicité': ['Spécialiste SEO', 'Responsable publicité en ligne', 'Acheteur média'],
    'Marque & communication': [
      'Designer de marque',
      'Responsable de marque',
      'Chargé de communication',
    ],
  },
  'Ventes & développement commercial': {
    Ventes: ['Responsable des ventes', 'Commercial', 'Chargé d’affaires'],
    'Développement commercial': [
      'Développeur commercial',
      'Responsable développement commercial',
      'Business Analyst',
    ],
    Partenariats: ['Responsable partenariats', 'Chargé de partenariats'],
    'Gestion des comptes': ['Gestionnaire de comptes', 'Responsable grands comptes'],
  },
  'Finance & comptabilité': {
    Comptabilité: ['Comptable', 'Chef comptable', 'Assistant comptable'],
    'Planification financière': ['Analyste financier', 'Responsable FP&A'],
    'Contrôle financier': ['Contrôleur financier', 'Auditeur interne'],
  },
  'Ressources humaines': {
    Recrutement: ['Chargé de recrutement', 'Spécialiste acquisition de talents'],
    'Administration RH': ['Responsable RH', 'Assistant RH'],
    'Formation & développement': ['Responsable formation', 'Chargé de formation'],
    'Équipe & culture': ['Responsable des opérations RH', 'Responsable culture d’entreprise'],
  },
  Opérations: {
    'Opérations métier': ['Responsable des opérations', 'Analyste des opérations'],
    Administration: ['Responsable administratif', 'Assistant administratif'],
    Achats: ['Responsable achats', 'Acheteur'],
  },
  'Service & support client': {
    'Support client': ['Responsable support', 'Agent support'],
    'Support technique': ['Ingénieur support technique', 'Spécialiste support technique'],
    'Réussite client': ['Responsable réussite client', 'Chargé de réussite client'],
  },
  'Juridique & conformité': {
    'Affaires juridiques': ['Juriste', 'Assistant juridique'],
    Conformité: ['Chargé de conformité', 'Responsable conformité'],
    'Gestion des risques': ['Responsable des risques', 'Analyste des risques'],
  },
};

export const DEPARTEMENTS_PROPOSES: readonly string[] = Object.keys(MODELE);

/** Sans modèle pour ce nom, toutes les équipes du catalogue sont proposées. */
export function equipesProposees(departement: string): readonly string[] {
  const modele = MODELE[departement];
  return modele ? Object.keys(modele) : uniques(Object.values(MODELE).flatMap(Object.keys));
}

export function rolesProposes(departement: string, equipe: string): readonly string[] {
  const modele = MODELE[departement]?.[equipe];
  if (modele) return modele;
  const memeEquipe = Object.values(MODELE).find((equipes) => equipe in equipes)?.[equipe];
  return (
    memeEquipe ?? uniques(Object.values(MODELE).flatMap((equipes) => Object.values(equipes).flat()))
  );
}

function uniques(valeurs: readonly string[]): readonly string[] {
  return [...new Set(valeurs)].sort((a, b) => a.localeCompare(b, 'fr'));
}
